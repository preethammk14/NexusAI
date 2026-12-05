import crypto from 'crypto';
import { EventEmitter } from 'events';
import { scheduleBackgroundTask } from '../services/backgroundTask.ts';
import { sessionStore, type DurableSessionStore } from '../services/sessionStore.ts';
import { runPlannerAgent } from '../agents/plannerAgent.ts';
import { runResearchAgent } from '../agents/researchAgent.ts';
import { runAnalysisAgent } from '../agents/analysisAgent.ts';
import { runVerificationAgent } from '../agents/verificationAgent.ts';
import { runCriticAgent } from '../agents/criticAgent.ts';
import { runReportAgent } from '../agents/reportAgent.ts';
import { classifyErrorCategory, isCancellationError, redactSensitiveText } from '../services/geminiClient.ts';
import {
  isAgentCompletedForCycle,
  nextStageAfter,
  ORDERED_AGENT_IDS,
} from './stateMachine.ts';
import { deduplicateSearchQueries } from './researchContext.ts';
import { getServerConfig, isVercelRuntime } from '../config/env.ts';
import type { WebSearchProvider } from '../research/webSearch.ts';
import type {
  AgentId,
  AgentStatus,
  PipelineStage,
  ResearchSession,
  ResearchStreamEvent,
} from '../../src/types/research.ts';

function getContinuationSecret(): string {
  const cfg = getServerConfig();
  return (
    cfg.geminiApiKey ||
    cfg.databaseUrl ||
    process.env.VERCEL_DEPLOYMENT_ID ||
    process.env.VERCEL_GIT_COMMIT_SHA ||
    'nexusai-continuation-key'
  );
}

export function signContinuationRequest(sessionId: string): string {
  return crypto
    .createHmac('sha256', getContinuationSecret())
    .update(`continue:${sessionId}`)
    .digest('hex');
}

export function verifyContinuationSignature(sessionId: string, provided: string | undefined): boolean {
  if (!provided || typeof provided !== 'string') return false;
  const expected = signContinuationRequest(sessionId);
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(provided.trim(), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function deriveServerlessContinuationBaseUrl(): string | null {
  const appUrl = process.env.APP_URL?.trim();
  const candidates = [
    process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL.trim()}` : '',
    process.env.VERCEL_BRANCH_URL ? `https://${process.env.VERCEL_BRANCH_URL.trim()}` : '',
    appUrl && appUrl !== 'MY_APP_URL' ? appUrl : '',
  ];
  for (const raw of candidates) {
    if (!raw) continue;
    try {
      const parsed = new URL(raw);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.origin;
      }
    } catch {
      // Ignore malformed candidate
    }
  }
  return null;
}

export interface OrchestratorAgents {
  runPlannerAgent: typeof runPlannerAgent;
  runResearchAgent: typeof runResearchAgent;
  runAnalysisAgent: typeof runAnalysisAgent;
  runVerificationAgent: typeof runVerificationAgent;
  runCriticAgent: typeof runCriticAgent;
  runReportAgent: typeof runReportAgent;
}

const DEFAULT_AGENTS: OrchestratorAgents = {
  runPlannerAgent,
  runResearchAgent,
  runAnalysisAgent,
  runVerificationAgent,
  runCriticAgent,
  runReportAgent,
};

export interface OrchestratorOptions {
  store?: DurableSessionStore;
  agents?: Partial<OrchestratorAgents>;
  leaseTtlMs?: number;
  heartbeatIntervalMs?: number;
  invocationBudgetMs?: number;
  onContinuationNeeded?: (sessionId: string) => Promise<void> | void;
}

function deriveFinalSessionStatus(session: ResearchSession): 'COMPLETED' | 'COMPLETED_WITH_WARNINGS' {
  const hasResearchWarning =
    session.agents.research.status === 'NEEDS_REVIEW' ||
    Boolean(session.evidence?.partialExtractionUsed);

  const hasUnresolvedContradiction = Boolean(
    session.verification?.contradictoryFindings?.some(
      (c) => (c.resolutionStatus ?? 'unresolved') === 'unresolved'
    )
  );

  const hasVerificationWarning =
    session.agents.verification.status === 'NEEDS_REVIEW' ||
    hasUnresolvedContradiction ||
    Boolean(
      session.verification?.flaggedUnreliableClaims &&
        session.verification.flaggedUnreliableClaims.length > 0
    ) ||
    Boolean(
      session.verification?.claimChecks.some(
        (c) =>
          c.verdict === 'Needs Review' ||
          c.verdict === 'Contradicted' ||
          c.verdict === 'Unverifiable' ||
          c.verdict === 'Unverified'
      )
    );

  const hasCriticWarning =
    session.agents.critic.status === 'NEEDS_REVIEW' ||
    session.critic?.completenessAssessment === 'Needs Refinement';

  return hasResearchWarning || hasVerificationWarning || hasCriticWarning
    ? 'COMPLETED_WITH_WARNINGS'
    : 'COMPLETED';
}

export class ResearchOrchestrator extends EventEmitter {
  private readonly store: DurableSessionStore;
  private readonly agents: OrchestratorAgents;
  private readonly workerId: string;
  private readonly leaseTtlMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly invocationBudgetMs: number;
  private readonly onContinuationNeeded?: (sessionId: string) => Promise<void> | void;
  private readonly activeRuns = new Map<string, Promise<void>>();
  private readonly startingRuns = new Map<string, Promise<ResearchSession | undefined>>();
  private readonly cancelledSessions = new Set<string>();
  private readonly runAbortControllers = new Map<string, AbortController>();

  constructor(options: OrchestratorOptions = {}) {
    super();
    const vercel = isVercelRuntime();
    this.store = options.store ?? sessionStore;
    this.agents = { ...DEFAULT_AGENTS, ...(options.agents || {}) };
    this.workerId = crypto.randomUUID();
    this.leaseTtlMs = options.leaseTtlMs ?? (vercel ? 25000 : 45000);
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? (vercel ? 4000 : 5000);
    this.invocationBudgetMs = options.invocationBudgetMs ?? (vercel ? 42000 : Number.POSITIVE_INFINITY);
    this.onContinuationNeeded = options.onContinuationNeeded;
  }

  hasActiveRun(sessionId: string): boolean {
    return this.activeRuns.has(sessionId) || this.startingRuns.has(sessionId);
  }

  private async triggerContinuation(sessionId: string): Promise<void> {
    if (this.onContinuationNeeded) {
      await this.onContinuationNeeded(sessionId);
      return;
    }
    const baseUrl = deriveServerlessContinuationBaseUrl();
    if (!baseUrl) return;
    const sig = signContinuationRequest(sessionId);
    const dispatch = fetch(`${baseUrl}/api/sessions/${encodeURIComponent(sessionId)}/continue`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-nexus-continue-sig': sig,
      },
      body: JSON.stringify({ checkpointHandoff: true }),
    })
      .then(() => undefined)
      .catch((err) => {
        console.warn(`Continuation webhook failed for ${sessionId} (client poll will auto-resume):`, err);
      });
    scheduleBackgroundTask(dispatch);
  }

  subscribe(sessionId: string, listener: (event: ResearchStreamEvent) => void): () => void {
    const channel = `session:${sessionId}`;
    this.on(channel, listener);
    return () => {
      this.off(channel, listener);
    };
  }

  private emitEvent(sessionId: string, event: ResearchStreamEvent) {
    this.emit(`session:${sessionId}`, event);
  }

  async initializeAndRecover(): Promise<ResearchSession[]> {
    await this.store.init();
    const recovered = await this.store.recoverInterruptedSessions();
    for (const session of recovered) {
      // Resume incomplete sessions asynchronously without blocking HTTP startup
      scheduleBackgroundTask(this.resumeSession(session.id).catch(() => undefined));
    }
    return recovered;
  }

  private async isCancelled(sessionId: string): Promise<boolean> {
    if (this.cancelledSessions.has(sessionId)) return true;
    const snap = await this.store.getById(sessionId);
    return snap?.status === 'CANCELLED';
  }

  private resetAgentForCycle<K extends AgentId>(
    session: ResearchSession,
    agentId: K,
    currentTask: string,
    clearOutput = false
  ) {
    Object.assign(session.agents[agentId], {
      executionId: null,
      status: 'QUEUED' as AgentStatus,
      progress: 0,
      currentTask,
      startedAt: null,
      completedAt: null,
      durationMs: null,
      retryCount: 0,
      error: null,
      errorCategory: null,
      ...(clearOutput ? { output: null } : {}),
    });
  }

  private async runAgentStep<K extends AgentId>(params: {
    sessionId: string;
    researchRunId: string;
    agentId: K;
    cycle: number;
    initialTask: string;
    signal: AbortSignal;
    execute: (ctx: {
      reportProgress: (progress: number, task: string) => Promise<void>;
      onRetry: (attempt: number, error: unknown, delayMs: number) => void;
      signal: AbortSignal;
    }) => Promise<{
      result: NonNullable<ResearchSession['agents'][K]['output']>;
      finalStatus?: AgentStatus;
      finalTask?: string;
      applySessionArtifact?: (session: ResearchSession) => void;
    }>;
  }): Promise<NonNullable<ResearchSession['agents'][K]['output']>> {
    if (params.signal.aborted || (await this.isCancelled(params.sessionId))) {
      throw new Error('Research execution was cancelled by user.');
    }

    const existingSession = await this.store.getById(params.sessionId);
    const priorRetries = existingSession?.agents[params.agentId]?.retryCount ?? 0;
    let stageRetries = priorRetries;

    const executionId = `${params.sessionId}:${params.researchRunId}:cycle-${params.cycle}:${params.agentId}`;
    const startedAt = new Date().toISOString();
    const startMs = Date.now();

    const initialCheckpoint = await this.store.saveStageCheckpoint({
      sessionId: params.sessionId,
      researchRunId: params.researchRunId,
      executionId,
      agentId: params.agentId,
      cycle: params.cycle,
      status: priorRetries > 0 ? 'RETRYING' : 'RUNNING',
      progress: 12,
      currentTask: params.initialTask,
      startedAt,
      completedAt: null,
      durationMs: null,
      retryCount: stageRetries,
      output: null,
      error: null,
      errorCategory: null,
      nextStage: params.agentId,
      nextAgent: params.agentId,
    });

    if (initialCheckpoint.session) {
      this.emitEvent(params.sessionId, {
        type: 'agent_update',
        sessionId: params.sessionId,
        agentId: params.agentId,
        state: initialCheckpoint.session.agents[params.agentId],
        currentCycle: initialCheckpoint.session.currentCycle,
        currentStage: initialCheckpoint.session.currentStage,
        lastCheckpoint: initialCheckpoint.session.lastCheckpoint,
      });
    }

    let retrySaveQueue: Promise<void> = Promise.resolve();
    let progressQueue: Promise<void> = Promise.resolve();
    let stepFinished = false;

    try {
      const {
        result,
        finalStatus = 'COMPLETED',
        finalTask = 'Completed',
        applySessionArtifact,
      } = await params.execute({
        signal: params.signal,
        reportProgress: async (progress: number, task: string) => {
          progressQueue = progressQueue
            .then(async () => {
              if (stepFinished || params.signal.aborted || (await this.isCancelled(params.sessionId))) {
                return;
              }
              if (stepFinished || params.signal.aborted) {
                return;
              }
              const stepUpdate = await this.store.saveStageCheckpoint({
                sessionId: params.sessionId,
                researchRunId: params.researchRunId,
                executionId,
                agentId: params.agentId,
                cycle: params.cycle,
                status: 'RUNNING',
                progress: Math.max(12, Math.min(95, progress)),
                currentTask: task,
                startedAt,
                completedAt: null,
                durationMs: null,
                retryCount: stageRetries,
                error: null,
                nextStage: params.agentId,
                nextAgent: params.agentId,
              });
              if (stepUpdate.applied && stepUpdate.session && !stepFinished) {
                this.emitEvent(params.sessionId, {
                  type: 'agent_update',
                  sessionId: params.sessionId,
                  agentId: params.agentId,
                  state: stepUpdate.session.agents[params.agentId],
                  currentCycle: stepUpdate.session.currentCycle,
                  currentStage: stepUpdate.session.currentStage,
                  lastCheckpoint: stepUpdate.session.lastCheckpoint,
                });
              }
            })
            .catch(() => {});
          return progressQueue;
        },
        onRetry: (_attempt, error) => {
          if (stepFinished || params.signal.aborted) return;
          stageRetries += 1;
          const detail = error instanceof Error ? error.message : String(error);
          const currentRetryCount = stageRetries;
          retrySaveQueue = retrySaveQueue
            .then(async () => {
              if (stepFinished || params.signal.aborted || (await this.isCancelled(params.sessionId))) {
                return;
              }
              const retrySave = await this.store.saveStageCheckpoint({
                sessionId: params.sessionId,
                researchRunId: params.researchRunId,
                executionId,
                agentId: params.agentId,
                cycle: params.cycle,
                status: 'RETRYING',
                progress: 18,
                currentTask: `Retrying after transient error (${detail.slice(0, 70)})`,
                startedAt,
                completedAt: null,
                durationMs: null,
                retryCount: currentRetryCount,
                error: null,
                nextStage: params.agentId,
                nextAgent: params.agentId,
              });
              if (retrySave.applied && retrySave.session) {
                this.emitEvent(params.sessionId, {
                  type: 'agent_update',
                  sessionId: params.sessionId,
                  agentId: params.agentId,
                  state: retrySave.session.agents[params.agentId],
                  currentCycle: retrySave.session.currentCycle,
                  currentStage: retrySave.session.currentStage,
                  lastCheckpoint: retrySave.session.lastCheckpoint,
                });
              }
            })
            .catch(() => {});
        },
      });

      stepFinished = true;
      await Promise.allSettled([retrySaveQueue, progressQueue]);

      if (params.signal.aborted || (await this.isCancelled(params.sessionId))) {
        throw new Error('Research execution was cancelled by user.');
      }

      const completedAt = new Date().toISOString();
      const durationMs = Date.now() - startMs;
      const checkpointLabel = `cycle-${params.cycle}:${params.agentId}:${finalStatus}`;
      const nextStage: PipelineStage = nextStageAfter(params.agentId);
      const nextAgent: AgentId | null = nextStage === 'completed' ? null : (nextStage as AgentId);

      const saved = await this.store.saveStageCheckpoint({
        sessionId: params.sessionId,
        researchRunId: params.researchRunId,
        executionId,
        agentId: params.agentId,
        cycle: params.cycle,
        status: finalStatus,
        progress: 100,
        currentTask: finalTask,
        startedAt,
        completedAt,
        durationMs,
        retryCount: stageRetries,
        output: result,
        error: null,
        errorCategory: null,
        nextStage,
        nextAgent,
        checkpointLabel,
        applySessionArtifact,
      });

      if (saved.session) {
        this.emitEvent(params.sessionId, {
          type: 'agent_update',
          sessionId: params.sessionId,
          agentId: params.agentId,
          state: saved.session.agents[params.agentId],
          currentCycle: saved.session.currentCycle,
          currentStage: saved.session.currentStage,
          lastCheckpoint: saved.session.lastCheckpoint,
        });
      }

      return result;
    } catch (error) {
      stepFinished = true;
      await Promise.allSettled([retrySaveQueue, progressQueue]);
      const wasCancelled =
        params.signal.aborted ||
        isCancellationError(error) ||
        (await this.isCancelled(params.sessionId));
      const message = redactSensitiveText(error instanceof Error ? error.message : String(error));
      const completedAt = new Date().toISOString();
      const durationMs = Date.now() - startMs;
      const errorCategory = classifyErrorCategory(error);

      const failSave = await this.store.saveStageCheckpoint({
        sessionId: params.sessionId,
        researchRunId: params.researchRunId,
        executionId,
        agentId: params.agentId,
        cycle: params.cycle,
        status: wasCancelled ? 'CANCELLED' : 'FAILED',
        progress: 0,
        currentTask: wasCancelled ? 'Cancelled by user' : 'Execution failed',
        startedAt,
        completedAt,
        durationMs,
        retryCount: stageRetries,
        error: wasCancelled ? null : message,
        errorCategory: wasCancelled ? null : errorCategory,
        nextStage: 'halted',
        nextAgent: params.agentId,
      });

      if (failSave.session) {
        this.emitEvent(params.sessionId, {
          type: 'agent_update',
          sessionId: params.sessionId,
          agentId: params.agentId,
          state: failSave.session.agents[params.agentId],
          currentCycle: failSave.session.currentCycle,
          currentStage: failSave.session.currentStage,
          lastCheckpoint: failSave.session.lastCheckpoint,
        });
      }

      throw error;
    }
  }

  async startSession(sessionId: string): Promise<void> {
    return this.executePipeline(sessionId);
  }

  async resumeSession(sessionId: string): Promise<ResearchSession | undefined> {
    if (this.activeRuns.has(sessionId)) {
      return this.store.getById(sessionId);
    }

    const inflightStart = this.startingRuns.get(sessionId);
    if (inflightStart) {
      return inflightStart;
    }

    const startPromise = this.resumeSessionInternal(sessionId).finally(() => {
      this.startingRuns.delete(sessionId);
    });
    this.startingRuns.set(sessionId, startPromise);
    return startPromise;
  }

  private async resumeSessionInternal(sessionId: string): Promise<ResearchSession | undefined> {
    const existing = await this.store.getById(sessionId);
    if (!existing) {
      throw new Error('Research session not found.');
    }

    if (
      existing.status === 'COMPLETED' ||
      existing.status === 'COMPLETED_WITH_WARNINGS'
    ) {
      return existing;
    }

    // If an active worker holds a live lease right now, return idempotently without duplicate work
    const nowIso = new Date().toISOString();
    const hasLiveLease =
      Boolean(existing.leaseOwner) &&
      Boolean(existing.leaseExpiresAt) &&
      existing.leaseExpiresAt! > nowIso;

    if (hasLiveLease || this.activeRuns.has(sessionId)) {
      return existing;
    }

    this.cancelledSessions.delete(sessionId);
    const updated = await this.store.updateSession(sessionId, (s) => {
      if (
        s.status === 'FAILED' ||
        s.status === 'PAUSED' ||
        s.status === 'CANCELLED' ||
        s.status === 'NEEDS_REVIEW' ||
        s.status === 'QUEUED' ||
        s.status === 'RUNNING' ||
        s.status === 'RETRYING'
      ) {
        s.status = 'RETRYING';
        s.retryCount += 1;
        s.leaseOwner = null;
        s.leaseExpiresAt = null;
        s.errorMessage = null;
        s.errorCategory = null;
        for (const id of ORDERED_AGENT_IDS) {
          if (
            s.agents[id].status === 'FAILED' ||
            s.agents[id].status === 'PAUSED' ||
            s.agents[id].status === 'CANCELLED' ||
            s.agents[id].status === 'RUNNING' ||
            s.agents[id].status === 'RETRYING'
          ) {
            s.agents[id].status = 'QUEUED';
            s.agents[id].error = null;
            s.agents[id].errorCategory = null;
            s.agents[id].currentTask = 'Queued for checkpoint recovery';
          }
        }
      }
    });

    if (updated) {
      this.emitEvent(sessionId, { type: 'session_snapshot', session: updated });
    }

    scheduleBackgroundTask(this.executePipeline(sessionId));
    return updated;
  }

  async cancelSession(sessionId: string): Promise<ResearchSession | undefined> {
    this.cancelledSessions.add(sessionId);
    this.runAbortControllers.get(sessionId)?.abort(
      new Error('Research execution was cancelled by user.')
    );
    const updated = await this.store.updateSession(sessionId, (s) => {
      if (s.status === 'COMPLETED' || s.status === 'COMPLETED_WITH_WARNINGS') {
        return;
      }
      s.status = 'CANCELLED';
      s.currentStage = 'halted';
      s.leaseOwner = null;
      s.leaseExpiresAt = null;
      s.errorMessage = 'Research execution cancelled by user. Completed checkpoints remain saved.';
      for (const id of ORDERED_AGENT_IDS) {
        if (s.agents[id].status === 'RUNNING' || s.agents[id].status === 'RETRYING' || s.agents[id].status === 'QUEUED') {
          s.agents[id].status = 'CANCELLED';
          s.agents[id].currentTask = 'Cancelled';
        }
      }
    });

    if (updated) {
      this.emitEvent(sessionId, { type: 'session_snapshot', session: updated });
    }
    return updated;
  }

  private executePipeline(sessionId: string): Promise<void> {
    const existingPromise = this.activeRuns.get(sessionId);
    if (existingPromise) {
      return existingPromise;
    }

    const runPromise = (async () => {
      const acquired = await this.store.acquireLease(sessionId, this.workerId, this.leaseTtlMs);
      if (!acquired) {
        return;
      }
      try {
        await this.runPipelineWithLease(sessionId);
      } finally {
        try {
          await this.store.releaseLease(sessionId, this.workerId);
        } catch (err) {
          console.warn(`Failed releasing lease for ${sessionId}:`, err);
        }
      }
    })().finally(() => {
      this.activeRuns.delete(sessionId);
    });

    this.activeRuns.set(sessionId, runPromise);
    return runPromise;
  }

  private async runPipelineWithLease(sessionId: string): Promise<void> {
    const runAbortController = new AbortController();
    this.runAbortControllers.set(sessionId, runAbortController);
    const runSignal = runAbortController.signal;

    const heartbeat = setInterval(() => {
      void this.store.renewLease(sessionId, this.workerId, this.leaseTtlMs).catch(() => {});
    }, this.heartbeatIntervalMs);
    heartbeat.unref?.();

    try {
      const runningState = await this.store.updateSession(sessionId, (s) => {
        if (s.status !== 'CANCELLED') {
          s.status = 'RUNNING';
          s.errorMessage = null;
          s.errorCategory = null;
        }
      });
      if (!runningState || runningState.status === 'CANCELLED') {
        return;
      }

      this.emitEvent(sessionId, { type: 'session_snapshot', session: runningState });
      const researchRunId = runningState.researchRunId;
      const invocationStartedAt = Date.now();

      const handoffIfBudgetExceeded = async (
        nextStage: PipelineStage,
        nextAgent: AgentId
      ): Promise<boolean> => {
        if (
          !Number.isFinite(this.invocationBudgetMs) ||
          Date.now() - invocationStartedAt < this.invocationBudgetMs
        ) {
          return false;
        }
        const handoff = await this.store.updateSession(sessionId, (s) => {
          if (s.status === 'CANCELLED') return;
          s.status = 'RETRYING';
          s.currentStage = nextStage;
          s.currentAgent = nextAgent;
          s.leaseOwner = null;
          s.leaseExpiresAt = null;
          s.errorMessage = null;
          s.errorCategory = null;
          s.lastCheckpoint = `handoff:${nextStage}:cycle-${s.currentCycle}`;
          if (s.agents[nextAgent].status === 'QUEUED') {
            s.agents[nextAgent].currentTask =
              'Checkpoint saved — continuing automatically in fresh serverless worker';
          }
        });
        if (handoff && handoff.status !== 'CANCELLED') {
          this.emitEvent(sessionId, { type: 'session_snapshot', session: handoff });
          await this.triggerContinuation(sessionId);
        }
        return true;
      };

      // STAGE 1: PLANNER AGENT (Skip if checkpoint already completed)
      let plan = runningState.plan;
      if (!isAgentCompletedForCycle(runningState, 'planner', 1) || !plan) {
        plan = await this.runAgentStep({
          sessionId,
          researchRunId,
          agentId: 'planner',
          cycle: 1,
          signal: runSignal,
          initialTask: 'Decomposing research question and generating search plan',
          execute: async ({ reportProgress, onRetry, signal }) => {
            await reportProgress(40, 'Formulating research subtasks and search queries');
            const result = await this.agents.runPlannerAgent({
              question: runningState.question,
              depth: runningState.depth,
              mode: runningState.mode,
              signal,
              onRetry,
            });
            return {
              result,
              finalTask: `Planned ${result.searchQueries.length} search queries across ${result.subtasks.length} subtasks`,
              applySessionArtifact: (s) => {
                s.plan = result;
              },
            };
          },
        });
      }

      const providersObserved = new Set<WebSearchProvider>();
      let snapshot = (await this.store.getById(sessionId))!;
      let cycle = Math.max(1, snapshot.currentCycle);
      let currentQueries =
        cycle > 1 && snapshot.critic?.followUpQueries?.length
          ? snapshot.critic.followUpQueries.slice(0, 3)
          : plan.searchQueries;

      while (true) {
        snapshot = (await this.store.getById(sessionId))!;
        if (!snapshot || snapshot.status === 'CANCELLED') return;

        // STAGE 2: RESEARCH AGENT (Skip if already completed for current cycle)
        if (!plan || !Array.isArray(plan.searchQueries) || plan.searchQueries.length === 0) {
          throw new Error('Research Agent cannot execute without a valid research plan.');
        }

        let evidence = snapshot.evidence;
        if (!isAgentCompletedForCycle(snapshot, 'research', cycle) || !evidence) {
          if (await handoffIfBudgetExceeded('research', 'research')) return;
          evidence = await this.runAgentStep({
            sessionId,
            researchRunId,
            agentId: 'research',
            cycle,
            signal: runSignal,
            initialTask: `Searching web sources (Cycle ${cycle}/${snapshot.maxCycles})`,
            execute: async ({ reportProgress, onRetry, signal }) => {
              const output = await this.agents.runResearchAgent({
                question: snapshot.question,
                queries: currentQueries,
                subQuestions: plan!.subQuestions,
                depth: snapshot.depth,
                questionProfile: plan!.questionProfile,
                existingEvidence: snapshot.evidence,
                signal,
                onProgress: (p, t) => {
                  void reportProgress(p, t);
                },
                onRetry,
              });
              for (const p of output.providersUsed) {
                providersObserved.add(p);
              }
              const providerLabel =
                providersObserved.size > 1
                  ? 'mixed'
                  : providersObserved.has('tavily')
                    ? 'tavily'
                    : providersObserved.has('open_web_api')
                      ? 'open_web_api'
                      : 'google_search_grounding';

              return {
                result: output.evidence,
                finalStatus: output.evidence.partialExtractionUsed
                  ? 'NEEDS_REVIEW'
                  : 'COMPLETED',
                finalTask: output.evidence.partialExtractionUsed
                  ? `Collected ${output.evidence.sources.length} sources (direct snippet extraction fallback)`
                  : `Collected ${output.evidence.sources.length} sources and ${output.evidence.extractedFacts.length} facts`,
                applySessionArtifact: (s) => {
                  s.evidence = output.evidence;
                  s.searchProviderUsed = providerLabel;
                },
              };
            },
          });
        }

        snapshot = (await this.store.getById(sessionId))!;
        if (!snapshot || snapshot.status === 'CANCELLED') return;

        // STAGE 3: ANALYSIS AGENT
        if (!evidence || !Array.isArray(evidence.sources) || evidence.sources.length === 0) {
          throw new Error('Analysis Agent cannot execute without retrieved research sources.');
        }

        let analysis = snapshot.analysis;
        if (!isAgentCompletedForCycle(snapshot, 'analysis', cycle) || !analysis) {
          if (await handoffIfBudgetExceeded('analysis', 'analysis')) return;
          analysis = await this.runAgentStep({
            sessionId,
            researchRunId,
            agentId: 'analysis',
            cycle,
            signal: runSignal,
            initialTask: 'Comparing evidence across retrieved sources',
            execute: async ({ reportProgress, onRetry, signal }) => {
              await reportProgress(45, 'Synthesizing cross-source trends and evidence vs. interpretation');
              const result = await this.agents.runAnalysisAgent({
                question: snapshot.question,
                mode: snapshot.mode,
                plan: plan!,
                evidence: evidence!,
                signal,
                onRetry,
              });
              if (
                !result ||
                !Array.isArray(result.importantInsights) ||
                result.importantInsights.length === 0
              ) {
                throw new Error(
                  'Analysis Agent returned an incomplete synthesis without key insights.'
                );
              }
              return {
                result,
                finalTask: `Synthesized ${result.importantInsights.length} insights across ${result.crossSourceComparisons.length} comparisons`,
                applySessionArtifact: (s) => {
                  s.analysis = result;
                },
              };
            },
          });
        }

        snapshot = (await this.store.getById(sessionId))!;
        if (!snapshot || snapshot.status === 'CANCELLED') return;

        // STAGE 4: VERIFICATION AGENT (NEEDS_REVIEW never aborts pipeline!)
        if (
          !analysis ||
          !Array.isArray(analysis.importantInsights) ||
          analysis.importantInsights.length === 0
        ) {
          throw new Error('Verification Agent cannot execute without a completed Analysis output.');
        }

        let verification = snapshot.verification;
        if (!isAgentCompletedForCycle(snapshot, 'verification', cycle) || !verification) {
          if (await handoffIfBudgetExceeded('verification', 'verification')) return;
          verification = await this.runAgentStep({
            sessionId,
            researchRunId,
            agentId: 'verification',
            cycle,
            signal: runSignal,
            initialTask: 'Auditing claims and validating retrieved source URLs',
            execute: async ({ reportProgress, onRetry, signal }) => {
              await reportProgress(45, 'Checking source URL accessibility and cross-checking claims');
              const result = await this.agents.runVerificationAgent({
                question: snapshot.question,
                plan: plan!,
                evidence: evidence!,
                analysis: analysis!,
                questionProfile: plan!.questionProfile,
                signal,
                onRetry,
              });
              if (!result || !Array.isArray(result.claimChecks) || result.claimChecks.length === 0) {
                throw new Error('Verification Agent returned an incomplete audit without claim checks.');
              }
              const hasUnresolvedContradiction = result.contradictoryFindings.some(
                (c) => (c.resolutionStatus ?? 'unresolved') === 'unresolved'
              );
              const hasIssues =
                result.flaggedUnreliableClaims.length > 0 ||
                hasUnresolvedContradiction ||
                result.claimChecks.some(
                  (c) =>
                    c.verdict === 'Needs Review' ||
                    c.verdict === 'Contradicted' ||
                    c.verdict === 'Unverifiable' ||
                    c.verdict === 'Unverified'
                );
              return {
                result,
                finalStatus: hasIssues ? 'NEEDS_REVIEW' : 'COMPLETED',
                finalTask: `Audited ${result.claimChecks.length} claims (${result.contradictoryFindings.length} contradictions noted)`,
                applySessionArtifact: (s) => {
                  s.verification = result;
                },
              };
            },
          });
        }

        snapshot = (await this.store.getById(sessionId))!;
        if (!snapshot || snapshot.status === 'CANCELLED') return;

        // STAGE 5: CRITIC AGENT
        if (
          !verification ||
          !Array.isArray(verification.claimChecks) ||
          verification.claimChecks.length === 0
        ) {
          throw new Error('Critic Agent cannot execute without a completed Verification audit.');
        }

        let critic = snapshot.critic;
        const criticAlreadyDone = isAgentCompletedForCycle(snapshot, 'critic', cycle) && Boolean(critic);
        if (!criticAlreadyDone) {
          if (await handoffIfBudgetExceeded('critic', 'critic')) return;
          critic = await this.runAgentStep({
            sessionId,
            researchRunId,
            agentId: 'critic',
            cycle,
            signal: runSignal,
            initialTask: 'Evaluating completeness, evidence quality, and reasoning gaps',
            execute: async ({ reportProgress, onRetry, signal }) => {
              await reportProgress(50, 'Checking coverage against planned sub-questions');
              const result = await this.agents.runCriticAgent({
                question: snapshot.question,
                depth: snapshot.depth,
                currentCycle: cycle,
                maxCycles: snapshot.maxCycles,
                plan: plan!,
                evidence: evidence!,
                analysis: analysis!,
                verification: verification!,
                questionProfile: plan!.questionProfile,
                signal,
                onRetry,
              });
              if (
                !result ||
                (result.completenessAssessment !== 'Sufficient' &&
                  result.completenessAssessment !== 'Needs Refinement')
              ) {
                throw new Error('Critic Agent returned an incomplete quality assessment.');
              }
              const isRefinementNeeded = result.completenessAssessment === 'Needs Refinement';
              return {
                result,
                finalStatus: isRefinementNeeded ? 'NEEDS_REVIEW' : 'COMPLETED',
                finalTask: result.needsAdditionalResearch
                  ? `Requested cycle ${cycle + 1} with ${result.followUpQueries.length} follow-up queries`
                  : `Quality review: ${result.completenessAssessment}`,
                applySessionArtifact: (s) => {
                  s.critic = result;
                },
              };
            },
          });
        }

        const dedupedFollowUps = critic?.followUpQueries?.length
          ? deduplicateSearchQueries(
              critic.followUpQueries,
              evidence?.queriesExecuted ?? [],
              3
            )
          : [];

        if (
          critic &&
          critic.needsAdditionalResearch &&
          dedupedFollowUps.length > 0 &&
          cycle < snapshot.maxCycles
        ) {
          cycle += 1;
          currentQueries = dedupedFollowUps;
          await this.store.updateSession(sessionId, (s) => {
            s.currentCycle = cycle;
            s.currentStage = 'research';
            s.currentAgent = 'research';
            this.resetAgentForCycle(s, 'research', `Queued for refinement cycle ${cycle}`);
            this.resetAgentForCycle(s, 'analysis', `Queued for refinement cycle ${cycle}`);
            this.resetAgentForCycle(s, 'verification', `Queued for refinement cycle ${cycle}`);
            this.resetAgentForCycle(s, 'critic', `Queued for refinement cycle ${cycle}`);
          });
          this.emitEvent(sessionId, {
            type: 'cycle_started',
            sessionId,
            cycle,
            reason: critic.reasoningGaps[0] || 'Critic requested deeper source coverage',
          });
          continue;
        }

        break;
      }

      // STAGE 6: REPORT GENERATOR AGENT
      const readyState = await this.store.getById(sessionId);
      const analysisCompletedForCycle = Boolean(
        readyState && isAgentCompletedForCycle(readyState, 'analysis', cycle)
      );
      const verificationCompletedForCycle = Boolean(
        readyState && isAgentCompletedForCycle(readyState, 'verification', cycle)
      );
      const criticCompletedForCycle = Boolean(
        readyState && isAgentCompletedForCycle(readyState, 'critic', cycle)
      );
      if (
        !readyState ||
        readyState.status === 'CANCELLED' ||
        !readyState.plan ||
        !readyState.evidence ||
        !readyState.analysis ||
        !readyState.verification ||
        !readyState.critic ||
        !analysisCompletedForCycle ||
        !verificationCompletedForCycle ||
        !criticCompletedForCycle
      ) {
        if (readyState?.status === 'CANCELLED') return;
        throw new Error(
          'Incomplete pipeline state prior to report generation: mandatory Verification and Critic stages must complete for the active cycle.'
        );
      }

      if (!isAgentCompletedForCycle(readyState, 'report', cycle) || !readyState.report) {
        if (await handoffIfBudgetExceeded('report', 'report')) return;
        await this.runAgentStep({
          sessionId,
          researchRunId,
          agentId: 'report',
          cycle,
          signal: runSignal,
          initialTask: 'Synthesizing final citation-linked research report',
          execute: async ({ reportProgress, onRetry, signal }) => {
            await reportProgress(55, 'Formatting executive summary, findings, and Markdown export');
            const report = await this.agents.runReportAgent({
              question: readyState.question,
              depth: readyState.depth,
              mode: readyState.mode,
              cyclesExecuted: readyState.currentCycle,
              plan: readyState.plan!,
              evidence: readyState.evidence!,
              analysis: readyState.analysis!,
              verification: readyState.verification!,
              critic: readyState.critic!,
              signal,
              onRetry,
            });
            return {
              result: report,
              finalTask: `Generated report with ${report.references.length} verified references`,
              applySessionArtifact: (s) => {
                s.report = report;
              },
            };
          },
        });
      }

      const finalSession = await this.store.updateSession(sessionId, (s) => {
        if (s.status === 'CANCELLED') return;
        const finalStatus = deriveFinalSessionStatus(s);
        s.status = finalStatus;
        s.currentStage = 'completed';
        s.currentAgent = null;
        s.completedAt = new Date().toISOString();
        s.errorMessage = null;
        s.errorCategory = null;
        s.lastCheckpoint = `cycle-${s.currentCycle}:report:${finalStatus}`;
        s.leaseOwner = null;
        s.leaseExpiresAt = null;
      });

      if (finalSession && (finalSession.status === 'COMPLETED' || finalSession.status === 'COMPLETED_WITH_WARNINGS')) {
        this.emitEvent(sessionId, {
          type: 'session_completed',
          session: finalSession,
        });
      }
    } catch (error) {
      const wasCancelled =
        runSignal.aborted ||
        isCancellationError(error) ||
        (await this.isCancelled(sessionId));
      if (wasCancelled) {
        return;
      }
      const message = redactSensitiveText(
        error instanceof Error ? error.message : 'Research orchestration failed.'
      );
      const category = classifyErrorCategory(error);
      const failedSession = await this.store.updateSession(sessionId, (s) => {
        s.status = 'FAILED';
        s.currentStage = 'halted';
        s.errorMessage = message;
        s.errorCategory = category;
        s.leaseOwner = null;
        s.leaseExpiresAt = null;
      });
      if (failedSession) {
        this.emitEvent(sessionId, {
          type: 'session_failed',
          sessionId,
          error: message,
          session: failedSession,
        });
      }
    } finally {
      clearInterval(heartbeat);
      if (this.runAbortControllers.get(sessionId) === runAbortController) {
        this.runAbortControllers.delete(sessionId);
      }
    }
  }

  /**
   * Retries a failed or interrupted session.
   * By default preserves ALL completed agent outputs and resumes strictly from the failed/incomplete checkpoint.
   * Pass restartFromScratch=true only to explicitly wipe and restart from Planner.
   */
  async retrySession(
    sessionId: string,
    options: { restartFromScratch?: boolean } = {}
  ): Promise<ResearchSession | undefined> {
    if (this.activeRuns.has(sessionId)) {
      throw new Error('A research cycle is already running for this session.');
    }

    const existing = await this.store.getById(sessionId);
    if (!existing) {
      throw new Error('Research session not found.');
    }

    if (existing.status === 'RUNNING') {
      throw new Error('Research session is already running.');
    }

    if (!options.restartFromScratch) {
      return this.resumeSession(sessionId);
    }

    this.cancelledSessions.delete(sessionId);
    const updated = await this.store.updateSession(sessionId, (s) => {
      s.researchRunId = crypto.randomUUID();
      s.status = 'RETRYING';
      s.currentStage = 'planner';
      s.currentAgent = 'planner';
      s.errorMessage = null;
      s.errorCategory = null;
      s.completedAt = null;
      s.currentCycle = 1;
      s.retryCount += 1;
      s.lastCheckpoint = null;
      s.plan = null;
      s.evidence = null;
      s.analysis = null;
      s.verification = null;
      s.critic = null;
      s.report = null;
      s.searchProviderUsed = null;
      this.resetAgentForCycle(s, 'planner', 'Waiting to decompose research question', true);
      this.resetAgentForCycle(s, 'research', 'Waiting for research plan', true);
      this.resetAgentForCycle(s, 'analysis', 'Waiting for collected evidence', true);
      this.resetAgentForCycle(s, 'verification', 'Waiting for analytical findings', true);
      this.resetAgentForCycle(s, 'critic', 'Waiting for verification report', true);
      this.resetAgentForCycle(s, 'report', 'Waiting for critic approval', true);
      for (const id of ORDERED_AGENT_IDS) {
        s.agents[id].cycle = 0;
        s.agents[id].retryCount = 0;
        s.agents[id].lastCheckpoint = null;
      }
    });

    if (updated) {
      this.emitEvent(sessionId, { type: 'session_snapshot', session: updated });
    }

    scheduleBackgroundTask(this.executePipeline(sessionId));
    return updated;
  }

  async runApprovedFollowUpCycle(sessionId: string, focusQueries?: string[]): Promise<void> {
    if (this.activeRuns.has(sessionId)) {
      throw new Error('A research cycle is already running for this session.');
    }

    const existing = await this.store.getById(sessionId);
    if (!existing || !existing.plan || !existing.evidence) {
      throw new Error('Session does not have initial research state to refine.');
    }

    const HARD_CEILING = 4;
    if (existing.currentCycle >= HARD_CEILING) {
      throw new Error(`Maximum safety cap of ${HARD_CEILING} cycles reached for this session.`);
    }

    const nextCycle = existing.currentCycle + 1;
    const nextMax = Math.max(existing.maxCycles, nextCycle);
    const queriesToRun =
      focusQueries && focusQueries.length > 0
        ? focusQueries.slice(0, 3)
        : existing.critic?.followUpQueries?.length
          ? existing.critic.followUpQueries.slice(0, 3)
          : existing.plan.searchQueries.slice(0, 2);

    this.cancelledSessions.delete(sessionId);
    const updated = await this.store.updateSession(sessionId, (s) => {
      s.status = 'QUEUED';
      s.currentCycle = nextCycle;
      s.maxCycles = nextMax;
      s.currentStage = 'research';
      s.currentAgent = 'research';
      s.completedAt = null;
      s.errorMessage = null;
      if (s.critic && focusQueries && focusQueries.length > 0) {
        s.critic = {
          ...s.critic,
          followUpQueries: queriesToRun,
        };
      }
      this.resetAgentForCycle(s, 'research', `Queued for user-approved cycle ${nextCycle}`);
      this.resetAgentForCycle(s, 'analysis', `Queued for user-approved cycle ${nextCycle}`);
      this.resetAgentForCycle(s, 'verification', `Queued for user-approved cycle ${nextCycle}`);
      this.resetAgentForCycle(s, 'critic', `Queued for user-approved cycle ${nextCycle}`);
      this.resetAgentForCycle(s, 'report', `Queued for user-approved cycle ${nextCycle}`);
    });

    if (updated) {
      this.emitEvent(sessionId, { type: 'session_snapshot', session: updated });
      this.emitEvent(sessionId, {
        type: 'cycle_started',
        sessionId,
        cycle: nextCycle,
        reason: 'User-approved follow-up investigation cycle',
      });
    }

    scheduleBackgroundTask(this.executePipeline(sessionId));
  }
}

export function createOrchestrator(options?: OrchestratorOptions): ResearchOrchestrator {
  return new ResearchOrchestrator(options);
}

export const orchestrator = createOrchestrator();
