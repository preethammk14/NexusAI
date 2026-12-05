import {
  Router,
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from 'express';
import { getServerConfig, isVercelRuntime } from '../config/env.ts';
import {
  isDatabaseConnectionError,
  redactDatabaseError,
  sessionStore,
  type DurableSessionStore,
} from '../services/sessionStore.ts';
import { scheduleBackgroundTask } from '../services/backgroundTask.ts';
import {
  orchestrator,
  verifyContinuationSignature,
  type ResearchOrchestrator,
} from '../orchestration/orchestrator.ts';
import type {
  ResearchDepth,
  ResearchMode,
  ResearchStreamEvent,
} from '../../src/types/research.ts';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_DEPTHS = new Set<ResearchDepth>(['quick', 'standard', 'deep']);
const VALID_MODES = new Set<ResearchMode>(['balanced', 'academic', 'market']);

const DEFAULT_RATE_WINDOW_MS = 10 * 60 * 1000;
const DEFAULT_MAX_RUNS_PER_WINDOW = 30;
const DEFAULT_API_REQUEST_TIMEOUT_MS = 20000;
const DUPLICATE_SUBMISSION_WINDOW_MS = 15000;

export interface RateLimiterOptions {
  windowMs: number;
  maxRequests: number;
  maxBuckets?: number;
  cleanupIntervalMs?: number;
  errorMessage?: string;
}

export interface RateLimiterInstance {
  check: (req: Request, res: Response) => boolean;
  middleware: RequestHandler;
  cleanup: (now?: number) => number;
  clear: () => void;
  size: () => number;
  stop: () => void;
}

export function createRateLimiter(options: RateLimiterOptions): RateLimiterInstance {
  const buckets = new Map<string, number[]>();
  const maxBuckets = options.maxBuckets ?? 5000;
  const cleanupIntervalMs = options.cleanupIntervalMs ?? Math.min(options.windowMs, 60000);
  const errorMessage =
    options.errorMessage ||
    'Rate limit exceeded. Wait a moment before sending more requests.';

  const cleanup = (now = Date.now()): number => {
    let removed = 0;
    for (const [key, timestamps] of buckets.entries()) {
      const fresh = timestamps.filter((ts) => now - ts < options.windowMs);
      if (fresh.length === 0) {
        buckets.delete(key);
        removed += 1;
      } else if (fresh.length !== timestamps.length) {
        buckets.set(key, fresh);
      }
    }
    return removed;
  };

  const cleanupTimer = setInterval(() => {
    cleanup();
  }, cleanupIntervalMs);
  cleanupTimer.unref?.();

  const check = (req: Request, res: Response): boolean => {
    const clientIp = req.ip || req.socket?.remoteAddress || 'unknown';
    const now = Date.now();
    const existing = buckets.get(clientIp) || [];
    const timestamps = existing.filter((ts) => now - ts < options.windowMs);

    if (timestamps.length >= options.maxRequests) {
      const oldest = timestamps[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + options.windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({ error: errorMessage });
      return false;
    }

    if (!buckets.has(clientIp) && buckets.size >= maxBuckets) {
      cleanup(now);
      if (buckets.size >= maxBuckets) {
        const oldestKey = buckets.keys().next().value;
        if (oldestKey !== undefined) buckets.delete(oldestKey);
      }
    }

    timestamps.push(now);
    buckets.set(clientIp, timestamps);
    return true;
  };

  const middleware: RequestHandler = (req, res, next) => {
    if (!check(req, res)) return;
    next();
  };

  return {
    check,
    middleware,
    cleanup,
    clear: () => buckets.clear(),
    size: () => buckets.size,
    stop: () => clearInterval(cleanupTimer),
  };
}

type AsyncRouteHandler = (
  req: Request,
  res: Response,
  next: NextFunction
) => Promise<unknown>;

function asyncHandler(fn: AsyncRouteHandler): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function sanitizeInputText(raw: string): string {
  return raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
}

export interface ResearchRouterDeps {
  store?: DurableSessionStore;
  orch?: Pick<
    ResearchOrchestrator,
    'startSession' | 'resumeSession' | 'retrySession' | 'cancelSession' | 'runApprovedFollowUpCycle' | 'subscribe'
  > & {
    hasActiveRun?: (sessionId: string) => boolean;
  };
  mutationRateLimiter?: RateLimiterInstance;
  requestTimeoutMs?: number;
}

export function createResearchRouter(deps: ResearchRouterDeps = {}): Router {
  const router = Router();
  const store = deps.store ?? sessionStore;
  const orch = deps.orch ?? orchestrator;
  const requestTimeoutMs = deps.requestTimeoutMs ?? DEFAULT_API_REQUEST_TIMEOUT_MS;
  const mutationRateLimiter =
    deps.mutationRateLimiter ??
    createRateLimiter({
      windowMs: DEFAULT_RATE_WINDOW_MS,
      maxRequests: DEFAULT_MAX_RUNS_PER_WINDOW,
      errorMessage:
        'Rate limit exceeded. Wait a few minutes before starting another research session.',
    });

  const recentSubmissions = new Map<string, { sessionId: string; expiresAt: number }>();
  const inFlightSessionOps = new Set<string>();

  const dedupeCleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of recentSubmissions.entries()) {
      if (entry.expiresAt <= now) {
        recentSubmissions.delete(key);
      }
    }
  }, 30000);
  dedupeCleanupTimer.unref?.();

  // Apply sensible request timeouts to non-SSE API routes
  router.use((req, res, next) => {
    if (req.path.endsWith('/stream')) {
      next();
      return;
    }

    const timer = setTimeout(() => {
      if (!res.headersSent) {
        res.status(504).json({ error: 'API request timed out.' });
      }
    }, requestTimeoutMs);
    timer.unref?.();

    const clear = () => clearTimeout(timer);
    res.on('finish', clear);
    res.on('close', clear);
    next();
  });

  router.get(
    '/health',
    asyncHandler(async (_req, res) => {
      const cfg = getServerConfig();
      const dbHealth = await store.checkHealth();
      res.json({
        geminiConfigured: cfg.geminiConfigured,
        tavilyConfigured: cfg.tavilyConfigured,
        activeSearchProvider: cfg.activeSearchProvider,
        geminiPrimaryModel: cfg.geminiPrimaryModel,
        geminiFallbackModel: cfg.geminiFallbackModel || null,
        ...(cfg.environmentWarnings.length > 0
          ? { environmentWarnings: cfg.environmentWarnings }
          : {}),
        persistenceBackend: dbHealth.backend,
        durableExternalDatabaseConfigured: cfg.durableExternalDatabaseConfigured,
        databaseConnected: dbHealth.ok,
        databaseLatencyMs: dbHealth.latencyMs,
        ...(dbHealth.error ? { databaseStatusMessage: redactDatabaseError(dbHealth.error) } : {}),
        maxCycles: cfg.maxCycles,
        agentTimeoutMs: cfg.agentTimeoutMs,
        autoRetryAttempts: cfg.autoRetryAttempts,
      });
    })
  );

  router.get(
    '/sessions',
    asyncHandler(async (req, res) => {
      const q = typeof req.query.q === 'string' ? sanitizeInputText(req.query.q).slice(0, 200) : '';
      const sessions = await store.listAll(q);
      res.json({ sessions });
    })
  );

  router.post(
    '/sessions',
    asyncHandler(async (req, res) => {
      if (!mutationRateLimiter.check(req, res)) return;

      if (!isPlainObject(req.body)) {
        return res.status(400).json({ error: 'Request body must be a JSON object.' });
      }

      const cfg = getServerConfig();
      if (!cfg.geminiConfigured) {
        return res.status(503).json({
          error:
            'GEMINI_API_KEY is missing or unconfigured on the server. Add GEMINI_API_KEY in Settings > Secrets to run multi-agent research.',
        });
      }

      if (typeof req.body.question !== 'string') {
        return res.status(400).json({
          error: 'Research question must be a string between 10 and 8000 characters.',
        });
      }

      const rawQuestion = sanitizeInputText(req.body.question);
      const depth = req.body.depth as ResearchDepth;
      const mode = req.body.mode as ResearchMode;

      if (rawQuestion.length < 10 || rawQuestion.length > 8000) {
        return res.status(400).json({
          error: 'Research question must be between 10 and 8000 characters.',
        });
      }

      if (!VALID_DEPTHS.has(depth)) {
        return res.status(400).json({ error: 'Invalid research depth.' });
      }

      if (!VALID_MODES.has(mode)) {
        return res.status(400).json({ error: 'Invalid research mode.' });
      }

      // Duplicate submission protection (per client + normalized question/config or Idempotency-Key)
      const now = Date.now();
      const clientIp = req.ip || req.socket?.remoteAddress || 'unknown';
      const idempotencyKey =
        typeof req.get('idempotency-key') === 'string'
          ? req.get('idempotency-key')!.trim().slice(0, 128)
          : '';
      const signatureKey = `sig:${clientIp}:${depth}:${mode}:${rawQuestion.replace(/\s+/g, ' ').toLowerCase()}`;
      const idemKey = idempotencyKey ? `idem:${clientIp}:${idempotencyKey}` : '';

      const existingEntry =
        (idemKey ? recentSubmissions.get(idemKey) : undefined) ??
        recentSubmissions.get(signatureKey);

      if (existingEntry && existingEntry.expiresAt > now) {
        const activeDup = await store.getById(existingEntry.sessionId);
        if (
          activeDup &&
          (activeDup.status === 'QUEUED' ||
            activeDup.status === 'RUNNING' ||
            activeDup.status === 'RETRYING')
        ) {
          return res.status(409).json({
            error:
              'Duplicate research submission detected while an identical run is already in progress.',
            sessionId: activeDup.id,
          });
        }
      }

      const maxCycles = depth === 'quick' ? 1 : cfg.maxCycles;
      const session = await store.createSession({
        question: rawQuestion,
        depth,
        mode,
        maxCycles,
      });

      const expiresAt = now + DUPLICATE_SUBMISSION_WINDOW_MS;
      recentSubmissions.set(signatureKey, { sessionId: session.id, expiresAt });
      if (idemKey) {
        recentSubmissions.set(idemKey, { sessionId: session.id, expiresAt });
      }

      // Launch asynchronous durable multi-agent orchestration without holding HTTP request open
      const startRunPromise = orch.startSession(session.id).catch(async (err) => {
        console.error(`Orchestrator start failure for ${session.id}:`, err);
        try {
          await store.updateSession(session.id, (s) => {
            if (s.status === 'QUEUED' || s.status === 'RUNNING' || s.status === 'RETRYING') {
              s.status = 'FAILED';
              s.currentStage = 'halted';
              s.errorMessage =
                err instanceof Error ? err.message : 'Research orchestration failed to start.';
            }
          });
        } catch (updateErr) {
          console.error(`Failed to mark session ${session.id} as FAILED:`, updateErr);
        }
      });
      scheduleBackgroundTask(startRunPromise);

      return res.status(201).json({ session });
    })
  );

  router.get(
    '/sessions/run/:runId',
    asyncHandler(async (req, res) => {
      const { runId } = req.params;
      if (!UUID_REGEX.test(runId)) {
        return res.status(400).json({ error: 'Invalid researchRunId format.' });
      }
      const session = await store.getByRunId(runId);
      if (!session) {
        return res.status(404).json({ error: 'Research run not found.' });
      }
      return res.json({ session });
    })
  );

  router.get(
    '/sessions/:id',
    asyncHandler(async (req, res) => {
      const { id } = req.params;
      if (!UUID_REGEX.test(id)) {
        return res.status(400).json({ error: 'Invalid session ID format.' });
      }
      const session = await store.getById(id);
      if (!session) {
        return res.status(404).json({ error: 'Research session not found.' });
      }

      // On serverless runtimes (or when explicitly requested), transparently recover stale leases
      // or cleanly handed-off checkpoints during normal client polling without requiring user clicks.
      const allowAutoResume =
        (isVercelRuntime() && !deps.store) || req.query.autoResume === '1';
      if (allowAutoResume) {
        const cfg = getServerConfig();
        const isRecoverableStatus =
          session.status === 'QUEUED' ||
          session.status === 'PENDING' ||
          session.status === 'RUNNING' ||
          session.status === 'RETRYING' ||
          session.status === 'PAUSED';
        const nowIso = new Date().toISOString();
        const hasLiveLease =
          Boolean(session.leaseOwner) &&
          Boolean(session.leaseExpiresAt) &&
          session.leaseExpiresAt! > nowIso;
        const alreadyRunningHere = orch.hasActiveRun ? orch.hasActiveRun(id) : false;

        if (
          cfg.geminiConfigured &&
          isRecoverableStatus &&
          !hasLiveLease &&
          !alreadyRunningHere &&
          !inFlightSessionOps.has(`continue:${id}`)
        ) {
          inFlightSessionOps.add(`continue:${id}`);
          const continueTask = Promise.resolve(orch.resumeSession(id))
            .catch((err) => {
              console.warn(`Auto-continuation trigger warning for ${id}:`, err);
            })
            .finally(() => {
              inFlightSessionOps.delete(`continue:${id}`);
            });
          scheduleBackgroundTask(continueTask);
        }
      }

      return res.json({ session });
    })
  );

  router.post(
    '/sessions/:id/continue',
    asyncHandler(async (req, res) => {
      const { id } = req.params;
      if (!UUID_REGEX.test(id)) {
        return res.status(400).json({ error: 'Invalid session ID format.' });
      }

      const sigHeader = req.get('x-nexus-continue-sig');
      const isSignedInternal = verifyContinuationSignature(id, sigHeader);
      if (!isSignedInternal && !mutationRateLimiter.check(req, res)) {
        return;
      }

      const cfg = getServerConfig();
      if (!cfg.geminiConfigured) {
        return res.status(503).json({
          error: 'GEMINI_API_KEY is not configured on the server.',
        });
      }

      if (inFlightSessionOps.has(`continue:${id}`)) {
        return res.status(409).json({ error: 'Continuation already in progress for this session.' });
      }

      inFlightSessionOps.add(`continue:${id}`);
      try {
        const updated = await orch.resumeSession(id);
        if (!updated) {
          return res.status(404).json({ error: 'Research session not found.' });
        }
        return res.status(202).json({ accepted: true, session: updated });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Unable to continue research session.';
        const status = message.includes('not found') ? 404 : 409;
        return res.status(status).json({ error: message });
      } finally {
        inFlightSessionOps.delete(`continue:${id}`);
      }
    })
  );

  router.get(
    '/sessions/:id/stream',
    asyncHandler(async (req, res) => {
      const { id } = req.params;
      if (!UUID_REGEX.test(id)) {
        return res.status(400).json({ error: 'Invalid session ID format.' });
      }

      const session = await store.getById(id);
      if (!session) {
        return res.status(404).json({ error: 'Research session not found.' });
      }

      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders?.();

      const sendEvent = (event: ResearchStreamEvent) => {
        if (res.writableEnded || res.destroyed) return;
        try {
          res.write(`data: ${JSON.stringify(event)}\n\n`);
        } catch {
          cleanupStream();
        }
      };

      const unsubscribe = orch.subscribe(id, (event) => {
        sendEvent(event);
      });

      const keepAlive = setInterval(() => {
        if (res.writableEnded || res.destroyed) {
          cleanupStream();
          return;
        }
        try {
          res.write(': keepalive\n\n');
        } catch {
          cleanupStream();
        }
      }, 15000);
      keepAlive.unref?.();

      let cleaned = false;
      const cleanupStream = () => {
        if (cleaned) return;
        cleaned = true;
        clearInterval(keepAlive);
        unsubscribe();
      };

      req.on('close', cleanupStream);
      res.on('error', cleanupStream);

      sendEvent({ type: 'session_snapshot', session });
    })
  );

  router.post(
    '/sessions/:id/resume',
    asyncHandler(async (req, res) => {
      if (!mutationRateLimiter.check(req, res)) return;

      const { id } = req.params;
      if (!UUID_REGEX.test(id)) {
        return res.status(400).json({ error: 'Invalid session ID format.' });
      }

      const cfg = getServerConfig();
      if (!cfg.geminiConfigured) {
        return res.status(503).json({
          error: 'GEMINI_API_KEY is not configured on the server.',
        });
      }

      if (inFlightSessionOps.has(`resume:${id}`)) {
        return res.status(409).json({ error: 'Resume request already in progress for this session.' });
      }

      inFlightSessionOps.add(`resume:${id}`);
      try {
        const updated = await orch.resumeSession(id);
        if (!updated) {
          return res.status(404).json({ error: 'Research session not found.' });
        }
        return res.status(202).json({ accepted: true, session: updated });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Unable to resume research session.';
        const status = message.includes('not found') ? 404 : 409;
        return res.status(status).json({ error: message });
      } finally {
        inFlightSessionOps.delete(`resume:${id}`);
      }
    })
  );

  router.post(
    '/sessions/:id/retry',
    asyncHandler(async (req, res) => {
      if (!mutationRateLimiter.check(req, res)) return;

      const { id } = req.params;
      if (!UUID_REGEX.test(id)) {
        return res.status(400).json({ error: 'Invalid session ID format.' });
      }

      if (req.body !== undefined && !isPlainObject(req.body)) {
        return res.status(400).json({ error: 'Request body must be a JSON object.' });
      }

      if (
        req.body &&
        req.body.restartFromScratch !== undefined &&
        typeof req.body.restartFromScratch !== 'boolean'
      ) {
        return res.status(400).json({ error: 'restartFromScratch must be a boolean.' });
      }

      const cfg = getServerConfig();
      if (!cfg.geminiConfigured) {
        return res.status(503).json({
          error: 'GEMINI_API_KEY is not configured on the server.',
        });
      }

      if (inFlightSessionOps.has(`retry:${id}`)) {
        return res.status(409).json({ error: 'Retry request already in progress for this session.' });
      }

      inFlightSessionOps.add(`retry:${id}`);
      try {
        const session = await store.getById(id);
        if (!session) {
          return res.status(404).json({ error: 'Research session not found.' });
        }

        if (session.status === 'RUNNING') {
          return res.status(409).json({ error: 'Research session is currently executing.' });
        }

        const restartFromScratch = req.body?.restartFromScratch === true;
        const updated = await orch.retrySession(id, { restartFromScratch });
        return res.status(202).json({ accepted: true, session: updated });
      } catch (err) {
        return res.status(409).json({
          error: err instanceof Error ? err.message : 'Unable to retry research session.',
        });
      } finally {
        inFlightSessionOps.delete(`retry:${id}`);
      }
    })
  );

  router.post(
    '/sessions/:id/cancel',
    asyncHandler(async (req, res) => {
      const { id } = req.params;
      if (!UUID_REGEX.test(id)) {
        return res.status(400).json({ error: 'Invalid session ID format.' });
      }

      const session = await store.getById(id);
      if (!session) {
        return res.status(404).json({ error: 'Research session not found.' });
      }

      const updated = await orch.cancelSession(id);
      return res.json({ cancelled: true, session: updated });
    })
  );

  router.post(
    '/sessions/:id/refine',
    asyncHandler(async (req, res) => {
      if (!mutationRateLimiter.check(req, res)) return;

      const { id } = req.params;
      if (!UUID_REGEX.test(id)) {
        return res.status(400).json({ error: 'Invalid session ID format.' });
      }

      if (req.body !== undefined && !isPlainObject(req.body)) {
        return res.status(400).json({ error: 'Request body must be a JSON object.' });
      }

      const rawQueriesInput = req.body?.followUpQueries;
      if (rawQueriesInput !== undefined && !Array.isArray(rawQueriesInput)) {
        return res.status(400).json({ error: 'followUpQueries must be an array of query strings.' });
      }

      const cfg = getServerConfig();
      if (!cfg.geminiConfigured) {
        return res.status(503).json({
          error: 'GEMINI_API_KEY is not configured on the server.',
        });
      }

      if (inFlightSessionOps.has(`refine:${id}`)) {
        return res.status(409).json({ error: 'Follow-up cycle request already in progress.' });
      }

      inFlightSessionOps.add(`refine:${id}`);
      try {
        const session = await store.getById(id);
        if (!session) {
          return res.status(404).json({ error: 'Research session not found.' });
        }

        if (session.status === 'RUNNING') {
          return res.status(409).json({ error: 'Research session is currently executing.' });
        }

        const rawQueries = Array.isArray(rawQueriesInput)
          ? rawQueriesInput
              .filter((q: unknown): q is string => typeof q === 'string')
              .map((q: string) => sanitizeInputText(q))
              .filter((q: string) => q.length >= 3 && q.length <= 300)
              .slice(0, 3)
          : undefined;

        const followUpPromise = orch.runApprovedFollowUpCycle(id, rawQueries).catch((err) => {
          console.error(`Refinement error for ${id}:`, err);
        });
        scheduleBackgroundTask(followUpPromise);

        return res.status(202).json({ accepted: true, sessionId: id });
      } finally {
        inFlightSessionOps.delete(`refine:${id}`);
      }
    })
  );

  router.get(
    '/sessions/:id/export/markdown',
    asyncHandler(async (req, res) => {
      const { id } = req.params;
      if (!UUID_REGEX.test(id)) {
        return res.status(400).json({ error: 'Invalid session ID format.' });
      }

      const session = await store.getById(id);
      if (!session || !session.report) {
        return res.status(404).json({ error: 'Completed report not found for this session.' });
      }

      const slug =
        session.report.title
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '')
          .slice(0, 48) || 'research-report';

      res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="nexusai-${slug}.md"`);
      return res.send(session.report.markdownReport);
    })
  );

  router.delete(
    '/sessions/:id',
    asyncHandler(async (req, res) => {
      const { id } = req.params;
      if (!UUID_REGEX.test(id)) {
        return res.status(400).json({ error: 'Invalid session ID format.' });
      }

      const deleted = await store.deleteById(id);
      if (!deleted) {
        return res.status(404).json({ error: 'Research session not found.' });
      }
      return res.json({ deleted: true, id });
    })
  );

  // Consistent JSON error handler for API router
  router.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return;
    if (err instanceof SyntaxError && 'body' in err) {
      res.status(400).json({ error: 'Malformed JSON request payload.' });
      return;
    }
    if (isDatabaseConnectionError(err)) {
      console.error('[NexusAI DB error]', redactDatabaseError(err));
      res.status(503).json({
        error:
          'Research database is temporarily unavailable. Please verify connection settings or retry shortly.',
      });
      return;
    }
    const statusCandidate =
      err && typeof err === 'object' && 'status' in err
        ? Number((err as { status: unknown }).status)
        : 500;
    const status = Number.isInteger(statusCandidate) && statusCandidate >= 400 && statusCandidate < 600
      ? statusCandidate
      : 500;
    const message =
      status < 500 && err instanceof Error
        ? err.message
        : 'An unexpected server error occurred while processing the request.';
    if (status >= 500) {
      console.error('[NexusAI API error]', redactDatabaseError(err));
    }
    res.status(status).json({ error: message });
  });

  return router;
}

export const researchRouter = createResearchRouter();

