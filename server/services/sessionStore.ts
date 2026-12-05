import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import pg from 'pg';
import { getServerConfig, isVercelRuntime } from '../config/env.ts';

interface SqlitePreparedStatement {
  run(...params: unknown[]): { changes: number | bigint };
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
}

interface SqliteDatabaseLike {
  exec(sql: string): void;
  prepare(sql: string): SqlitePreparedStatement;
  close(): void;
}

type SqliteDatabaseSyncCtor = new (
  dbPath: string,
  options?: { readOnly?: boolean }
) => SqliteDatabaseLike;

let cachedSqliteCtor: SqliteDatabaseSyncCtor | null = null;

async function loadSqliteDatabaseSync(): Promise<SqliteDatabaseSyncCtor> {
  if (cachedSqliteCtor) return cachedSqliteCtor;
  const mod = await import('node:sqlite');
  cachedSqliteCtor = mod.DatabaseSync as unknown as SqliteDatabaseSyncCtor;
  return cachedSqliteCtor;
}
import {
  normalizeLegacyAgentStatus,
  normalizeLegacySessionStatus,
  ORDERED_AGENT_IDS,
  TERMINAL_AGENT_SUCCESS_STATES,
} from '../orchestration/stateMachine.ts';
import type {
  AgentExecutionState,
  AgentId,
  AgentStatus,
  ErrorCategory,
  PipelineStage,
  ResearchDepth,
  ResearchMode,
  ResearchSession,
} from '../../src/types/research.ts';

const { Pool } = pg;

export function redactDatabaseError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw
    .replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, '[REDACTED_DATABASE_URL]')
    .replace(/(password|pwd|secret|token)=([^\s&;]+)/gi, '$1=[REDACTED]')
    .slice(0, 220);
}

export function isDatabaseConnectionError(error: unknown): boolean {
  const msg = (error instanceof Error ? error.message : String(error)).toLowerCase();
  const code =
    error && typeof error === 'object' && 'code' in error
      ? String((error as { code?: unknown }).code || '').toUpperCase()
      : '';
  return (
    code === 'ECONNREFUSED' ||
    code === 'ENOTFOUND' ||
    code === 'EAI_AGAIN' ||
    code === 'ETIMEDOUT' ||
    code === 'ECONNRESET' ||
    code === '57P01' ||
    code === '57P02' ||
    code === '57P03' ||
    code === '08000' ||
    code === '08001' ||
    code === '08003' ||
    code === '08006' ||
    msg.includes('econnrefused') ||
    msg.includes('enotfound') ||
    msg.includes('etimedout') ||
    msg.includes('connection terminated') ||
    msg.includes('timeout expired') ||
    msg.includes('connect ') ||
    msg.includes('the database system is starting up') ||
    msg.includes('too many clients') ||
    msg.includes('database') ||
    msg.includes('sqlite') ||
    msg.includes('postgres')
  );
}

export function createInitialAgentState<T>(agentId: AgentId): AgentExecutionState<T> {
  return {
    agentId,
    executionId: null,
    status: 'QUEUED',
    progress: 0,
    currentTask: 'Waiting in orchestration queue',
    startedAt: null,
    completedAt: null,
    durationMs: null,
    cycle: 0,
    retryCount: 0,
    lastCheckpoint: null,
    output: null,
    error: null,
    errorCategory: null,
  };
}

export function normalizeSessionRecord(raw: ResearchSession): ResearchSession {
  const status = normalizeLegacySessionStatus(raw.status);
  const normalizedAgents = { ...raw.agents };

  for (const agentId of ORDERED_AGENT_IDS) {
    const existing = normalizedAgents[agentId];
    if (!existing) {
      (normalizedAgents[agentId] as AgentExecutionState) = createInitialAgentState(agentId);
      continue;
    }
    normalizedAgents[agentId] = {
      ...existing,
      agentId,
      executionId: existing.executionId ?? null,
      status: normalizeLegacyAgentStatus(existing.status),
      retryCount: typeof existing.retryCount === 'number' ? existing.retryCount : 0,
      lastCheckpoint: existing.lastCheckpoint ?? null,
      errorCategory: existing.errorCategory ?? null,
    } as never;
  }

  return {
    ...raw,
    researchRunId: raw.researchRunId || crypto.randomUUID(),
    status,
    currentStage: raw.currentStage || (status === 'COMPLETED' || status === 'COMPLETED_WITH_WARNINGS' ? 'completed' : 'planner'),
    currentAgent: raw.currentAgent ?? null,
    retryCount: typeof raw.retryCount === 'number' ? raw.retryCount : 0,
    lastCheckpoint: raw.lastCheckpoint ?? null,
    errorCategory: raw.errorCategory ?? null,
    leaseOwner: raw.leaseOwner ?? null,
    leaseExpiresAt: raw.leaseExpiresAt ?? null,
    heartbeatAt: raw.heartbeatAt ?? null,
    agents: normalizedAgents,
  };
}

function deriveCompletedCheckpointsCount(session: ResearchSession): number {
  return ORDERED_AGENT_IDS.filter((id) =>
    TERMINAL_AGENT_SUCCESS_STATES.has(session.agents[id].status)
  ).length;
}

function applyInterruptionRecovery(session: ResearchSession, nowIso: string): boolean {
  let changed = false;

  // Recover any agents that were stuck in RUNNING or RETRYING when the previous worker died
  for (const agentId of ORDERED_AGENT_IDS) {
    const agent = session.agents[agentId];
    if (agent.status === 'RUNNING' || agent.status === 'RETRYING') {
      agent.status = 'PAUSED';
      agent.currentTask = 'Interrupted by server restart — ready to resume from checkpoint';
      agent.error = null;
      changed = true;
    }
  }

  // If the session was actively running/retrying/queued or had an expired lease, mark RETRYING/PAUSED
  if (
    session.status === 'RUNNING' ||
    session.status === 'RETRYING' ||
    session.status === 'QUEUED'
  ) {
    session.status = 'PAUSED';
    session.errorMessage =
      'Previous server process exited mid-run. Preserved completed checkpoints and queued automatic recovery.';
    session.leaseOwner = null;
    session.leaseExpiresAt = null;
    session.updatedAt = nowIso;
    changed = true;
  } else if (session.leaseOwner) {
    session.leaseOwner = null;
    session.leaseExpiresAt = null;
    changed = true;
  }

  return changed;
}

export interface StageCheckpointInput<K extends AgentId = AgentId> {
  sessionId: string;
  researchRunId: string;
  executionId: string;
  agentId: K;
  cycle: number;
  status: AgentStatus;
  progress: number;
  currentTask: string;
  startedAt: string | null;
  completedAt: string | null;
  durationMs: number | null;
  retryCount: number;
  output?: NonNullable<ResearchSession['agents'][K]['output']> | null;
  error?: string | null;
  errorCategory?: ErrorCategory | null;
  nextStage?: PipelineStage;
  nextAgent?: AgentId | null;
  checkpointLabel?: string | null;
  applySessionArtifact?: (session: ResearchSession) => void;
}

export interface DurableSessionStore {
  readonly backend: 'sqlite' | 'postgres';
  init(): Promise<void>;
  close(): Promise<void>;
  createSession(params: {
    question: string;
    depth: ResearchDepth;
    mode: ResearchMode;
    maxCycles: number;
  }): Promise<ResearchSession>;
  getById(id: string): Promise<ResearchSession | undefined>;
  getByRunId(runId: string): Promise<ResearchSession | undefined>;
  listAll(query?: string): Promise<ResearchSession[]>;
  updateSession(
    id: string,
    updater: (session: ResearchSession) => void
  ): Promise<ResearchSession | undefined>;
  acquireLease(sessionId: string, workerId: string, leaseTtlMs: number): Promise<boolean>;
  renewLease(sessionId: string, workerId: string, leaseTtlMs: number): Promise<boolean>;
  releaseLease(sessionId: string, workerId: string): Promise<void>;
  saveStageCheckpoint<K extends AgentId>(
    input: StageCheckpointInput<K>
  ): Promise<{ applied: boolean; session: ResearchSession | undefined }>;
  recoverInterruptedSessions(): Promise<ResearchSession[]>;
  deleteById(id: string): Promise<boolean>;
  checkHealth(): Promise<{ ok: boolean; backend: 'sqlite' | 'postgres'; latencyMs: number; error?: string }>;
}

function buildNewSession(params: {
  question: string;
  depth: ResearchDepth;
  mode: ResearchMode;
  maxCycles: number;
}): ResearchSession {
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(),
    researchRunId: crypto.randomUUID(),
    question: params.question,
    depth: params.depth,
    mode: params.mode,
    status: 'QUEUED',
    currentStage: 'planner',
    currentAgent: 'planner',
    currentCycle: 1,
    maxCycles: params.maxCycles,
    retryCount: 0,
    lastCheckpoint: null,
    searchProviderUsed: null,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    errorMessage: null,
    errorCategory: null,
    leaseOwner: null,
    leaseExpiresAt: null,
    heartbeatAt: null,
    agents: {
      planner: createInitialAgentState('planner'),
      research: createInitialAgentState('research'),
      analysis: createInitialAgentState('analysis'),
      verification: createInitialAgentState('verification'),
      critic: createInitialAgentState('critic'),
      report: createInitialAgentState('report'),
    },
    plan: null,
    evidence: null,
    analysis: null,
    verification: null,
    critic: null,
    report: null,
  };
}

class SqliteSessionStore implements DurableSessionStore {
  readonly backend = 'sqlite' as const;
  private db: SqliteDatabaseLike | null = null;
  private memoryFallback: InMemorySessionStore | null = null;
  private memoryFallbackReason: string | null = null;
  private readonly dbPath: string;
  private readonly legacyJsonPath: string;
  private initialized = false;
  private initPromise: Promise<void> | null = null;

  constructor(dbPath?: string, legacyJsonPath?: string) {
    const cfg = getServerConfig();
    const resolvedPath = dbPath || cfg.effectiveSqliteDbPath;
    this.dbPath = path.resolve(resolvedPath);
    this.legacyJsonPath =
      legacyJsonPath !== undefined
        ? legacyJsonPath
        : dbPath
          ? path.join(path.dirname(this.dbPath), 'sessions.json')
          : isVercelRuntime()
            ? ''
            : path.resolve(process.cwd(), 'data', 'sessions.json');
  }

  private getDb(): SqliteDatabaseLike {
    if (!this.db) {
      throw new Error('SQLite session store is not initialized.');
    }
    return this.db;
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      try {
        const DatabaseSyncCtor = await loadSqliteDatabaseSync();
        const dir = path.dirname(this.dbPath);
        if (!fs.existsSync(dir)) {
          fs.mkdirSync(dir, { recursive: true });
        }
        const instance = new DatabaseSyncCtor(this.dbPath);
        instance.exec('PRAGMA journal_mode = WAL;');
        instance.exec('PRAGMA synchronous = FULL;');
        instance.exec('PRAGMA busy_timeout = 5000;');
        instance.exec('PRAGMA foreign_keys = ON;');
        this.db = instance;
      } catch (err) {
        if (!isVercelRuntime()) {
          throw err;
        }
        // Extreme Vercel safety net when DATABASE_URL is absent AND node:sqlite or /tmp is unavailable
        this.memoryFallbackReason = redactDatabaseError(err);
        this.memoryFallback = new InMemorySessionStore();
        console.warn(
          `[NexusAI storage] SQLite unavailable on serverless runtime (${this.memoryFallbackReason}); using bounded in-memory session store until DATABASE_URL is configured.`
        );
        this.initialized = true;
        return;
      }

      const db = this.getDb();

      db.exec(`
        CREATE TABLE IF NOT EXISTS research_sessions (
          id TEXT PRIMARY KEY,
          research_run_id TEXT NOT NULL,
          question TEXT NOT NULL,
          depth TEXT NOT NULL,
          mode TEXT NOT NULL,
          status TEXT NOT NULL,
          current_stage TEXT NOT NULL,
          current_agent TEXT,
          current_cycle INTEGER NOT NULL,
          max_cycles INTEGER NOT NULL,
          retry_count INTEGER NOT NULL DEFAULT 0,
          last_checkpoint TEXT,
          search_provider_used TEXT,
          error_message TEXT,
          error_category TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          completed_at TEXT,
          lease_owner TEXT,
          lease_expires_at TEXT,
          heartbeat_at TEXT,
          session_json TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_sessions_created_at ON research_sessions(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_sessions_status ON research_sessions(status);
        CREATE INDEX IF NOT EXISTS idx_sessions_run_id ON research_sessions(research_run_id);

        CREATE TABLE IF NOT EXISTS agent_stage_executions (
          execution_id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          research_run_id TEXT NOT NULL,
          agent_id TEXT NOT NULL,
          cycle INTEGER NOT NULL,
          status TEXT NOT NULL,
          retry_count INTEGER NOT NULL DEFAULT 0,
          started_at TEXT,
          completed_at TEXT,
          duration_ms INTEGER,
          error TEXT,
          error_category TEXT,
          output_json TEXT,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (session_id) REFERENCES research_sessions(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_stage_session ON agent_stage_executions(session_id, cycle, agent_id);
      `);

      await this.migrateLegacyJsonIfNeeded();
      this.initialized = true;
    })().finally(() => {
      this.initPromise = null;
    });

    return this.initPromise;
  }

  private async migrateLegacyJsonIfNeeded(): Promise<void> {
    if (!this.legacyJsonPath || !fs.existsSync(this.legacyJsonPath)) return;
    const db = this.getDb();
    const countRow = db.prepare('SELECT COUNT(*) as cnt FROM research_sessions').get() as {
      cnt: number;
    };
    if (countRow && countRow.cnt > 0) return;

    try {
      const raw = fs.readFileSync(this.legacyJsonPath, 'utf-8');
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;

      db.exec('BEGIN IMMEDIATE');
      try {
        for (const item of parsed) {
          if (item && typeof item.id === 'string') {
            const normalized = normalizeSessionRecord(item as ResearchSession);
            this.upsertSessionSync(normalized);
          }
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    } catch (err) {
      console.warn('Legacy sessions.json migration skipped due to parse/read error:', err);
    }
  }

  private upsertSessionSync(session: ResearchSession): void {
    const db = this.getDb();
    db.prepare(`
      INSERT INTO research_sessions (
        id, research_run_id, question, depth, mode, status, current_stage,
        current_agent, current_cycle, max_cycles, retry_count, last_checkpoint,
        search_provider_used, error_message, error_category, created_at,
        updated_at, completed_at, lease_owner, lease_expires_at, heartbeat_at,
        session_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        research_run_id = excluded.research_run_id,
        question = excluded.question,
        depth = excluded.depth,
        mode = excluded.mode,
        status = excluded.status,
        current_stage = excluded.current_stage,
        current_agent = excluded.current_agent,
        current_cycle = excluded.current_cycle,
        max_cycles = excluded.max_cycles,
        retry_count = excluded.retry_count,
        last_checkpoint = excluded.last_checkpoint,
        search_provider_used = excluded.search_provider_used,
        error_message = excluded.error_message,
        error_category = excluded.error_category,
        updated_at = excluded.updated_at,
        completed_at = excluded.completed_at,
        lease_owner = excluded.lease_owner,
        lease_expires_at = excluded.lease_expires_at,
        heartbeat_at = excluded.heartbeat_at,
        session_json = excluded.session_json
    `).run(
      session.id,
      session.researchRunId,
      session.question,
      session.depth,
      session.mode,
      session.status,
      session.currentStage,
      session.currentAgent,
      session.currentCycle,
      session.maxCycles,
      session.retryCount,
      session.lastCheckpoint,
      session.searchProviderUsed,
      session.errorMessage,
      session.errorCategory ?? null,
      session.createdAt,
      session.updatedAt,
      session.completedAt,
      session.leaseOwner ?? null,
      session.leaseExpiresAt ?? null,
      session.heartbeatAt ?? null,
      JSON.stringify(session)
    );
  }

  async close(): Promise<void> {
    if (this.memoryFallback) {
      await this.memoryFallback.close();
      this.memoryFallback = null;
    }
    if (this.db) {
      this.db.close();
      this.db = null;
    }
    this.initialized = false;
  }

  async createSession(params: {
    question: string;
    depth: ResearchDepth;
    mode: ResearchMode;
    maxCycles: number;
  }): Promise<ResearchSession> {
    await this.init();
    if (this.memoryFallback) return this.memoryFallback.createSession(params);
    const session = buildNewSession(params);
    this.upsertSessionSync(session);
    return session;
  }

  async getById(id: string): Promise<ResearchSession | undefined> {
    await this.init();
    if (this.memoryFallback) return this.memoryFallback.getById(id);
    const row = this.getDb()
      .prepare('SELECT session_json FROM research_sessions WHERE id = ?')
      .get(id) as { session_json: string } | undefined;
    if (!row) return undefined;
    return normalizeSessionRecord(JSON.parse(row.session_json) as ResearchSession);
  }

  async getByRunId(runId: string): Promise<ResearchSession | undefined> {
    await this.init();
    if (this.memoryFallback) return this.memoryFallback.getByRunId(runId);
    const row = this.getDb()
      .prepare('SELECT session_json FROM research_sessions WHERE research_run_id = ?')
      .get(runId) as { session_json: string } | undefined;
    if (!row) return undefined;
    return normalizeSessionRecord(JSON.parse(row.session_json) as ResearchSession);
  }

  async listAll(query?: string): Promise<ResearchSession[]> {
    await this.init();
    if (this.memoryFallback) return this.memoryFallback.listAll(query);
    const rows = this.getDb()
      .prepare('SELECT session_json FROM research_sessions ORDER BY created_at DESC')
      .all() as Array<{ session_json: string }>;
    const all = rows.map((r) => normalizeSessionRecord(JSON.parse(r.session_json) as ResearchSession));
    if (!query || !query.trim()) {
      return all;
    }
    const q = query.trim().toLowerCase();
    return all.filter(
      (s) =>
        s.question.toLowerCase().includes(q) ||
        (s.report?.title || '').toLowerCase().includes(q) ||
        (s.report?.executiveSummary || '').toLowerCase().includes(q) ||
        s.researchRunId.toLowerCase().includes(q)
    );
  }

  async updateSession(
    id: string,
    updater: (session: ResearchSession) => void
  ): Promise<ResearchSession | undefined> {
    await this.init();
    if (this.memoryFallback) return this.memoryFallback.updateSession(id, updater);
    const db = this.getDb();
    db.exec('BEGIN IMMEDIATE');
    try {
      const row = db
        .prepare('SELECT session_json FROM research_sessions WHERE id = ?')
        .get(id) as { session_json: string } | undefined;
      if (!row) {
        db.exec('COMMIT');
        return undefined;
      }
      const existing = normalizeSessionRecord(JSON.parse(row.session_json) as ResearchSession);
      updater(existing);
      existing.updatedAt = new Date().toISOString();
      this.upsertSessionSync(existing);
      db.exec('COMMIT');
      return existing;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  async acquireLease(sessionId: string, workerId: string, leaseTtlMs: number): Promise<boolean> {
    await this.init();
    if (this.memoryFallback) return this.memoryFallback.acquireLease(sessionId, workerId, leaseTtlMs);
    const db = this.getDb();
    const now = new Date();
    const nowIso = now.toISOString();
    const expiresIso = new Date(now.getTime() + leaseTtlMs).toISOString();

    db.exec('BEGIN IMMEDIATE');
    try {
      const row = db
        .prepare('SELECT session_json FROM research_sessions WHERE id = ?')
        .get(sessionId) as { session_json: string } | undefined;
      if (!row) {
        db.exec('COMMIT');
        return false;
      }
      const session = normalizeSessionRecord(JSON.parse(row.session_json) as ResearchSession);
      if (
        session.status === 'COMPLETED' ||
        session.status === 'COMPLETED_WITH_WARNINGS' ||
        session.status === 'CANCELLED'
      ) {
        db.exec('COMMIT');
        return false;
      }

      const leaseCurrentlyActive =
        Boolean(session.leaseOwner) &&
        Boolean(session.leaseExpiresAt) &&
        session.leaseExpiresAt! > nowIso;

      if (leaseCurrentlyActive) {
        db.exec('COMMIT');
        return false;
      }

      session.leaseOwner = workerId;
      session.leaseExpiresAt = expiresIso;
      session.heartbeatAt = nowIso;
      session.updatedAt = nowIso;
      this.upsertSessionSync(session);
      db.exec('COMMIT');
      return true;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  async renewLease(sessionId: string, workerId: string, leaseTtlMs: number): Promise<boolean> {
    await this.init();
    if (this.memoryFallback) return this.memoryFallback.renewLease(sessionId, workerId, leaseTtlMs);
    const db = this.getDb();
    const now = new Date();
    const nowIso = now.toISOString();
    const expiresIso = new Date(now.getTime() + leaseTtlMs).toISOString();

    db.exec('BEGIN IMMEDIATE');
    try {
      const row = db
        .prepare('SELECT session_json FROM research_sessions WHERE id = ?')
        .get(sessionId) as { session_json: string } | undefined;
      if (!row) {
        db.exec('COMMIT');
        return false;
      }
      const session = normalizeSessionRecord(JSON.parse(row.session_json) as ResearchSession);
      if (session.leaseOwner !== workerId || session.status === 'CANCELLED') {
        db.exec('COMMIT');
        return false;
      }
      session.leaseExpiresAt = expiresIso;
      session.heartbeatAt = nowIso;
      this.upsertSessionSync(session);
      db.exec('COMMIT');
      return true;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  async releaseLease(sessionId: string, workerId: string): Promise<void> {
    await this.init();
    if (this.memoryFallback) return this.memoryFallback.releaseLease(sessionId, workerId);
    const db = this.getDb();
    db.exec('BEGIN IMMEDIATE');
    try {
      const row = db
        .prepare('SELECT session_json FROM research_sessions WHERE id = ?')
        .get(sessionId) as { session_json: string } | undefined;
      if (row) {
        const session = normalizeSessionRecord(JSON.parse(row.session_json) as ResearchSession);
        if (session.leaseOwner === workerId) {
          session.leaseOwner = null;
          session.leaseExpiresAt = null;
          session.updatedAt = new Date().toISOString();
          this.upsertSessionSync(session);
        }
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  async saveStageCheckpoint<K extends AgentId>(
    input: StageCheckpointInput<K>
  ): Promise<{ applied: boolean; session: ResearchSession | undefined }> {
    await this.init();
    if (this.memoryFallback) return this.memoryFallback.saveStageCheckpoint(input);
    const db = this.getDb();
    const nowIso = new Date().toISOString();

    db.exec('BEGIN IMMEDIATE');
    try {
      const row = db
        .prepare('SELECT session_json FROM research_sessions WHERE id = ?')
        .get(input.sessionId) as { session_json: string } | undefined;
      if (!row) {
        db.exec('COMMIT');
        return { applied: false, session: undefined };
      }

      const session = normalizeSessionRecord(JSON.parse(row.session_json) as ResearchSession);

      // Idempotency & stale callback protection:
      // 1. Reject stale writes belonging to a superseded researchRunId.
      // 2. Do not overwrite an already completed stage output for the same cycle unless forced reset occurred.
      if (session.researchRunId !== input.researchRunId) {
        db.exec('COMMIT');
        return { applied: false, session };
      }

      if (session.status === 'CANCELLED' && input.status !== 'CANCELLED') {
        db.exec('COMMIT');
        return { applied: false, session };
      }

      const currentAgentState = session.agents[input.agentId];
      const alreadyCompletedForCycle =
        currentAgentState.cycle === input.cycle &&
        TERMINAL_AGENT_SUCCESS_STATES.has(currentAgentState.status) &&
        currentAgentState.executionId === input.executionId &&
        currentAgentState.output !== null;

      if (alreadyCompletedForCycle && input.status !== 'QUEUED') {
        db.exec('COMMIT');
        return { applied: false, session };
      }

      Object.assign(currentAgentState, {
        executionId: input.executionId,
        status: input.status,
        progress: input.progress,
        currentTask: input.currentTask,
        startedAt: input.startedAt,
        completedAt: input.completedAt,
        durationMs: input.durationMs,
        cycle: input.cycle,
        retryCount: input.retryCount,
        lastCheckpoint: input.checkpointLabel ?? currentAgentState.lastCheckpoint,
        error: input.error ?? null,
        errorCategory: input.errorCategory ?? null,
        ...(input.output !== undefined ? { output: input.output } : {}),
      });

      if (input.applySessionArtifact) {
        input.applySessionArtifact(session);
      }

      if (input.nextStage !== undefined) {
        session.currentStage = input.nextStage;
      }
      if (input.nextAgent !== undefined) {
        session.currentAgent = input.nextAgent;
      }
      if (input.checkpointLabel) {
        session.lastCheckpoint = input.checkpointLabel;
      }
      session.updatedAt = nowIso;

      db.prepare(`
        INSERT INTO agent_stage_executions (
          execution_id, session_id, research_run_id, agent_id, cycle, status,
          retry_count, started_at, completed_at, duration_ms, error,
          error_category, output_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(execution_id) DO UPDATE SET
          status = excluded.status,
          retry_count = excluded.retry_count,
          started_at = excluded.started_at,
          completed_at = excluded.completed_at,
          duration_ms = excluded.duration_ms,
          error = excluded.error,
          error_category = excluded.error_category,
          output_json = COALESCE(excluded.output_json, agent_stage_executions.output_json),
          updated_at = excluded.updated_at
      `).run(
        input.executionId,
        input.sessionId,
        input.researchRunId,
        input.agentId,
        input.cycle,
        input.status,
        input.retryCount,
        input.startedAt,
        input.completedAt,
        input.durationMs,
        input.error ?? null,
        input.errorCategory ?? null,
        input.output !== undefined && input.output !== null ? JSON.stringify(input.output) : null,
        nowIso
      );

      this.upsertSessionSync(session);
      db.exec('COMMIT');
      return { applied: true, session };
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  async recoverInterruptedSessions(): Promise<ResearchSession[]> {
    await this.init();
    if (this.memoryFallback) return this.memoryFallback.recoverInterruptedSessions();
    const db = this.getDb();
    const nowIso = new Date().toISOString();
    const recovered: ResearchSession[] = [];

    db.exec('BEGIN IMMEDIATE');
    try {
      const rows = db
        .prepare('SELECT session_json FROM research_sessions ORDER BY created_at DESC')
        .all() as Array<{ session_json: string }>;

      for (const row of rows) {
        const session = normalizeSessionRecord(JSON.parse(row.session_json) as ResearchSession);
        const changed = applyInterruptionRecovery(session, nowIso);
        if (changed) {
          this.upsertSessionSync(session);
          if (session.status === 'PAUSED') {
            recovered.push(session);
          }
        } else if (session.status === 'PAUSED' && deriveCompletedCheckpointsCount(session) < 6) {
          recovered.push(session);
        }
      }
      db.exec('COMMIT');
      return recovered;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  async deleteById(id: string): Promise<boolean> {
    await this.init();
    if (this.memoryFallback) return this.memoryFallback.deleteById(id);
    const result = this.getDb()
      .prepare('DELETE FROM research_sessions WHERE id = ?')
      .run(id);
    return Number(result.changes) > 0;
  }

  async checkHealth(): Promise<{
    ok: boolean;
    backend: 'sqlite' | 'postgres';
    latencyMs: number;
    error?: string;
  }> {
    const start = Date.now();
    try {
      await this.init();
      if (this.memoryFallback) {
        return this.memoryFallback.checkHealth();
      }
      this.getDb().prepare('SELECT 1 AS ok').get();
      return { ok: true, backend: 'sqlite', latencyMs: Date.now() - start };
    } catch (err) {
      return {
        ok: false,
        backend: 'sqlite',
        latencyMs: Date.now() - start,
        error: err instanceof Error ? err.message : 'SQLite check failed',
      };
    }
  }
}

function resolvePoolSslOption(connectionString: string): pg.PoolConfig['ssl'] {
  if (/sslmode=disable/i.test(connectionString)) return undefined;
  if (/localhost|127\.0\.0\.1/i.test(connectionString)) return undefined;
  if (!/sslmode=/i.test(connectionString) && isVercelRuntime()) {
    return { rejectUnauthorized: false };
  }
  return undefined;
}

function isTransientPgFailure(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  const code =
    err && typeof err === 'object' && 'code' in err
      ? String((err as { code?: unknown }).code || '').toUpperCase()
      : '';
  return (
    code === 'ECONNRESET' ||
    code === 'ETIMEDOUT' ||
    code === 'EPIPE' ||
    code === '57P01' ||
    code === '57P02' ||
    code === '57P03' ||
    code === '08003' ||
    code === '08006' ||
    msg.includes('connection terminated') ||
    msg.includes('timeout expired') ||
    msg.includes('socket hang up') ||
    msg.includes('the database system is starting up')
  );
}

async function withPgRetry<T>(operation: () => Promise<T>, maxAttempts = 2): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await operation();
    } catch (err) {
      lastErr = err;
      if (attempt < maxAttempts && isTransientPgFailure(err)) {
        await new Promise((r) => setTimeout(r, 250 * attempt));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

class InMemorySessionStore implements DurableSessionStore {
  readonly backend = 'sqlite' as const;
  private sessions = new Map<string, ResearchSession>();

  async init(): Promise<void> {}
  async close(): Promise<void> {
    this.sessions.clear();
  }
  async createSession(params: {
    question: string;
    depth: ResearchDepth;
    mode: ResearchMode;
    maxCycles: number;
  }): Promise<ResearchSession> {
    const s = buildNewSession(params);
    this.sessions.set(s.id, structuredClone(s));
    return s;
  }
  async getById(id: string): Promise<ResearchSession | undefined> {
    const s = this.sessions.get(id);
    return s ? normalizeSessionRecord(structuredClone(s)) : undefined;
  }
  async getByRunId(runId: string): Promise<ResearchSession | undefined> {
    for (const s of this.sessions.values()) {
      if (s.researchRunId === runId) {
        return normalizeSessionRecord(structuredClone(s));
      }
    }
    return undefined;
  }
  async listAll(query?: string): Promise<ResearchSession[]> {
    const all = Array.from(this.sessions.values())
      .map((s) => normalizeSessionRecord(structuredClone(s)))
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    if (!query || !query.trim()) return all;
    const q = query.trim().toLowerCase();
    return all.filter(
      (s) =>
        s.question.toLowerCase().includes(q) ||
        (s.report?.title || '').toLowerCase().includes(q) ||
        (s.report?.executiveSummary || '').toLowerCase().includes(q) ||
        s.researchRunId.toLowerCase().includes(q)
    );
  }
  async updateSession(
    id: string,
    updater: (session: ResearchSession) => void
  ): Promise<ResearchSession | undefined> {
    const existing = this.sessions.get(id);
    if (!existing) return undefined;
    const next = normalizeSessionRecord(structuredClone(existing));
    updater(next);
    next.updatedAt = new Date().toISOString();
    this.sessions.set(id, next);
    return structuredClone(next);
  }
  async acquireLease(sessionId: string, workerId: string, leaseTtlMs: number): Promise<boolean> {
    const existing = this.sessions.get(sessionId);
    if (!existing) return false;
    if (
      existing.status === 'COMPLETED' ||
      existing.status === 'COMPLETED_WITH_WARNINGS' ||
      existing.status === 'CANCELLED'
    ) {
      return false;
    }
    const now = new Date();
    const nowIso = now.toISOString();
    if (existing.leaseOwner && existing.leaseExpiresAt && existing.leaseExpiresAt > nowIso) {
      return false;
    }
    existing.leaseOwner = workerId;
    existing.leaseExpiresAt = new Date(now.getTime() + leaseTtlMs).toISOString();
    existing.heartbeatAt = nowIso;
    existing.updatedAt = nowIso;
    return true;
  }
  async renewLease(sessionId: string, workerId: string, leaseTtlMs: number): Promise<boolean> {
    const existing = this.sessions.get(sessionId);
    if (!existing || existing.leaseOwner !== workerId || existing.status === 'CANCELLED') return false;
    const now = new Date();
    existing.leaseExpiresAt = new Date(now.getTime() + leaseTtlMs).toISOString();
    existing.heartbeatAt = now.toISOString();
    return true;
  }
  async releaseLease(sessionId: string, workerId: string): Promise<void> {
    const existing = this.sessions.get(sessionId);
    if (existing && existing.leaseOwner === workerId) {
      existing.leaseOwner = null;
      existing.leaseExpiresAt = null;
      existing.updatedAt = new Date().toISOString();
    }
  }
  async saveStageCheckpoint<K extends AgentId>(
    input: StageCheckpointInput<K>
  ): Promise<{ applied: boolean; session: ResearchSession | undefined }> {
    const raw = this.sessions.get(input.sessionId);
    if (!raw) return { applied: false, session: undefined };
    const session = normalizeSessionRecord(structuredClone(raw));
    if (session.researchRunId !== input.researchRunId) return { applied: false, session };
    if (session.status === 'CANCELLED' && input.status !== 'CANCELLED') {
      return { applied: false, session };
    }
    const currentAgentState = session.agents[input.agentId];
    const alreadyCompleted =
      currentAgentState.cycle === input.cycle &&
      TERMINAL_AGENT_SUCCESS_STATES.has(currentAgentState.status) &&
      currentAgentState.executionId === input.executionId &&
      currentAgentState.output !== null;
    if (alreadyCompleted && input.status !== 'QUEUED') {
      return { applied: false, session };
    }
    Object.assign(currentAgentState, {
      executionId: input.executionId,
      status: input.status,
      progress: input.progress,
      currentTask: input.currentTask,
      startedAt: input.startedAt,
      completedAt: input.completedAt,
      durationMs: input.durationMs,
      cycle: input.cycle,
      retryCount: input.retryCount,
      lastCheckpoint: input.checkpointLabel ?? currentAgentState.lastCheckpoint,
      error: input.error ?? null,
      errorCategory: input.errorCategory ?? null,
      ...(input.output !== undefined ? { output: input.output } : {}),
    });
    if (input.applySessionArtifact) input.applySessionArtifact(session);
    if (input.nextStage !== undefined) session.currentStage = input.nextStage;
    if (input.nextAgent !== undefined) session.currentAgent = input.nextAgent;
    if (input.checkpointLabel) session.lastCheckpoint = input.checkpointLabel;
    session.updatedAt = new Date().toISOString();
    this.sessions.set(session.id, session);
    return { applied: true, session: structuredClone(session) };
  }
  async recoverInterruptedSessions(): Promise<ResearchSession[]> {
    const nowIso = new Date().toISOString();
    const recovered: ResearchSession[] = [];
    for (const s of this.sessions.values()) {
      if (applyInterruptionRecovery(s, nowIso) && s.status === 'PAUSED') {
        recovered.push(structuredClone(s));
      }
    }
    return recovered;
  }
  async deleteById(id: string): Promise<boolean> {
    return this.sessions.delete(id);
  }
  async checkHealth(): Promise<{ ok: boolean; backend: 'sqlite' | 'postgres'; latencyMs: number; error?: string }> {
    return {
      ok: true,
      backend: 'sqlite',
      latencyMs: 0,
      error: 'Using volatile in-memory storage fallback; configure DATABASE_URL for persistent storage.',
    };
  }
}

class PostgresSessionStore implements DurableSessionStore {
  readonly backend = 'postgres' as const;
  private pool: pg.Pool;
  private readonly databaseUrlUnpooled?: string;
  private initialized = false;
  private initPromise: Promise<void> | null = null;

  constructor(databaseUrl: string, databaseUrlUnpooled?: string) {
    this.databaseUrlUnpooled = databaseUrlUnpooled;
    const ssl = resolvePoolSslOption(databaseUrl);
    this.pool = new Pool({
      connectionString: databaseUrl,
      max: isVercelRuntime() ? 5 : 10,
      idleTimeoutMillis: isVercelRuntime() ? 10000 : 30000,
      connectionTimeoutMillis: 15000,
      keepAlive: true,
      ...(ssl ? { ssl } : {}),
    });
    // Neon computes suspend after 5 minutes of inactivity; absorb idle socket drops cleanly.
    this.pool.on('error', (err) => {
      console.warn('PostgreSQL pool idle client warning:', redactDatabaseError(err));
    });
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = withPgRetry(async () => {
      const ddlSql = `
        CREATE TABLE IF NOT EXISTS research_sessions (
          id TEXT PRIMARY KEY,
          research_run_id TEXT NOT NULL,
          question TEXT NOT NULL,
          depth TEXT NOT NULL,
          mode TEXT NOT NULL,
          status TEXT NOT NULL,
          current_stage TEXT NOT NULL,
          current_agent TEXT,
          current_cycle INTEGER NOT NULL,
          max_cycles INTEGER NOT NULL,
          retry_count INTEGER NOT NULL DEFAULT 0,
          last_checkpoint TEXT,
          search_provider_used TEXT,
          error_message TEXT,
          error_category TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          completed_at TEXT,
          lease_owner TEXT,
          lease_expires_at TEXT,
          heartbeat_at TEXT,
          session_json TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_pg_sessions_created_at ON research_sessions(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_pg_sessions_status ON research_sessions(status);
        CREATE INDEX IF NOT EXISTS idx_pg_sessions_run_id ON research_sessions(research_run_id);

        CREATE TABLE IF NOT EXISTS agent_stage_executions (
          execution_id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL REFERENCES research_sessions(id) ON DELETE CASCADE,
          research_run_id TEXT NOT NULL,
          agent_id TEXT NOT NULL,
          cycle INTEGER NOT NULL,
          status TEXT NOT NULL,
          retry_count INTEGER NOT NULL DEFAULT 0,
          started_at TEXT,
          completed_at TEXT,
          duration_ms INTEGER,
          error TEXT,
          error_category TEXT,
          output_json TEXT,
          updated_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_pg_stage_session ON agent_stage_executions(session_id, cycle, agent_id);
      `;

      // Neon best practice: use direct unpooled connection for schema migrations when available.
      if (this.databaseUrlUnpooled) {
        const unpooledSsl = resolvePoolSslOption(this.databaseUrlUnpooled);
        const migrationClient = new pg.Client({
          connectionString: this.databaseUrlUnpooled,
          connectionTimeoutMillis: 15000,
          ...(unpooledSsl ? { ssl: unpooledSsl } : {}),
        });
        await migrationClient.connect();
        try {
          await migrationClient.query(ddlSql);
        } finally {
          await migrationClient.end();
        }
      } else {
        await this.pool.query(ddlSql);
      }

      await this.migrateFromLocalSqliteIfNeeded();
      this.initialized = true;
    }).finally(() => {
      this.initPromise = null;
    });

    return this.initPromise;
  }

  private async migrateFromLocalSqliteIfNeeded(): Promise<void> {
    if (isVercelRuntime()) return;
    const cfg = getServerConfig();
    const sqlitePath = cfg.effectiveSqliteDbPath;
    if (!sqlitePath || !fs.existsSync(sqlitePath)) return;

    const countRes = await this.pool.query<{ cnt: string }>(
      'SELECT COUNT(*)::text AS cnt FROM research_sessions'
    );
    const existingCount = Number.parseInt(countRes.rows[0]?.cnt || '0', 10);
    if (existingCount > 0) return;

    let sqliteDb: SqliteDatabaseLike | null = null;
    try {
      const DatabaseSyncCtor = await loadSqliteDatabaseSync();
      sqliteDb = new DatabaseSyncCtor(sqlitePath, { readOnly: true });
      const rows = sqliteDb
        .prepare('SELECT session_json FROM research_sessions ORDER BY created_at ASC')
        .all() as Array<{ session_json: string }>;
      if (!rows.length) return;

      const client = await this.pool.connect();
      try {
        await client.query('BEGIN');
        for (const row of rows) {
          const parsed = normalizeSessionRecord(JSON.parse(row.session_json) as ResearchSession);
          await this.upsertSessionWithClient(client, parsed);
        }
        await client.query('COMMIT');
        console.log(`Migrated ${rows.length} existing research sessions from SQLite into PostgreSQL.`);
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    } catch (err) {
      console.warn('SQLite-to-PostgreSQL history migration skipped:', err);
    } finally {
      sqliteDb?.close();
    }
  }

  private async upsertSessionWithClient(
    client: pg.PoolClient,
    session: ResearchSession
  ): Promise<void> {
    await client.query(
      `
      INSERT INTO research_sessions (
        id, research_run_id, question, depth, mode, status, current_stage,
        current_agent, current_cycle, max_cycles, retry_count, last_checkpoint,
        search_provider_used, error_message, error_category, created_at,
        updated_at, completed_at, lease_owner, lease_expires_at, heartbeat_at,
        session_json
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)
      ON CONFLICT(id) DO UPDATE SET
        research_run_id = EXCLUDED.research_run_id,
        question = EXCLUDED.question,
        depth = EXCLUDED.depth,
        mode = EXCLUDED.mode,
        status = EXCLUDED.status,
        current_stage = EXCLUDED.current_stage,
        current_agent = EXCLUDED.current_agent,
        current_cycle = EXCLUDED.current_cycle,
        max_cycles = EXCLUDED.max_cycles,
        retry_count = EXCLUDED.retry_count,
        last_checkpoint = EXCLUDED.last_checkpoint,
        search_provider_used = EXCLUDED.search_provider_used,
        error_message = EXCLUDED.error_message,
        error_category = EXCLUDED.error_category,
        updated_at = EXCLUDED.updated_at,
        completed_at = EXCLUDED.completed_at,
        lease_owner = EXCLUDED.lease_owner,
        lease_expires_at = EXCLUDED.lease_expires_at,
        heartbeat_at = EXCLUDED.heartbeat_at,
        session_json = EXCLUDED.session_json
      `,
      [
        session.id,
        session.researchRunId,
        session.question,
        session.depth,
        session.mode,
        session.status,
        session.currentStage,
        session.currentAgent,
        session.currentCycle,
        session.maxCycles,
        session.retryCount,
        session.lastCheckpoint,
        session.searchProviderUsed,
        session.errorMessage,
        session.errorCategory ?? null,
        session.createdAt,
        session.updatedAt,
        session.completedAt,
        session.leaseOwner ?? null,
        session.leaseExpiresAt ?? null,
        session.heartbeatAt ?? null,
        JSON.stringify(session),
      ]
    );
  }

  async close(): Promise<void> {
    await this.pool.end();
    this.initialized = false;
  }

  async createSession(params: {
    question: string;
    depth: ResearchDepth;
    mode: ResearchMode;
    maxCycles: number;
  }): Promise<ResearchSession> {
    await this.init();
    const session = buildNewSession(params);
    return withPgRetry(async () => {
      const client = await this.pool.connect();
      try {
        await this.upsertSessionWithClient(client, session);
        return session;
      } finally {
        client.release();
      }
    });
  }

  async getById(id: string): Promise<ResearchSession | undefined> {
    await this.init();
    const res = await withPgRetry(() =>
      this.pool.query<{ session_json: string }>(
        'SELECT session_json FROM research_sessions WHERE id = $1',
        [id]
      )
    );
    if (!res.rows[0]) return undefined;
    return normalizeSessionRecord(JSON.parse(res.rows[0].session_json) as ResearchSession);
  }

  async getByRunId(runId: string): Promise<ResearchSession | undefined> {
    await this.init();
    const res = await withPgRetry(() =>
      this.pool.query<{ session_json: string }>(
        'SELECT session_json FROM research_sessions WHERE research_run_id = $1',
        [runId]
      )
    );
    if (!res.rows[0]) return undefined;
    return normalizeSessionRecord(JSON.parse(res.rows[0].session_json) as ResearchSession);
  }

  async listAll(query?: string): Promise<ResearchSession[]> {
    await this.init();
    const res = await withPgRetry(() =>
      this.pool.query<{ session_json: string }>(
        'SELECT session_json FROM research_sessions ORDER BY created_at DESC'
      )
    );
    const all = res.rows.map((r) =>
      normalizeSessionRecord(JSON.parse(r.session_json) as ResearchSession)
    );
    if (!query || !query.trim()) {
      return all;
    }
    const q = query.trim().toLowerCase();
    return all.filter(
      (s) =>
        s.question.toLowerCase().includes(q) ||
        (s.report?.title || '').toLowerCase().includes(q) ||
        (s.report?.executiveSummary || '').toLowerCase().includes(q) ||
        s.researchRunId.toLowerCase().includes(q)
    );
  }

  async updateSession(
    id: string,
    updater: (session: ResearchSession) => void
  ): Promise<ResearchSession | undefined> {
    await this.init();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const res = await client.query<{ session_json: string }>(
        'SELECT session_json FROM research_sessions WHERE id = $1 FOR UPDATE',
        [id]
      );
      if (!res.rows[0]) {
        await client.query('COMMIT');
        return undefined;
      }
      const existing = normalizeSessionRecord(
        JSON.parse(res.rows[0].session_json) as ResearchSession
      );
      updater(existing);
      existing.updatedAt = new Date().toISOString();
      await this.upsertSessionWithClient(client, existing);
      await client.query('COMMIT');
      return existing;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async acquireLease(sessionId: string, workerId: string, leaseTtlMs: number): Promise<boolean> {
    await this.init();
    const client = await this.pool.connect();
    const now = new Date();
    const nowIso = now.toISOString();
    const expiresIso = new Date(now.getTime() + leaseTtlMs).toISOString();

    try {
      await client.query('BEGIN');
      const res = await client.query<{ session_json: string }>(
        'SELECT session_json FROM research_sessions WHERE id = $1 FOR UPDATE',
        [sessionId]
      );
      if (!res.rows[0]) {
        await client.query('COMMIT');
        return false;
      }
      const session = normalizeSessionRecord(
        JSON.parse(res.rows[0].session_json) as ResearchSession
      );
      if (
        session.status === 'COMPLETED' ||
        session.status === 'COMPLETED_WITH_WARNINGS' ||
        session.status === 'CANCELLED'
      ) {
        await client.query('COMMIT');
        return false;
      }
      const leaseCurrentlyActive =
        Boolean(session.leaseOwner) &&
        Boolean(session.leaseExpiresAt) &&
        session.leaseExpiresAt! > nowIso;
      if (leaseCurrentlyActive) {
        await client.query('COMMIT');
        return false;
      }
      session.leaseOwner = workerId;
      session.leaseExpiresAt = expiresIso;
      session.heartbeatAt = nowIso;
      session.updatedAt = nowIso;
      await this.upsertSessionWithClient(client, session);
      await client.query('COMMIT');
      return true;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async renewLease(sessionId: string, workerId: string, leaseTtlMs: number): Promise<boolean> {
    await this.init();
    const client = await this.pool.connect();
    const now = new Date();
    const nowIso = now.toISOString();
    const expiresIso = new Date(now.getTime() + leaseTtlMs).toISOString();
    try {
      await client.query('BEGIN');
      const res = await client.query<{ session_json: string }>(
        'SELECT session_json FROM research_sessions WHERE id = $1 FOR UPDATE',
        [sessionId]
      );
      if (!res.rows[0]) {
        await client.query('COMMIT');
        return false;
      }
      const session = normalizeSessionRecord(
        JSON.parse(res.rows[0].session_json) as ResearchSession
      );
      if (session.leaseOwner !== workerId || session.status === 'CANCELLED') {
        await client.query('COMMIT');
        return false;
      }
      session.leaseExpiresAt = expiresIso;
      session.heartbeatAt = nowIso;
      await this.upsertSessionWithClient(client, session);
      await client.query('COMMIT');
      return true;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async releaseLease(sessionId: string, workerId: string): Promise<void> {
    await this.init();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const res = await client.query<{ session_json: string }>(
        'SELECT session_json FROM research_sessions WHERE id = $1 FOR UPDATE',
        [sessionId]
      );
      if (res.rows[0]) {
        const session = normalizeSessionRecord(
          JSON.parse(res.rows[0].session_json) as ResearchSession
        );
        if (session.leaseOwner === workerId) {
          session.leaseOwner = null;
          session.leaseExpiresAt = null;
          session.updatedAt = new Date().toISOString();
          await this.upsertSessionWithClient(client, session);
        }
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async saveStageCheckpoint<K extends AgentId>(
    input: StageCheckpointInput<K>
  ): Promise<{ applied: boolean; session: ResearchSession | undefined }> {
    await this.init();
    const client = await this.pool.connect();
    const nowIso = new Date().toISOString();
    try {
      await client.query('BEGIN');
      const res = await client.query<{ session_json: string }>(
        'SELECT session_json FROM research_sessions WHERE id = $1 FOR UPDATE',
        [input.sessionId]
      );
      if (!res.rows[0]) {
        await client.query('COMMIT');
        return { applied: false, session: undefined };
      }

      const session = normalizeSessionRecord(
        JSON.parse(res.rows[0].session_json) as ResearchSession
      );

      if (session.researchRunId !== input.researchRunId) {
        await client.query('COMMIT');
        return { applied: false, session };
      }
      if (session.status === 'CANCELLED' && input.status !== 'CANCELLED') {
        await client.query('COMMIT');
        return { applied: false, session };
      }

      const currentAgentState = session.agents[input.agentId];
      const alreadyCompletedForCycle =
        currentAgentState.cycle === input.cycle &&
        TERMINAL_AGENT_SUCCESS_STATES.has(currentAgentState.status) &&
        currentAgentState.executionId === input.executionId &&
        currentAgentState.output !== null;

      if (alreadyCompletedForCycle && input.status !== 'QUEUED') {
        await client.query('COMMIT');
        return { applied: false, session };
      }

      Object.assign(currentAgentState, {
        executionId: input.executionId,
        status: input.status,
        progress: input.progress,
        currentTask: input.currentTask,
        startedAt: input.startedAt,
        completedAt: input.completedAt,
        durationMs: input.durationMs,
        cycle: input.cycle,
        retryCount: input.retryCount,
        lastCheckpoint: input.checkpointLabel ?? currentAgentState.lastCheckpoint,
        error: input.error ?? null,
        errorCategory: input.errorCategory ?? null,
        ...(input.output !== undefined ? { output: input.output } : {}),
      });

      if (input.applySessionArtifact) {
        input.applySessionArtifact(session);
      }
      if (input.nextStage !== undefined) {
        session.currentStage = input.nextStage;
      }
      if (input.nextAgent !== undefined) {
        session.currentAgent = input.nextAgent;
      }
      if (input.checkpointLabel) {
        session.lastCheckpoint = input.checkpointLabel;
      }
      session.updatedAt = nowIso;

      await client.query(
        `
        INSERT INTO agent_stage_executions (
          execution_id, session_id, research_run_id, agent_id, cycle, status,
          retry_count, started_at, completed_at, duration_ms, error,
          error_category, output_json, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
        ON CONFLICT(execution_id) DO UPDATE SET
          status = EXCLUDED.status,
          retry_count = EXCLUDED.retry_count,
          started_at = EXCLUDED.started_at,
          completed_at = EXCLUDED.completed_at,
          duration_ms = EXCLUDED.duration_ms,
          error = EXCLUDED.error,
          error_category = EXCLUDED.error_category,
          output_json = COALESCE(EXCLUDED.output_json, agent_stage_executions.output_json),
          updated_at = EXCLUDED.updated_at
        `,
        [
          input.executionId,
          input.sessionId,
          input.researchRunId,
          input.agentId,
          input.cycle,
          input.status,
          input.retryCount,
          input.startedAt,
          input.completedAt,
          input.durationMs,
          input.error ?? null,
          input.errorCategory ?? null,
          input.output !== undefined && input.output !== null ? JSON.stringify(input.output) : null,
          nowIso,
        ]
      );

      await this.upsertSessionWithClient(client, session);
      await client.query('COMMIT');
      return { applied: true, session };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async recoverInterruptedSessions(): Promise<ResearchSession[]> {
    await this.init();
    const client = await this.pool.connect();
    const nowIso = new Date().toISOString();
    const recovered: ResearchSession[] = [];
    try {
      await client.query('BEGIN');
      const res = await client.query<{ session_json: string }>(
        'SELECT session_json FROM research_sessions ORDER BY created_at DESC FOR UPDATE'
      );
      for (const row of res.rows) {
        const session = normalizeSessionRecord(
          JSON.parse(row.session_json) as ResearchSession
        );
        const changed = applyInterruptionRecovery(session, nowIso);
        if (changed) {
          await this.upsertSessionWithClient(client, session);
          if (session.status === 'PAUSED') {
            recovered.push(session);
          }
        } else if (session.status === 'PAUSED' && deriveCompletedCheckpointsCount(session) < 6) {
          recovered.push(session);
        }
      }
      await client.query('COMMIT');
      return recovered;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async deleteById(id: string): Promise<boolean> {
    await this.init();
    const res = await withPgRetry(() =>
      this.pool.query('DELETE FROM research_sessions WHERE id = $1', [id])
    );
    return (res.rowCount ?? 0) > 0;
  }

  async checkHealth(): Promise<{
    ok: boolean;
    backend: 'sqlite' | 'postgres';
    latencyMs: number;
    error?: string;
  }> {
    const start = Date.now();
    try {
      await this.init();
      await withPgRetry(() => this.pool.query('SELECT 1 AS ok'));
      return { ok: true, backend: 'postgres', latencyMs: Date.now() - start };
    } catch (err) {
      return {
        ok: false,
        backend: 'postgres',
        latencyMs: Date.now() - start,
        error: redactDatabaseError(err) || 'PostgreSQL check failed',
      };
    }
  }
}

export class ResilientSessionStore implements DurableSessionStore {
  private readonly primary: PostgresSessionStore;
  private readonly fallback: SqliteSessionStore;
  private degradedToFallback = false;
  private fallbackReason: string | null = null;
  private loggedFallback = false;
  private initPromise: Promise<void> | null = null;

  constructor(
    databaseUrl: string,
    databaseUrlUnpooled?: string,
    sqliteDbPath?: string,
    legacyJsonPath?: string
  ) {
    this.primary = new PostgresSessionStore(databaseUrl, databaseUrlUnpooled);
    this.fallback = new SqliteSessionStore(sqliteDbPath, legacyJsonPath);
  }

  get backend(): 'sqlite' | 'postgres' {
    return this.degradedToFallback ? 'sqlite' : 'postgres';
  }

  isUsingFallback(): boolean {
    return this.degradedToFallback;
  }

  private async activateFallback(err: unknown): Promise<void> {
    this.degradedToFallback = true;
    this.fallbackReason = 'PostgreSQL unavailable; operating on local SQLite fallback.';
    if (!this.loggedFallback) {
      this.loggedFallback = true;
      console.warn(
        `[NexusAI storage] PostgreSQL unavailable (${redactDatabaseError(err)}). Failing over cleanly to local SQLite.`
      );
    }
    await this.fallback.init();
  }

  private async runWithFailover<T>(op: (store: DurableSessionStore) => Promise<T>): Promise<T> {
    if (this.degradedToFallback) {
      return op(this.fallback);
    }
    try {
      return await op(this.primary);
    } catch (err) {
      if (isDatabaseConnectionError(err)) {
        await this.activateFallback(err);
        return op(this.fallback);
      }
      throw err;
    }
  }

  async init(): Promise<void> {
    if (this.degradedToFallback) {
      await this.fallback.init();
      return;
    }
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      try {
        await this.primary.init();
      } catch (err) {
        if (isDatabaseConnectionError(err)) {
          await this.activateFallback(err);
          return;
        }
        throw err;
      }
    })().finally(() => {
      this.initPromise = null;
    });

    return this.initPromise;
  }

  async close(): Promise<void> {
    await Promise.allSettled([this.primary.close(), this.fallback.close()]);
  }

  createSession(params: {
    question: string;
    depth: ResearchDepth;
    mode: ResearchMode;
    maxCycles: number;
  }): Promise<ResearchSession> {
    return this.runWithFailover((s) => s.createSession(params));
  }

  getById(id: string): Promise<ResearchSession | undefined> {
    return this.runWithFailover((s) => s.getById(id));
  }

  getByRunId(runId: string): Promise<ResearchSession | undefined> {
    return this.runWithFailover((s) => s.getByRunId(runId));
  }

  listAll(query?: string): Promise<ResearchSession[]> {
    return this.runWithFailover((s) => s.listAll(query));
  }

  updateSession(
    id: string,
    updater: (session: ResearchSession) => void
  ): Promise<ResearchSession | undefined> {
    return this.runWithFailover((s) => s.updateSession(id, updater));
  }

  acquireLease(sessionId: string, workerId: string, leaseTtlMs: number): Promise<boolean> {
    return this.runWithFailover((s) => s.acquireLease(sessionId, workerId, leaseTtlMs));
  }

  renewLease(sessionId: string, workerId: string, leaseTtlMs: number): Promise<boolean> {
    return this.runWithFailover((s) => s.renewLease(sessionId, workerId, leaseTtlMs));
  }

  releaseLease(sessionId: string, workerId: string): Promise<void> {
    return this.runWithFailover((s) => s.releaseLease(sessionId, workerId));
  }

  saveStageCheckpoint<K extends AgentId>(
    input: StageCheckpointInput<K>
  ): Promise<{ applied: boolean; session: ResearchSession | undefined }> {
    return this.runWithFailover((s) => s.saveStageCheckpoint(input));
  }

  recoverInterruptedSessions(): Promise<ResearchSession[]> {
    return this.runWithFailover((s) => s.recoverInterruptedSessions());
  }

  deleteById(id: string): Promise<boolean> {
    return this.runWithFailover((s) => s.deleteById(id));
  }

  async checkHealth(): Promise<{
    ok: boolean;
    backend: 'sqlite' | 'postgres';
    latencyMs: number;
    error?: string;
  }> {
    if (!this.degradedToFallback) {
      const pgHealth = await this.primary.checkHealth();
      if (pgHealth.ok) {
        return pgHealth;
      }
      await this.activateFallback(pgHealth.error || 'PostgreSQL health check failed');
    }
    const sqliteHealth = await this.fallback.checkHealth();
    return {
      ...sqliteHealth,
      ...(this.fallbackReason ? { error: this.fallbackReason } : {}),
    };
  }
}

export function createSessionStore(options?: {
  dbPath?: string;
  databaseUrl?: string;
  databaseUrlUnpooled?: string;
  legacyJsonPath?: string;
  disableSqliteFallback?: boolean;
}): DurableSessionStore {
  const cfg = getServerConfig();
  const dbUrl = options?.databaseUrl ?? cfg.databaseUrl;
  const dbUrlUnpooled = options?.databaseUrlUnpooled ?? cfg.databaseUrlUnpooled;
  if (dbUrl && !options?.dbPath) {
    if (options?.disableSqliteFallback || isVercelRuntime()) {
      return new PostgresSessionStore(dbUrl, dbUrlUnpooled || undefined);
    }
    return new ResilientSessionStore(
      dbUrl,
      dbUrlUnpooled || undefined,
      cfg.effectiveSqliteDbPath,
      options?.legacyJsonPath
    );
  }
  return new SqliteSessionStore(options?.dbPath, options?.legacyJsonPath);
}

export const sessionStore = createSessionStore();
