import type {
  AgentExecutionState,
  AgentId,
  AgentStatus,
  PipelineStage,
  ResearchSession,
  SessionStatus,
} from '../../src/types/research.ts';

export const ORDERED_AGENT_IDS: AgentId[] = [
  'planner',
  'research',
  'analysis',
  'verification',
  'critic',
  'report',
];

export const TERMINAL_AGENT_SUCCESS_STATES = new Set<AgentStatus>([
  'COMPLETED',
  'COMPLETED_WITH_WARNINGS',
  'NEEDS_REVIEW',
]);

export const TERMINAL_SESSION_STATES = new Set<SessionStatus>([
  'COMPLETED',
  'COMPLETED_WITH_WARNINGS',
  'CANCELLED',
]);

export const RECOVERABLE_SESSION_STATES = new Set<SessionStatus>([
  'QUEUED',
  'RUNNING',
  'RETRYING',
  'PAUSED',
]);

const ALLOWED_SESSION_TRANSITIONS: Record<SessionStatus, Set<SessionStatus>> = {
  PENDING: new Set(['PENDING', 'QUEUED', 'RUNNING', 'PAUSED', 'FAILED', 'SKIPPED', 'CANCELLED']),
  QUEUED: new Set(['QUEUED', 'RUNNING', 'PAUSED', 'FAILED', 'SKIPPED', 'CANCELLED']),
  RUNNING: new Set([
    'RUNNING',
    'COMPLETED',
    'COMPLETED_WITH_WARNINGS',
    'NEEDS_REVIEW',
    'RETRYING',
    'PAUSED',
    'FAILED',
    'CANCELLED',
  ]),
  RETRYING: new Set([
    'RETRYING',
    'RUNNING',
    'COMPLETED',
    'COMPLETED_WITH_WARNINGS',
    'NEEDS_REVIEW',
    'PAUSED',
    'FAILED',
    'CANCELLED',
  ]),
  PAUSED: new Set([
    'PAUSED',
    'PENDING',
    'QUEUED',
    'RUNNING',
    'RETRYING',
    'FAILED',
    'SKIPPED',
    'CANCELLED',
  ]),
  NEEDS_REVIEW: new Set([
    'NEEDS_REVIEW',
    'RUNNING',
    'RETRYING',
    'COMPLETED',
    'COMPLETED_WITH_WARNINGS',
    'PAUSED',
    'FAILED',
    'CANCELLED',
  ]),
  FAILED: new Set(['FAILED', 'QUEUED', 'RETRYING', 'RUNNING', 'PAUSED', 'CANCELLED']),
  SKIPPED: new Set(['SKIPPED', 'QUEUED', 'RETRYING', 'RUNNING', 'CANCELLED']),
  COMPLETED: new Set(['COMPLETED', 'RUNNING', 'RETRYING']),
  COMPLETED_WITH_WARNINGS: new Set(['COMPLETED_WITH_WARNINGS', 'RUNNING', 'RETRYING']),
  CANCELLED: new Set(['CANCELLED', 'RETRYING', 'QUEUED']),
};

const ALLOWED_AGENT_TRANSITIONS: Record<AgentStatus, Set<AgentStatus>> = {
  PENDING: new Set(['PENDING', 'QUEUED', 'RUNNING', 'PAUSED', 'FAILED', 'SKIPPED', 'CANCELLED']),
  QUEUED: new Set(['QUEUED', 'RUNNING', 'PAUSED', 'FAILED', 'SKIPPED', 'CANCELLED']),
  RUNNING: new Set([
    'RUNNING',
    'COMPLETED',
    'COMPLETED_WITH_WARNINGS',
    'NEEDS_REVIEW',
    'RETRYING',
    'PAUSED',
    'FAILED',
    'CANCELLED',
  ]),
  RETRYING: new Set([
    'RETRYING',
    'RUNNING',
    'COMPLETED',
    'COMPLETED_WITH_WARNINGS',
    'NEEDS_REVIEW',
    'PAUSED',
    'FAILED',
    'CANCELLED',
  ]),
  PAUSED: new Set(['PAUSED', 'PENDING', 'QUEUED', 'RUNNING', 'RETRYING', 'FAILED', 'SKIPPED', 'CANCELLED']),
  FAILED: new Set(['FAILED', 'QUEUED', 'RETRYING', 'RUNNING', 'PAUSED', 'CANCELLED']),
  SKIPPED: new Set(['SKIPPED', 'QUEUED', 'RETRYING', 'RUNNING', 'CANCELLED']),
  NEEDS_REVIEW: new Set(['NEEDS_REVIEW', 'QUEUED', 'RETRYING', 'RUNNING', 'COMPLETED']),
  COMPLETED_WITH_WARNINGS: new Set(['COMPLETED_WITH_WARNINGS', 'QUEUED', 'RETRYING', 'RUNNING']),
  COMPLETED: new Set(['COMPLETED', 'QUEUED', 'RETRYING', 'RUNNING']),
  CANCELLED: new Set(['CANCELLED', 'QUEUED', 'RETRYING']),
};

export function canTransitionSession(from: SessionStatus, to: SessionStatus): boolean {
  return ALLOWED_SESSION_TRANSITIONS[from]?.has(to) ?? false;
}

export function transitionSessionStatus(
  session: ResearchSession,
  nextStatus: SessionStatus
): void {
  if (!canTransitionSession(session.status, nextStatus)) {
    throw new Error(`Invalid session state transition: ${session.status} -> ${nextStatus}`);
  }
  session.status = nextStatus;
}

export function canTransitionAgent(from: AgentStatus, to: AgentStatus): boolean {
  return ALLOWED_AGENT_TRANSITIONS[from]?.has(to) ?? false;
}

export function transitionAgentStatus(
  agent: AgentExecutionState,
  nextStatus: AgentStatus
): void {
  if (!canTransitionAgent(agent.status, nextStatus)) {
    throw new Error(
      `Invalid agent (${agent.agentId}) state transition: ${agent.status} -> ${nextStatus}`
    );
  }
  agent.status = nextStatus;
}

export function isAgentCompletedForCycle(
  session: ResearchSession,
  agentId: AgentId,
  cycle: number
): boolean {
  const st = session.agents[agentId];
  if (!st) return false;
  if (!TERMINAL_AGENT_SUCCESS_STATES.has(st.status)) return false;

  if (agentId === 'planner') {
    return Boolean(session.plan && session.plan.searchQueries.length > 0);
  }
  if (st.cycle !== cycle) {
    return false;
  }
  switch (agentId) {
    case 'research':
      return Boolean(session.evidence && session.evidence.sources.length > 0);
    case 'analysis':
      return Boolean(
        session.analysis &&
          Array.isArray(session.analysis.importantInsights) &&
          session.analysis.importantInsights.length > 0 &&
          Array.isArray(session.analysis.crossSourceComparisons)
      );
    case 'verification':
      return Boolean(
        session.verification &&
          Array.isArray(session.verification.claimChecks) &&
          session.verification.claimChecks.length > 0
      );
    case 'critic':
      return Boolean(session.critic && session.critic.completenessAssessment);
    case 'report':
      return Boolean(
        session.report &&
          Boolean(session.report.title) &&
          session.report.markdownReport.length > 0
      );
    default:
      return false;
  }
}

export function nextStageAfter(agentId: AgentId): PipelineStage {
  const idx = ORDERED_AGENT_IDS.indexOf(agentId);
  if (idx === -1 || idx === ORDERED_AGENT_IDS.length - 1) {
    return 'completed';
  }
  return ORDERED_AGENT_IDS[idx + 1];
}

export function normalizeLegacyAgentStatus(raw: string | undefined): AgentStatus {
  switch (raw) {
    case 'PENDING':
      return 'PENDING';
    case 'Pending':
    case 'QUEUED':
      return 'QUEUED';
    case 'Running':
    case 'RUNNING':
      return 'RUNNING';
    case 'Completed':
    case 'COMPLETED':
      return 'COMPLETED';
    case 'COMPLETED_WITH_WARNINGS':
      return 'COMPLETED_WITH_WARNINGS';
    case 'Needs Review':
    case 'NEEDS_REVIEW':
      return 'NEEDS_REVIEW';
    case 'RETRYING':
      return 'RETRYING';
    case 'PAUSED':
      return 'PAUSED';
    case 'Failed':
    case 'FAILED':
      return 'FAILED';
    case 'Skipped':
    case 'SKIPPED':
      return 'SKIPPED';
    case 'CANCELLED':
      return 'CANCELLED';
    default:
      return 'QUEUED';
  }
}

export function normalizeLegacySessionStatus(raw: string | undefined): SessionStatus {
  switch (raw) {
    case 'PENDING':
      return 'PENDING';
    case 'running':
    case 'RUNNING':
      return 'RUNNING';
    case 'completed':
    case 'COMPLETED':
      return 'COMPLETED';
    case 'COMPLETED_WITH_WARNINGS':
      return 'COMPLETED_WITH_WARNINGS';
    case 'awaiting_approval':
    case 'NEEDS_REVIEW':
      return 'NEEDS_REVIEW';
    case 'RETRYING':
      return 'RETRYING';
    case 'PAUSED':
      return 'PAUSED';
    case 'failed':
    case 'FAILED':
      return 'FAILED';
    case 'Skipped':
    case 'SKIPPED':
      return 'SKIPPED';
    case 'CANCELLED':
      return 'CANCELLED';
    case 'QUEUED':
    default:
      return 'QUEUED';
  }
}
