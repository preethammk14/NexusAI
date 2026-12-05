import fs from 'fs';
import os from 'os';
import path from 'path';
import dotenv from 'dotenv';

// Load .env first, then .env.local (used by `neon deploy` / `neon env pull`),
// strictly with override: false so pre-existing runtime/injected secrets are never overwritten.
dotenv.config({ override: false });
const envLocalPath = path.resolve(process.cwd(), '.env.local');
if (fs.existsSync(envLocalPath)) {
  dotenv.config({ path: envLocalPath, override: false });
}

export function isVercelRuntime(): boolean {
  return process.env.VERCEL === '1' || Boolean(process.env.VERCEL_ENV);
}

function parsePositiveInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    return fallback;
  }
  return parsed;
}

export function getDefaultSqliteDbPath(): string {
  if (isVercelRuntime()) {
    return path.join(os.tmpdir(), 'nexusai-data', 'nexusai.db');
  }
  return path.resolve(process.cwd(), 'data', 'nexusai.db');
}

export function validateSqliteDbPath(raw: string | undefined): {
  path: string;
  warning?: string;
} {
  const trimmed = (raw || '').trim();
  if (!trimmed || trimmed === '""' || trimmed === "''") {
    return { path: '' };
  }
  // Reject database connection URLs accidentally pasted into NEXUS_DB_PATH
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    return {
      path: '',
      warning:
        'Ignoring NEXUS_DB_PATH because a URL/connection string was provided instead of a local SQLite file path; using default data/nexusai.db.',
    };
  }
  return {
    path: isVercelRuntime() && !path.isAbsolute(trimmed)
      ? path.resolve(os.tmpdir(), 'nexusai-data', trimmed)
      : path.resolve(process.cwd(), trimmed),
  };
}

export function validatePostgresUrl(raw: string | undefined): {
  url: string;
  warning?: string;
} {
  const trimmed = (raw || '').trim();
  if (!trimmed) {
    return { url: '' };
  }
  if (/^postgres(ql)?:\/\//i.test(trimmed)) {
    return { url: trimmed };
  }
  return {
    url: '',
    warning:
      'Ignoring DATABASE_URL because it does not use a postgres:// or postgresql:// scheme; falling back to local SQLite.',
  };
}

const DEPRECATED_GEMINI_MODEL_PATTERN =
  /^(?:gemini-1\.0|gemini-1\.5|gemini-2\.0|gemini-2\.5|models\/gemini-1\.|models\/gemini-2\.|gemini-pro(?:-vision)?$)/i;

export function resolveGeminiModels(): {
  geminiPrimaryModel: string;
  geminiFallbackModel: string;
  warnings: string[];
} {
  const clean = (raw: string | undefined) =>
    (raw || '').trim().replace(/^["']|["']$/g, '').trim();

  const warnings: string[] = [];
  const rawPrimary = clean(process.env.GEMINI_PRIMARY_MODEL);
  let geminiPrimaryModel = rawPrimary || 'gemini-4-hydrogen';
  if (rawPrimary && DEPRECATED_GEMINI_MODEL_PATTERN.test(rawPrimary)) {
    warnings.push(
      `Ignoring deprecated GEMINI_PRIMARY_MODEL ("${rawPrimary}"); using supported default "gemini-4-hydrogen".`
    );
    geminiPrimaryModel = 'gemini-4-hydrogen';
  }

  const rawFallback = process.env.GEMINI_FALLBACK_MODEL;
  if (rawFallback === undefined) {
    return {
      geminiPrimaryModel,
      geminiFallbackModel: 'gemini-3.1-flash-lite',
      warnings,
    };
  }
  const cleanedFallback = clean(rawFallback);
  const disabledValues = new Set(['', 'none', 'off', 'disabled', 'false']);
  if (disabledValues.has(cleanedFallback.toLowerCase())) {
    return {
      geminiPrimaryModel,
      geminiFallbackModel: '',
      warnings,
    };
  }

  let geminiFallbackModel = cleanedFallback;
  if (DEPRECATED_GEMINI_MODEL_PATTERN.test(cleanedFallback)) {
    warnings.push(
      `Ignoring deprecated GEMINI_FALLBACK_MODEL ("${cleanedFallback}"); using supported default "gemini-3.1-flash-lite".`
    );
    geminiFallbackModel = 'gemini-3.1-flash-lite';
  }

  return {
    geminiPrimaryModel,
    geminiFallbackModel,
    warnings,
  };
}

export interface StageTimeouts {
  planner: number;
  research: number;
  analysis: number;
  verification: number;
  critic: number;
  report: number;
}

export function getServerConfig() {
  const cleanSecret = (raw: string | undefined) =>
    (raw || '').trim().replace(/^["']|["']$/g, '').trim();

  const geminiApiKey = cleanSecret(process.env.GEMINI_API_KEY);
  const tavilyApiKey = cleanSecret(process.env.TAVILY_API_KEY);
  const { geminiPrimaryModel, geminiFallbackModel, warnings: modelWarnings } = resolveGeminiModels();
  const pgCheck = validatePostgresUrl(process.env.DATABASE_URL || process.env.POSTGRES_URL);
  const pgUnpooledCheck = validatePostgresUrl(
    process.env.DATABASE_URL_UNPOOLED || process.env.POSTGRES_URL_NON_POOLING
  );
  const sqliteCheck = validateSqliteDbPath(process.env.NEXUS_DB_PATH);

  const environmentWarnings: string[] = [...modelWarnings];
  if (pgCheck.warning) environmentWarnings.push(pgCheck.warning);
  if (pgUnpooledCheck.warning) environmentWarnings.push(pgUnpooledCheck.warning);
  if (sqliteCheck.warning) environmentWarnings.push(sqliteCheck.warning);

  const databaseUrl = pgCheck.url;
  const databaseUrlUnpooled = pgUnpooledCheck.url;
  const nexusDbPath = sqliteCheck.path;
  const effectiveSqliteDbPath = nexusDbPath || getDefaultSqliteDbPath();

  if (isVercelRuntime() && !databaseUrl) {
    environmentWarnings.push(
      'Running on Vercel without DATABASE_URL; using ephemeral /tmp SQLite storage. Configure Neon/PostgreSQL DATABASE_URL for durable persistence across serverless invocations.'
    );
  }

  const isPlaceholderGemini =
    !geminiApiKey ||
    geminiApiKey === 'MY_GEMINI_API_KEY' ||
    geminiApiKey.startsWith('YOUR_');

  const isPlaceholderTavily =
    !tavilyApiKey ||
    tavilyApiKey === 'MY_TAVILY_API_KEY' ||
    tavilyApiKey.startsWith('YOUR_');

  const agentTimeoutMs = parsePositiveInt(process.env.AGENT_TIMEOUT_MS, 90000, 15000, 180000);
  const autoRetryAttempts = parsePositiveInt(process.env.GEMINI_AUTO_RETRY_ATTEMPTS, 2, 0, 3);
  if (autoRetryAttempts === 0) {
    environmentWarnings.push(
      'GEMINI_AUTO_RETRY_ATTEMPTS is set to 0 in runtime config, disabling automatic 504/timeout retries (set to 2 or unset for full retry resilience; overload fallback remains active).'
    );
  }

  const stageTimeouts: StageTimeouts = {
    planner: parsePositiveInt(
      process.env.GEMINI_PLANNER_TIMEOUT_MS,
      Math.min(85000, Math.max(60000, Math.round(agentTimeoutMs * 0.8))),
      10000,
      150000
    ),
    research: parsePositiveInt(
      process.env.GEMINI_RESEARCH_TIMEOUT_MS,
      Math.min(80000, Math.max(55000, Math.round(agentTimeoutMs * 0.75))),
      10000,
      150000
    ),
    analysis: parsePositiveInt(
      process.env.GEMINI_ANALYSIS_TIMEOUT_MS,
      Math.min(70000, Math.max(45000, Math.round(agentTimeoutMs * 0.85))),
      15000,
      150000
    ),
    verification: parsePositiveInt(
      process.env.GEMINI_VERIFICATION_TIMEOUT_MS,
      Math.min(75000, Math.max(45000, Math.round(agentTimeoutMs * 0.85))),
      15000,
      150000
    ),
    critic: parsePositiveInt(
      process.env.GEMINI_CRITIC_TIMEOUT_MS,
      Math.min(70000, Math.max(45000, Math.round(agentTimeoutMs * 0.85))),
      15000,
      150000
    ),
    report: parsePositiveInt(
      process.env.GEMINI_REPORT_TIMEOUT_MS,
      Math.min(85000, Math.max(50000, Math.round(agentTimeoutMs * 0.95))),
      15000,
      180000
    ),
  };

  return {
    port: parsePositiveInt(process.env.PORT, 3000, 1, 65535),
    geminiApiKey: isPlaceholderGemini ? '' : geminiApiKey,
    tavilyApiKey: isPlaceholderTavily ? '' : tavilyApiKey,
    geminiPrimaryModel,
    geminiFallbackModel,
    databaseUrl,
    databaseUrlUnpooled,
    nexusDbPath,
    effectiveSqliteDbPath,
    environmentWarnings,
    persistenceBackend: (databaseUrl ? 'postgres' : 'sqlite') as 'postgres' | 'sqlite',
    durableExternalDatabaseConfigured: Boolean(databaseUrl),
    geminiConfigured: !isPlaceholderGemini,
    tavilyConfigured: !isPlaceholderTavily,
    activeSearchProvider: (!isPlaceholderTavily ? 'tavily' : 'google_search_grounding') as
      | 'tavily'
      | 'google_search_grounding',
    maxCycles: parsePositiveInt(process.env.RESEARCH_MAX_CYCLES, 2, 1, 4),
    agentTimeoutMs,
    autoRetryAttempts,
    stageTimeouts,
    researchRequestTimeoutMs: parsePositiveInt(
      process.env.RESEARCH_REQUEST_TIMEOUT_MS,
      18000,
      5000,
      45000
    ),
  };
}
