import {
  GoogleGenAI,
  ThinkingLevel,
  type GenerateContentParameters,
} from '@google/genai';
import { getServerConfig, type StageTimeouts } from '../config/env.ts';

export const GEMINI_PRIMARY_MODEL = 'gemini-4-hydrogen';
export const GEMINI_FALLBACK_MODEL = 'gemini-3.1-flash-lite';

export type GeminiStageKey = keyof StageTimeouts;

let cachedClient: GoogleGenAI | null = null;
let cachedKey = '';

export function getGeminiClient(): GoogleGenAI {
  const { geminiApiKey } = getServerConfig();
  if (!geminiApiKey) {
    throw new Error(
      'GEMINI_API_KEY is not configured on the server. Add GEMINI_API_KEY in Settings > Secrets to enable multi-agent research.'
    );
  }

  if (!cachedClient || cachedKey !== geminiApiKey) {
    cachedClient = new GoogleGenAI({
      apiKey: geminiApiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
        // Disable hidden 5-attempt SDK retry loop so NexusAI's deadline-aware
        // retry + model/prompt fallback logic reacts immediately to 429/503/timeouts.
        retryOptions: {
          attempts: 1,
        },
      },
    });
    cachedKey = geminiApiKey;
  }

  return cachedClient;
}

export class CancellationError extends Error {
  constructor(message = 'Research execution was cancelled by user.') {
    super(message);
    this.name = 'CancellationError';
  }
}

export function isCancellationError(error: unknown): boolean {
  if (error instanceof CancellationError) return true;
  const msg = (error instanceof Error ? error.message : String(error)).toLowerCase();
  return msg.includes('cancelled by user') || msg.includes('canceled by user');
}

export async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string,
  signal?: AbortSignal
): Promise<T> {
  // Ensure caller-passed promises never trigger Node unhandledRejection if timeout/abort fires first
  promise.catch(() => {});
  if (signal?.aborted) {
    throw new CancellationError();
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;

  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(
            new Error(`${label} exceeded the ${Math.max(1, Math.round(timeoutMs / 1000))}s execution timeout.`)
          );
        }, timeoutMs);

        if (signal) {
          onAbort = () => {
            reject(new CancellationError());
          };
          signal.addEventListener('abort', onAbort, { once: true });
        }
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    if (signal && onAbort) {
      signal.removeEventListener('abort', onAbort);
    }
  }
}

export function parseRetryAfterMs(
  headerValue: string | null | undefined,
  maxCapMs = 10000
): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (!trimmed) return null;

  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(maxCapMs, Math.max(0, Math.round(seconds * 1000)));
  }

  const parsedDateMs = Date.parse(trimmed);
  if (Number.isFinite(parsedDateMs)) {
    const delta = parsedDateMs - Date.now();
    if (delta > 0) {
      return Math.min(maxCapMs, delta);
    }
    return 0;
  }

  return null;
}

function isAbortError(error: unknown): boolean {
  if (error instanceof Error && error.name === 'AbortError') {
    return true;
  }
  const msg = (error instanceof Error ? error.message : String(error)).toLowerCase();
  return msg.includes('aborterror') || msg.includes('operation was aborted');
}

function isAuthError(error: unknown): boolean {
  const msg = (error instanceof Error ? error.message : String(error)).toLowerCase();
  return (
    msg.includes('api_key_invalid') ||
    msg.includes('permission_denied') ||
    msg.includes('unauthorized') ||
    msg.includes('authentication') ||
    msg.includes('401') ||
    msg.includes('403')
  );
}

export function redactSensitiveText(text: string): string {
  if (!text) return '';
  return text
    .replace(/AIza[0-9A-Za-z_-]{12,}/g, '[REDACTED_API_KEY]')
    .replace(/tvly-[0-9A-Za-z_-]{8,}/g, '[REDACTED_TAVILY_KEY]')
    .replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, '[REDACTED_DATABASE_URL]')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED]')
    .replace(/([?&](?:api_key|key|token)=)[^&\s"']+/gi, '$1[REDACTED]')
    .replace(/("(?:api_key|apiKey)"\s*:\s*")[^"]+(")/gi, '$1[REDACTED]$2');
}

export function isTransientModelError(error: unknown): boolean {
  if (isCancellationError(error) || isAuthError(error)) {
    return false;
  }
  if (isAbortError(error)) {
    return true;
  }
  const msg = (error instanceof Error ? error.message : String(error)).toLowerCase();
  return (
    msg.includes('408') ||
    msg.includes('429') ||
    msg.includes('500') ||
    msg.includes('502') ||
    msg.includes('503') ||
    msg.includes('504') ||
    msg.includes('bad gateway') ||
    msg.includes('internal server error') ||
    msg.includes('overloaded') ||
    msg.includes('capacity') ||
    msg.includes('deadline_exceeded') ||
    msg.includes('deadline expired') ||
    msg.includes('unavailable') ||
    msg.includes('high demand') ||
    msg.includes('resource_exhausted') ||
    msg.includes('econnreset') ||
    msg.includes('econnrefused') ||
    msg.includes('enotfound') ||
    msg.includes('eai_again') ||
    msg.includes('etimedout') ||
    msg.includes('fetch failed') ||
    msg.includes('network') ||
    msg.includes('execution timeout') ||
    msg.includes('timed out') ||
    msg.includes('empty response') ||
    msg.includes('malformed structured json')
  );
}

function extractRetryAfterFromError(error: unknown): number | null {
  if (error && typeof error === 'object') {
    const rec = error as {
      retryAfterMs?: unknown;
      headers?: { get?: (k: string) => string | null } | Record<string, string>;
    };
    if (typeof rec.retryAfterMs === 'number' && Number.isFinite(rec.retryAfterMs)) {
      return Math.min(10000, Math.max(0, rec.retryAfterMs));
    }
    if (rec.headers && typeof (rec.headers as { get?: (k: string) => string | null }).get === 'function') {
      return parseRetryAfterMs(
        (rec.headers as { get: (k: string) => string | null }).get('retry-after')
      );
    }
  }
  const msg = error instanceof Error ? error.message : String(error);
  const match = msg.match(/retry[- ]?after[:=\s]+(\d+(?:\.\d+)?)\s*s?/i);
  if (match) {
    return parseRetryAfterMs(match[1]);
  }
  return null;
}

export interface WithRetryOptions {
  signal?: AbortSignal;
  deadlineAt?: number;
  minRemainingForRetryMs?: number;
  maxWaitMs?: number;
  shouldRetry?: (error: unknown) => boolean;
  suppressTerminalWarn?: boolean;
}

async function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    throw new CancellationError();
  }
  if (ms <= 0) return;

  await new Promise<void>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onAbort = () => {
      if (timer) clearTimeout(timer);
      reject(new CancellationError());
    };
    timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function withRetry<T>(
  operation: (attempt: number) => Promise<T>,
  maxAttempts = 4,
  baseDelayMs = 1000,
  onRetry?: (attempt: number, error: unknown, delayMs: number) => void,
  options?: WithRetryOptions
): Promise<T> {
  let lastError: unknown;
  const maxWaitMs = options?.maxWaitMs ?? 10000;
  const minRemainingForRetryMs = options?.minRemainingForRetryMs ?? 4000;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (options?.signal?.aborted) {
      throw new CancellationError();
    }

    try {
      return await operation(attempt);
    } catch (error) {
      lastError = error;
      if (options?.signal?.aborted || isCancellationError(error)) {
        throw new CancellationError();
      }

      const msg = redactSensitiveText(error instanceof Error ? error.message : String(error));
      const allowedByCaller = options?.shouldRetry ? options.shouldRetry(error) : true;
      if (!allowedByCaller || !isTransientModelError(error) || attempt === maxAttempts) {
        const formatted = formatGeminiError(error);
        if (!options?.suppressTerminalWarn) {
          console.warn(
            `Gemini attempt ${attempt}/${maxAttempts} failed: ${formatted.message.slice(0, 220)}`
          );
        } else {
          console.log(
            `[Gemini fallback] Attempt ${attempt}/${maxAttempts} triggered recovery: ${formatted.message.slice(0, 180)}`
          );
        }
        throw formatted;
      }
      console.log(`[Gemini retry ${attempt}/${maxAttempts}] Transient issue: ${msg.slice(0, 180)}`);

      const retryAfterMs = extractRetryAfterFromError(error);
      const lowerMsg = msg.toLowerCase();
      const isRateLimit = lowerMsg.includes('429') || lowerMsg.includes('resource_exhausted');
      const jitter = Math.floor(Math.random() * Math.max(50, Math.min(350, baseDelayMs)));
      const waitMs =
        retryAfterMs !== null
          ? retryAfterMs + jitter
          : isRateLimit
            ? Math.min(maxWaitMs, Math.max(baseDelayMs, 2200) * attempt + jitter)
            : Math.min(maxWaitMs, baseDelayMs * Math.pow(2, attempt - 1) + jitter);

      if (options?.deadlineAt !== undefined) {
        const remainingMs = options.deadlineAt - Date.now();
        if (remainingMs <= waitMs + minRemainingForRetryMs) {
          console.warn(
            `Gemini stage deadline nearly reached (${remainingMs}ms remaining); halting retries cleanly.`
          );
          throw formatGeminiError(error);
        }
      }

      onRetry?.(attempt, error, waitMs);
      await sleepWithAbort(waitMs, options?.signal);
    }
  }
  throw formatGeminiError(lastError);
}

function extractCleanGeminiMessage(raw: string): string {
  const safeRaw = redactSensitiveText(raw);
  try {
    const start = safeRaw.indexOf('{');
    if (start !== -1) {
      const parsed = JSON.parse(safeRaw.slice(start)) as { error?: { message?: string } };
      if (parsed?.error?.message) {
        return redactSensitiveText(parsed.error.message).slice(0, 240);
      }
    }
  } catch {
    // ignore parse failure
  }
  return safeRaw.replace(/\s+/g, ' ').trim().slice(0, 240);
}

export function classifyErrorCategory(
  error: unknown
): 'timeout' | 'auth' | 'rate_limit' | 'network' | 'upstream' {
  if (isAbortError(error)) {
    return 'timeout';
  }
  const msg = (error instanceof Error ? error.message : String(error)).toLowerCase();
  if (
    msg.includes('timeout') ||
    msg.includes('timed out') ||
    msg.includes('etimedout') ||
    msg.includes('deadline_exceeded') ||
    msg.includes('deadline expired') ||
    msg.includes('gateway timeout') ||
    /\b(?:http\s*)?(?:504|408)\b/.test(msg)
  ) {
    return 'timeout';
  }
  if (
    msg.includes('api_key_invalid') ||
    msg.includes('permission_denied') ||
    msg.includes('unauthorized') ||
    msg.includes('authentication') ||
    /\b(?:http\s*)?(?:401|403)\b/.test(msg)
  ) {
    return 'auth';
  }
  if (
    /\b(?:http\s*)?429\b/.test(msg) ||
    msg.includes('rate limit') ||
    msg.includes('resource_exhausted') ||
    msg.includes('quota')
  ) {
    return 'rate_limit';
  }
  if (
    msg.includes('econnreset') ||
    msg.includes('econnrefused') ||
    msg.includes('enotfound') ||
    msg.includes('eai_again') ||
    msg.includes('socket hang up') ||
    msg.includes('fetch failed') ||
    msg.includes('network')
  ) {
    return 'network';
  }
  return 'upstream';
}

export function formatGeminiError(error: unknown): Error {
  if (isCancellationError(error)) {
    return new CancellationError();
  }
  const message = redactSensitiveText(error instanceof Error ? error.message : String(error));
  const lower = message.toLowerCase();
  const cleanDetail = extractCleanGeminiMessage(message);

  if (
    lower.includes('deadline_exceeded') ||
    lower.includes('deadline expired') ||
    lower.includes('gateway timeout') ||
    /\b(?:http\s*)?504\b/.test(lower)
  ) {
    return new Error(
      `Gemini model request timed out before returning a response (HTTP 504 DEADLINE_EXCEEDED: ${cleanDetail}). Retry or resume this stage from its preserved checkpoint.`
    );
  }
  if (isAbortError(error) || lower.includes('execution timeout') || lower.includes('timed out') || lower.includes('etimedout')) {
    return new Error(
      'Gemini model request timed out before returning a response. Please resume or retry the stage.'
    );
  }
  if (
    lower.includes('api_key_invalid') ||
    lower.includes('permission_denied') ||
    lower.includes('unauthorized') ||
    /\b(?:http\s*)?(?:401|403)\b/.test(lower)
  ) {
    return new Error(
      `Gemini API authentication failed (${cleanDetail}). Verify GEMINI_API_KEY in Settings > Secrets.`
    );
  }
  if (lower.includes('resource_exhausted') || /\b(?:http\s*)?429\b/.test(lower) || lower.includes('rate limit')) {
    return new Error(
      `Gemini API rate limit or quota exceeded (HTTP 429): ${cleanDetail}`
    );
  }
  if (/\b(?:http\s*)?503\b/.test(lower) || lower.includes('unavailable') || lower.includes('high demand')) {
    return new Error(
      `Gemini model temporarily overloaded (HTTP 503): ${cleanDetail}`
    );
  }
  if (/\b(?:http\s*)?502\b/.test(lower) || lower.includes('bad gateway')) {
    return new Error(
      `Gemini upstream gateway error (HTTP 502): ${cleanDetail}`
    );
  }
  if (/\b(?:http\s*)?500\b/.test(lower) || /\binternal\b/.test(lower)) {
    return new Error(
      `Gemini upstream internal server error (HTTP 500): ${cleanDetail}`
    );
  }
  if (
    lower.includes('econnreset') ||
    lower.includes('econnrefused') ||
    lower.includes('enotfound') ||
    lower.includes('eai_again') ||
    lower.includes('socket hang up') ||
    lower.includes('fetch failed') ||
    lower.includes('network')
  ) {
    return new Error(
      `Network error communicating with Gemini API (${cleanDetail}). Check outbound connectivity and resume this stage.`
    );
  }
  if (lower.includes('empty response') || lower.includes('malformed structured json')) {
    return new Error(message);
  }
  if (lower.includes('not_found') || /\b(?:http\s*)?404\b/.test(lower)) {
    const primaryModel = getServerConfig().geminiPrimaryModel || GEMINI_PRIMARY_MODEL;
    return new Error(
      `Configured Gemini model (${primaryModel}) returned not found: ${cleanDetail}`
    );
  }
  return new Error(cleanDetail || 'Gemini request failed with an unexpected error.');
}

export interface GenerateStructuredJsonParams {
  systemInstruction: string;
  compactSystemInstruction?: string;
  prompt: string;
  compactPrompt?: string;
  responseSchema: Record<string, unknown>;
  compactResponseSchema?: Record<string, unknown>;
  thinkingLevel?: ThinkingLevel;
  stage?: GeminiStageKey;
  timeoutMs?: number;
  totalDeadlineMs?: number;
  maxAttempts?: number;
  baseDelayMs?: number;
  label: string;
  signal?: AbortSignal;
  onRetry?: (attempt: number, error: unknown, delayMs: number) => void;
  generateContentFn?: (req: GenerateContentParameters) => Promise<{ text?: string }>;
}

export async function generateStructuredJson<T>(
  params: GenerateStructuredJsonParams
): Promise<T> {
  if (!params.label || !params.label.trim()) {
    throw new Error('Gemini request missing required stage label.');
  }
  if (!params.prompt || !params.prompt.trim()) {
    throw new Error(`${params.label} received an empty prompt.`);
  }
  if (!params.responseSchema || typeof params.responseSchema !== 'object') {
    throw new Error(`${params.label} missing valid JSON response schema.`);
  }

  const cfg = getServerConfig();
  const primaryModel = cfg.geminiPrimaryModel || GEMINI_PRIMARY_MODEL;
  const fallbackModel =
    cfg.geminiFallbackModel && cfg.geminiFallbackModel !== primaryModel
      ? cfg.geminiFallbackModel
      : '';
  const baseTimeoutMs =
    params.timeoutMs ??
    (params.stage ? cfg.stageTimeouts[params.stage] : cfg.agentTimeoutMs);
  const maxAttempts = Math.min(
    4,
    Math.max(1, params.maxAttempts ?? 1 + cfg.autoRetryAttempts)
  );
  const baseDelayMs = params.baseDelayMs ?? 1200;
  const totalDeadlineMs =
    params.totalDeadlineMs ??
    (maxAttempts === 1 && (!fallbackModel || params.maxAttempts !== undefined)
      ? baseTimeoutMs + 4000
      : Math.max(baseTimeoutMs * 2 + 8000, cfg.agentTimeoutMs * 2));
  const deadlineAt = Date.now() + totalDeadlineMs;
  const minRemainingForRetryMs = Math.min(18000, Math.max(40, Math.round(baseTimeoutMs * 0.35)));

  const invokeModel =
    params.generateContentFn ??
    ((req: GenerateContentParameters) => getGeminiClient().models.generateContent(req));

  let timedOut = false;
  let overloaded = false;
  let recoverablePrimaryFault = false;
  let lastAttemptModel: string | null = null;
  let lastRawError: unknown;
  const requestedThinkingLevel = params.thinkingLevel ?? ThinkingLevel.LOW;

  const runAttemptCall = async (
    model: string,
    useFallback: boolean,
    effectiveThinkingLevel: ThinkingLevel,
    effectivePrompt: string,
    effectiveSystemInstruction: string,
    effectiveResponseSchema: Record<string, unknown>,
    perAttemptTimeoutMs: number
  ): Promise<string> => {
    const attemptController = new AbortController();
    const onExternalAbort = () => attemptController.abort();
    params.signal?.addEventListener('abort', onExternalAbort, { once: true });
    // Let withTimeout win the timeout race by 100ms so we surface a clear timeout error instead of raw DOMException AbortError, while still aborting the HTTP fetch right behind it.
    const abortTimer = setTimeout(() => attemptController.abort(), perAttemptTimeoutMs + 100);
    const serverHttpTimeoutMs = Math.min(180000, Math.max(perAttemptTimeoutMs + 15000, 75000));

    try {
      const res = await withTimeout(
        invokeModel({
          model,
          contents: effectivePrompt,
          config: {
            abortSignal: attemptController.signal,
            httpOptions: {
              timeout: serverHttpTimeoutMs,
              retryOptions: { attempts: 1 },
            },
            systemInstruction: effectiveSystemInstruction,
            responseMimeType: 'application/json',
            responseSchema: effectiveResponseSchema,
            ...(useFallback
              ? {}
              : {
                  thinkingConfig: {
                    thinkingLevel: effectiveThinkingLevel,
                  },
                }),
          },
        }),
        perAttemptTimeoutMs,
        params.label,
        params.signal
      );

      const rawText = (res.text ?? '').trim();
      if (!rawText) {
        throw new Error(`${params.label} returned an empty response.`);
      }

      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawText);
      } catch {
        throw new Error(`${params.label} returned malformed structured JSON.`);
      }
      if (parsedJson === null || typeof parsedJson !== 'object') {
        throw new Error(`${params.label} returned malformed structured JSON payload.`);
      }

      return rawText;
    } catch (callErr) {
      if (params.signal?.aborted || isCancellationError(callErr)) {
        throw new CancellationError();
      }
      if (isAbortError(callErr)) {
        throw new Error(
          `${params.label} exceeded the ${Math.max(1, Math.round(perAttemptTimeoutMs / 1000))}s execution timeout.`
        );
      }
      throw callErr;
    } finally {
      clearTimeout(abortTimer);
      params.signal?.removeEventListener('abort', onExternalAbort);
      if (!attemptController.signal.aborted) {
        attemptController.abort();
      }
    }
  };

  let responseText: string;
  try {
    responseText = await withRetry(
      async (attempt) => {
        if (params.signal?.aborted) {
          throw new CancellationError();
        }

        const remainingBudgetMs = deadlineAt - Date.now();
        if (remainingBudgetMs <= 50 || (attempt > 1 && remainingBudgetMs < minRemainingForRetryMs)) {
          throw lastRawError ?? new Error(`${params.label} exceeded the stage execution deadline.`);
        }

        const primaryStallCapMs =
          attempt === 1 &&
          params.timeoutMs === undefined &&
          Boolean(fallbackModel) &&
          baseTimeoutMs >= 60000 &&
          remainingBudgetMs >= 90000
            ? params.stage === 'report'
              ? 52000
              : 45000
            : baseTimeoutMs;
        const perAttemptTimeoutMs = Math.min(primaryStallCapMs, remainingBudgetMs);

        let useFallback = false;
        if (fallbackModel) {
          if (attempt === 2) {
            useFallback =
              overloaded ||
              recoverablePrimaryFault ||
              (timedOut && requestedThinkingLevel === ThinkingLevel.LOW);
          } else if (attempt >= 3) {
            if (lastAttemptModel === fallbackModel && timedOut && !overloaded) {
              useFallback = false;
            } else {
              useFallback =
                timedOut ||
                overloaded ||
                recoverablePrimaryFault ||
                lastAttemptModel === primaryModel;
            }
          }
        }

        const model = useFallback && fallbackModel ? fallbackModel : primaryModel;
        lastAttemptModel = model;

        const isAdaptiveRetry = attempt > 1 && (timedOut || overloaded || recoverablePrimaryFault);
        const effectiveThinkingLevel = isAdaptiveRetry
          ? ThinkingLevel.LOW
          : requestedThinkingLevel;
        const effectivePrompt =
          attempt > 1 && params.compactPrompt ? params.compactPrompt : params.prompt;
        const effectiveSystemInstruction =
          isAdaptiveRetry && params.compactSystemInstruction
            ? params.compactSystemInstruction
            : params.systemInstruction;
        const effectiveResponseSchema =
          isAdaptiveRetry && params.compactResponseSchema
            ? params.compactResponseSchema
            : params.responseSchema;

        try {
          return await runAttemptCall(
            model,
            useFallback,
            effectiveThinkingLevel,
            effectivePrompt,
            effectiveSystemInstruction,
            effectiveResponseSchema,
            perAttemptTimeoutMs
          );
        } catch (err) {
          lastRawError = err;
          const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
          if (
            isAbortError(err) ||
            msg.includes('execution timeout') ||
            msg.includes('timed out') ||
            msg.includes('deadline_exceeded') ||
            msg.includes('deadline expired') ||
            /\b(?:http\s*)?504\b/.test(msg)
          ) {
            timedOut = true;
          }
          if (
            /\b(?:http\s*)?(?:503|502|500|429)\b/.test(msg) ||
            msg.includes('resource_exhausted') ||
            msg.includes('unavailable') ||
            msg.includes('high demand') ||
            msg.includes('overloaded') ||
            msg.includes('capacity') ||
            msg.includes('bad gateway') ||
            msg.includes('internal server error')
          ) {
            overloaded = true;
          }
          if (
            msg.includes('deadline_exceeded') ||
            msg.includes('deadline expired') ||
            /\b(?:http\s*)?504\b/.test(msg) ||
            msg.includes('empty response') ||
            msg.includes('malformed structured json') ||
            msg.includes('econnreset') ||
            msg.includes('socket hang up') ||
            msg.includes('fetch failed')
          ) {
            recoverablePrimaryFault = true;
          }
          throw err;
        }
      },
      maxAttempts,
      baseDelayMs,
      params.onRetry,
      {
        signal: params.signal,
        deadlineAt,
        minRemainingForRetryMs,
        suppressTerminalWarn:
          params.maxAttempts === undefined &&
          maxAttempts === 1 &&
          Boolean(fallbackModel),
      }
    );
  } catch (err) {
    // Even if autoRetryAttempts is set to 0 in host runtime env, guarantee automatic
    // cross-model fallback when the primary model fails due to temporary overload, upstream 504/network,
    // malformed/empty JSON, or a stalled live stage call (unless caller explicitly set maxAttempts or timeoutMs).
    const canStageTimeoutFallback = timedOut && params.timeoutMs === undefined && baseTimeoutMs >= 15000;
    const canOverloadFallback =
      params.maxAttempts === undefined &&
      maxAttempts === 1 &&
      (overloaded || recoverablePrimaryFault || canStageTimeoutFallback) &&
      Boolean(fallbackModel) &&
      lastAttemptModel === primaryModel &&
      !params.signal?.aborted &&
      !isCancellationError(err);

    if (!canOverloadFallback) {
      if (params.maxAttempts === undefined && maxAttempts === 1 && Boolean(fallbackModel) && !isCancellationError(err)) {
        const msg = redactSensitiveText(err instanceof Error ? err.message : String(err));
        console.warn(`Gemini ${params.label} failed: ${msg.slice(0, 220)}`);
      }
      throw err;
    }

    const remainingBudgetMs = deadlineAt - Date.now();
    const jitter = Math.floor(Math.random() * Math.max(50, Math.min(300, baseDelayMs)));
    const waitMs = Math.min(baseDelayMs + jitter, Math.max(0, remainingBudgetMs - 1000));
    params.onRetry?.(1, err, waitMs);
    await sleepWithAbort(waitMs, params.signal);

    try {
      let consecutiveFallbackTimeouts = 0;
      responseText = await withRetry(
        async (fallbackAttempt) => {
          const budgetLeft = deadlineAt - Date.now();
          if (budgetLeft <= 50) {
            throw err;
          }
          // Attempt 1 uses fallbackModel; Attempt 2 retries primaryModel (LOW + compact) in case fallback stalled or had 503; Attempt 3 uses fallbackModel.
          const tryPrimaryCompact = fallbackAttempt === 2;
          const targetModel = tryPrimaryCompact ? primaryModel : fallbackModel;
          const isFallbackFlag = !tryPrimaryCompact;
          const capMs =
            fallbackAttempt === 1 && baseTimeoutMs >= 60000 && budgetLeft > 58000
              ? 42000
              : baseTimeoutMs;
          const attemptTimeoutMs = Math.min(capMs, Math.max(1000, budgetLeft));
          try {
            return await runAttemptCall(
              targetModel,
              isFallbackFlag,
              ThinkingLevel.LOW,
              params.compactPrompt || params.prompt,
              params.compactSystemInstruction || params.systemInstruction,
              params.compactResponseSchema || params.responseSchema,
              attemptTimeoutMs
            );
          } catch (attemptErr) {
            const attemptMsg = (attemptErr instanceof Error ? attemptErr.message : String(attemptErr)).toLowerCase();
            if (isAbortError(attemptErr) || attemptMsg.includes('execution timeout')) {
              consecutiveFallbackTimeouts += 1;
            } else {
              consecutiveFallbackTimeouts = 0;
            }
            throw attemptErr;
          }
        },
        3,
        baseDelayMs,
        (attempt, retryErr, retryDelayMs) => {
          params.onRetry?.(attempt + 1, retryErr, retryDelayMs);
        },
        {
          signal: params.signal,
          deadlineAt,
          maxWaitMs: 6000,
          minRemainingForRetryMs: Math.min(minRemainingForRetryMs, Math.max(40, Math.round(baseTimeoutMs * 0.12))),
          shouldRetry: () => consecutiveFallbackTimeouts < 2,
        }
      );
    } catch (fallbackErr) {
      throw formatGeminiError(fallbackErr);
    }
  }

  return JSON.parse(responseText) as T;
}
