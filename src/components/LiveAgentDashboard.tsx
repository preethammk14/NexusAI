import { useEffect, useState } from 'react';
import {
  AlertCircle,
  ChevronDown,
  ChevronUp,
  Compass,
  FileText,
  GitCompareArrows,
  Globe,
  Play,
  RefreshCw,
  RotateCw,
  Scale,
  ShieldCheck,
  Square,
} from 'lucide-react';
import { AgentStatusIndicator, SessionStatusIndicator } from './StatusBadge';
import type { StreamConnectionState } from '../services/researchApi';
import {
  AGENT_METADATA,
  type AgentId,
  type AgentStatus,
  type ErrorCategory,
  type ResearchSession,
} from '../types/research';

const AGENT_ICONS: Record<AgentId, typeof Compass> = {
  planner: Compass,
  research: Globe,
  analysis: GitCompareArrows,
  verification: ShieldCheck,
  critic: Scale,
  report: FileText,
};

function formatErrorCategory(category?: ErrorCategory | null): string {
  switch (category) {
    case 'timeout':
      return 'Timeout Error';
    case 'auth':
      return 'API Authentication Error';
    case 'rate_limit':
      return 'Rate Limit Error';
    case 'network':
      return 'Network Error';
    case 'validation':
      return 'Validation Error';
    case 'upstream':
    default:
      return 'Upstream Service Error';
  }
}

interface LiveAgentDashboardProps {
  session: ResearchSession;
  streamState?: StreamConnectionState;
  isRefining: boolean;
  isRetrying: boolean;
  isResuming: boolean;
  isRefreshing: boolean;
  isCancelling: boolean;
  refineError: string | null;
  retryError: string | null;
  onViewReport: () => void;
  onApproveFollowUp: (queries?: string[]) => Promise<void>;
  onRetryFailedStage: () => Promise<void>;
  onResumeSession: () => Promise<void>;
  onRefreshSession: () => Promise<void>;
  onCancelSession: () => Promise<void>;
  onNewResearch: () => void;
}

function isSafeExternalHref(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      Boolean(parsed.hostname)
    );
  } catch {
    return false;
  }
}

function formatDuration(ms: number | null, startedAt: string | null, nowMs: number): string {
  if (ms !== null) {
    return `${(ms / 1000).toFixed(1)}s`;
  }
  if (startedAt) {
    const elapsed = Math.max(0, nowMs - new Date(startedAt).getTime());
    return `${(elapsed / 1000).toFixed(1)}s`;
  }
  return '—';
}

function getAgentProcessedSummary(agentId: AgentId, session: ResearchSession): string | null {
  switch (agentId) {
    case 'planner': {
      if (!session.plan) return null;
      return `${session.plan.searchQueries.length} queries · ${session.plan.subtasks.length} subtasks`;
    }
    case 'research': {
      if (!session.evidence) return null;
      return `${session.evidence.sources.length} sources · ${session.evidence.extractedFacts.length} facts`;
    }
    case 'analysis': {
      if (!session.analysis) return null;
      return `${session.analysis.importantInsights.length} insights · ${session.analysis.crossSourceComparisons.length} comparisons`;
    }
    case 'verification': {
      if (!session.verification) return null;
      const accessible = (session.verification.urlChecks || []).filter((u) => u.accessible).length;
      const urlTotal = (session.verification.urlChecks || []).length;
      return urlTotal > 0
        ? `${session.verification.claimChecks.length} claims · ${accessible}/${urlTotal} URLs ok`
        : `${session.verification.claimChecks.length} claims audited`;
    }
    case 'critic': {
      if (!session.critic) return null;
      return `${session.critic.completenessAssessment} · ${session.critic.improvementSuggestions.length} recommendations`;
    }
    case 'report': {
      if (!session.report) return null;
      return `${session.report.references.length} linked references`;
    }
  }
}

function getAgentCardStyle(status: AgentStatus): string {
  switch (status) {
    case 'RUNNING':
    case 'RETRYING':
      return 'border-cyan-500/50 bg-[#0B1426]/90 shadow-sm shadow-cyan-950/30';
    case 'COMPLETED':
      return 'border-emerald-500/30 bg-[#0B1120]/85';
    case 'NEEDS_REVIEW':
    case 'COMPLETED_WITH_WARNINGS':
      return 'border-amber-500/40 bg-[#12131F]/90';
    case 'FAILED':
      return 'border-rose-500/45 bg-[#18101C]/90';
    case 'PAUSED':
      return 'border-sky-500/40 bg-[#0B1324]/85';
    case 'SKIPPED':
    case 'CANCELLED':
      return 'border-slate-800/70 bg-[#080C17]/70 opacity-85';
    case 'PENDING':
    case 'QUEUED':
    default:
      return 'border-slate-800/85 bg-[#090E1B]/80';
  }
}

function getStepNodeStyle(status: AgentStatus): {
  ring: string;
  connector: string;
  text: string;
} {
  switch (status) {
    case 'COMPLETED':
      return {
        ring: 'border-emerald-400/70 bg-emerald-950/50 text-emerald-300',
        connector: 'bg-emerald-500/50',
        text: 'text-emerald-200',
      };
    case 'RUNNING':
    case 'RETRYING':
      return {
        ring: 'border-cyan-400 bg-cyan-950/60 text-cyan-200',
        connector: 'bg-gradient-to-r from-cyan-400/70 to-slate-800',
        text: 'text-cyan-200',
      };
    case 'NEEDS_REVIEW':
    case 'COMPLETED_WITH_WARNINGS':
      return {
        ring: 'border-amber-400/70 bg-amber-950/50 text-amber-300',
        connector: 'bg-amber-500/50',
        text: 'text-amber-200',
      };
    case 'FAILED':
      return {
        ring: 'border-rose-400/75 bg-rose-950/55 text-rose-300',
        connector: 'bg-rose-500/40',
        text: 'text-rose-200',
      };
    case 'PAUSED':
      return {
        ring: 'border-sky-400/70 bg-sky-950/50 text-sky-300',
        connector: 'bg-sky-500/40',
        text: 'text-sky-200',
      };
    case 'SKIPPED':
    case 'CANCELLED':
    case 'PENDING':
    case 'QUEUED':
    default:
      return {
        ring: 'border-slate-700 bg-[#0B1120] text-slate-400',
        connector: 'bg-slate-800',
        text: 'text-slate-400',
      };
  }
}

function renderAgentOutputPreview(agentId: AgentId, session: ResearchSession) {
  switch (agentId) {
    case 'planner': {
      const plan = session.plan;
      if (!plan) return null;
      return (
        <div className="space-y-3 text-xs text-slate-300">
          <div>
            <p className="font-semibold text-slate-200">Objective</p>
            <p className="mt-0.5 text-slate-400 leading-relaxed">{plan.objective}</p>
          </div>
          {plan.searchStrategy && (
            <div>
              <p className="font-semibold text-slate-200">Search Strategy</p>
              <p className="mt-0.5 text-slate-400 leading-relaxed">{plan.searchStrategy}</p>
            </div>
          )}
          <div>
            <p className="font-semibold text-slate-200">Planned Search Queries</p>
            <ul className="mt-1 list-disc list-inside space-y-0.5 text-slate-400">
              {plan.searchQueries.map((q, i) => (
                <li key={i}>{q}</li>
              ))}
            </ul>
          </div>
          <div>
            <p className="font-semibold text-slate-200">Subtask Assignments</p>
            <ul className="mt-1 space-y-1 text-slate-400">
              {plan.subtasks.map((t) => (
                <li key={t.id}>
                  <span className="text-cyan-300">{t.assignedAgent}:</span> {t.title}
                </li>
              ))}
            </ul>
          </div>
        </div>
      );
    }
    case 'research': {
      const evidence = session.evidence;
      if (!evidence) return null;
      return (
        <div className="space-y-3 text-xs text-slate-300">
          <p className="text-slate-400">{evidence.retrievalNotes}</p>
          {evidence.requestMetrics && evidence.requestMetrics.length > 0 && (
            <div>
              <p className="font-semibold text-slate-200 mb-1.5">Request Timings</p>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-[11px]">
                  <thead>
                    <tr className="border-b border-slate-800 text-slate-400">
                      <th className="py-1 pr-2 font-medium">Query</th>
                      <th className="py-1 pr-2 font-medium">Provider</th>
                      <th className="py-1 pr-2 font-medium text-right">Duration</th>
                      <th className="py-1 font-medium text-right">Sources</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {evidence.requestMetrics.map((m, idx) => (
                      <tr key={idx}>
                        <td className="py-1.5 pr-2 text-slate-300 max-w-[180px] truncate" title={m.query}>
                          {m.query}
                        </td>
                        <td className="py-1.5 pr-2 text-slate-400 whitespace-nowrap">
                          {m.provider === 'tavily'
                            ? 'Tavily'
                            : m.provider === 'google_search_grounding'
                              ? 'Search Grounding'
                              : m.provider === 'open_web_api'
                                ? 'OpenAlex/Wiki'
                                : 'Failed'}
                          {m.status === 'fallback' ? ' (fallback)' : ''}
                        </td>
                        <td className="py-1.5 pr-2 text-right font-mono tabular-nums text-slate-300 whitespace-nowrap">
                          {(m.durationMs / 1000).toFixed(2)}s
                        </td>
                        <td className="py-1.5 text-right font-mono tabular-nums text-slate-300">
                          {m.sourceCount}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          <div>
            <p className="font-semibold text-slate-200">
              Retrieved Sources ({evidence.sources.length})
            </p>
            <ul className="mt-1 space-y-1">
              {evidence.sources.slice(0, 6).map((s) => (
                <li key={s.id} className="truncate">
                  <span className="font-mono text-cyan-300 mr-1.5">[#{s.index}]</span>
                  {isSafeExternalHref(s.url) ? (
                    <a
                      href={s.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-slate-300 hover:text-cyan-300 underline"
                    >
                      {s.title}
                    </a>
                  ) : (
                    <span className="text-slate-400" title="Blocked unsafe link">
                      {s.title}
                    </span>
                  )}
                  <span className="text-slate-500 ml-1.5">({s.domain})</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      );
    }
    case 'analysis': {
      const analysis = session.analysis;
      if (!analysis) return null;
      return (
        <div className="space-y-2.5 text-xs text-slate-300">
          <div>
            <p className="font-semibold text-slate-200">Key Insights</p>
            <ul className="mt-1 list-disc list-inside space-y-1 text-slate-400">
              {analysis.importantInsights.slice(0, 4).map((insight, i) => (
                <li key={i}>{insight}</li>
              ))}
            </ul>
          </div>
          {analysis.technicalImplications && analysis.technicalImplications.length > 0 && (
            <div>
              <p className="font-semibold text-slate-200">Technical Implications</p>
              <ul className="mt-1 list-disc list-inside space-y-0.5 text-slate-400">
                {analysis.technicalImplications.slice(0, 2).map((item, i) => (
                  <li key={i}>{item}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      );
    }
    case 'verification': {
      const verification = session.verification;
      if (!verification) return null;
      return (
        <div className="space-y-2.5 text-xs text-slate-300">
          <p className="text-slate-400">{verification.traceabilitySummary}</p>
          <ul className="space-y-1">
            {verification.claimChecks.slice(0, 4).map((c, i) => (
              <li key={i} className="text-slate-400">
                <span className="font-medium text-slate-200">[{c.verdict}]</span> {c.claim}
              </li>
            ))}
          </ul>
          {verification.contradictoryFindings.length > 0 && (
            <p className="text-[11px] text-amber-300">
              Contradictions flagged: {verification.contradictoryFindings.length} (
              {verification.contradictoryFindings
                .slice(0, 2)
                .map((c) => c.topic)
                .join('; ')}
              )
            </p>
          )}
          {verification.urlChecks && verification.urlChecks.length > 0 && (
            <p className="text-[11px] text-slate-400 font-mono tabular-nums">
              URL reachability: {verification.urlChecks.filter((u) => u.accessible).length} /{' '}
              {verification.urlChecks.length} accessible
            </p>
          )}
        </div>
      );
    }
    case 'critic': {
      const critic = session.critic;
      if (!critic) return null;
      return (
        <div className="space-y-2.5 text-xs text-slate-300">
          <p className="text-slate-400">
            {critic.finalQualityAssessment || critic.evidenceQualitySummary}
          </p>
          {critic.reasoningGaps.length > 0 && (
            <div>
              <p className="font-semibold text-slate-200">Identified Gaps</p>
              <ul className="mt-1 list-disc list-inside space-y-0.5 text-slate-400">
                {critic.reasoningGaps.map((g, i) => (
                  <li key={i}>{g}</li>
                ))}
              </ul>
            </div>
          )}
          {critic.improvementSuggestions.length > 0 && (
            <div>
              <p className="font-semibold text-slate-200">Actionable Recommendations</p>
              <ul className="mt-1 list-disc list-inside space-y-0.5 text-slate-400">
                {critic.improvementSuggestions.slice(0, 3).map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      );
    }
    case 'report': {
      const report = session.report;
      if (!report) return null;
      return (
        <div className="space-y-2 text-xs text-slate-300">
          <p className="font-semibold text-slate-200">{report.title}</p>
          <p className="text-slate-400 line-clamp-3">{report.executiveSummary}</p>
        </div>
      );
    }
  }
}

export function LiveAgentDashboard({
  session,
  streamState = 'closed',
  isRefining,
  isRetrying,
  isResuming,
  isRefreshing,
  isCancelling,
  refineError,
  retryError,
  onViewReport,
  onApproveFollowUp,
  onRetryFailedStage,
  onResumeSession,
  onRefreshSession,
  onCancelSession,
  onNewResearch,
}: LiveAgentDashboardProps) {
  const [expandedAgent, setExpandedAgent] = useState<AgentId | null>(null);
  const [expandedErrorAgent, setExpandedErrorAgent] = useState<AgentId | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const isActiveRun =
    session.status === 'RUNNING' ||
    session.status === 'QUEUED' ||
    session.status === 'RETRYING';

  useEffect(() => {
    if (!isActiveRun) return;
    const timer = setInterval(() => setNowMs(Date.now()), 250);
    return () => clearInterval(timer);
  }, [isActiveRun]);

  const completedCount = AGENT_METADATA.filter((m) => {
    const st = session.agents[m.id].status;
    return (
      st === 'COMPLETED' ||
      st === 'COMPLETED_WITH_WARNINGS' ||
      st === 'NEEDS_REVIEW'
    );
  }).length;

  const hasAnyFailedAgent = AGENT_METADATA.some(
    (m) => session.agents[m.id].status === 'FAILED'
  );
  const isHaltedState =
    session.status === 'FAILED' ||
    session.status === 'CANCELLED' ||
    session.status === 'PAUSED' ||
    hasAnyFailedAgent;
  const rawProgressPercent = Math.round((completedCount / AGENT_METADATA.length) * 100);
  const progressPercent = isHaltedState
    ? Math.min(rawProgressPercent, 99)
    : rawProgressPercent;

  const totalDurationMs = AGENT_METADATA.reduce((sum, meta) => {
    const st = session.agents[meta.id];
    if (st.durationMs !== null) return sum + st.durationMs;
    if (st.startedAt && (st.status === 'RUNNING' || st.status === 'RETRYING')) {
      return sum + Math.max(0, nowMs - new Date(st.startedAt).getTime());
    }
    return sum;
  }, 0);

  const sourcesCount = session.evidence?.sources.length ?? 0;
  const activeAgentMeta = AGENT_METADATA.find(
    (m) =>
      session.agents[m.id].status === 'RUNNING' ||
      session.agents[m.id].status === 'RETRYING'
  );
  const currentStageLabel = activeAgentMeta
    ? `${activeAgentMeta.name} (${activeAgentMeta.role})`
    : session.status === 'COMPLETED'
      ? 'Final Report Ready'
      : session.status === 'COMPLETED_WITH_WARNINGS'
        ? 'Completed With Verification Warnings'
        : session.status === 'PAUSED'
          ? 'Paused at Checkpoint'
          : session.status === 'CANCELLED'
            ? 'Cancelled'
            : session.status === 'FAILED'
              ? 'Stage Failed (Checkpoint Preserved)'
              : 'Queued';

  const hasExpiredLease = Boolean(
    isActiveRun &&
      session.leaseExpiresAt &&
      new Date(session.leaseExpiresAt).getTime() + 15000 < nowMs
  );

  const canResume =
    session.status === 'PAUSED' ||
    session.status === 'CANCELLED' ||
    session.status === 'NEEDS_REVIEW' ||
    (session.status === 'FAILED' && completedCount > 0) ||
    hasExpiredLease;

  const canRetryFailed = session.status === 'FAILED';

  const showHumanApprovalBanner =
    (session.status === 'COMPLETED' || session.status === 'COMPLETED_WITH_WARNINGS') &&
    session.currentCycle < 4 &&
    session.critic &&
    (session.critic.completenessAssessment === 'Needs Refinement' ||
      session.critic.followUpQueries.length > 0);

  const handleStepClick = (agentId: AgentId) => {
    if (session.agents[agentId].output) {
      setExpandedAgent(agentId);
    }
    const target = document.getElementById(`agent-card-${agentId}`);
    target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  return (
    <main className="mx-auto max-w-7xl px-4 sm:px-6 py-8 sm:py-10 space-y-7">
      {/* Header Summary */}
      <section className="nexus-panel rounded-xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
          <div className="space-y-2 max-w-4xl">
            <div className="flex flex-wrap items-center gap-2.5 text-xs text-slate-400">
              <SessionStatusIndicator status={session.status} />
              <span aria-hidden="true">·</span>
              <span className="capitalize">{session.depth} depth</span>
              <span aria-hidden="true">·</span>
              <span className="capitalize">{session.mode} mode</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                Cycle {session.currentCycle} of {session.maxCycles}
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                {sourcesCount} {sourcesCount === 1 ? 'source' : 'sources'}
              </span>
              {totalDurationMs > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">
                    {(totalDurationMs / 1000).toFixed(1)}s elapsed
                  </span>
                </>
              )}
              {session.retryCount > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums text-amber-300">
                    {session.retryCount} {session.retryCount === 1 ? 'retry' : 'retries'}
                  </span>
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2.5 text-[11px] text-slate-500 font-mono tabular-nums">
              <span>Run {session.researchRunId.slice(0, 8)}</span>
              <span aria-hidden="true">·</span>
              <span className="font-sans text-slate-300">Active stage: {currentStageLabel}</span>
              {session.lastCheckpoint && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>Checkpoint: {session.lastCheckpoint}</span>
                </>
              )}
              {session.searchProviderUsed && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-sans">
                    Provider:{' '}
                    {session.searchProviderUsed === 'tavily'
                      ? 'Tavily Search'
                      : session.searchProviderUsed === 'open_web_api'
                        ? 'OpenAlex + Wikipedia Live APIs'
                        : session.searchProviderUsed === 'mixed'
                          ? 'Multi-Provider Web Search'
                          : 'Google Search Grounding'}
                  </span>
                </>
              )}
              {isActiveRun && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="inline-flex items-center gap-1.5 font-sans text-cyan-300">
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        streamState === 'reconnecting'
                          ? 'bg-amber-400 animate-pulse'
                          : 'bg-cyan-400 animate-pulse'
                      }`}
                      aria-hidden="true"
                    />
                    <span>
                      {streamState === 'reconnecting'
                        ? 'Reconnecting live stream...'
                        : streamState === 'live'
                          ? 'Live SSE stream active'
                          : 'Connecting telemetry stream...'}
                    </span>
                  </span>
                </>
              )}
            </div>

            <h1
              className="font-display text-xl sm:text-2xl font-semibold text-slate-50 leading-snug"
              style={{ textWrap: 'balance' }}
            >
              {session.question}
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              disabled={isRefreshing}
              onClick={onRefreshSession}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-700/80 bg-[#060913]/80 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800/80 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <RotateCw
                className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>Refresh</span>
            </button>

            {isActiveRun && (
              <button
                type="button"
                disabled={isCancelling}
                onClick={onCancelSession}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-rose-500/50 bg-rose-950/40 px-3.5 py-2 text-xs font-medium text-rose-200 hover:bg-rose-950/70 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Square className="w-3 h-3 fill-current" aria-hidden="true" />
                <span>{isCancelling ? 'Cancelling...' : 'Cancel Run'}</span>
              </button>
            )}

            {canResume && (
              <button
                type="button"
                disabled={isResuming}
                onClick={onResumeSession}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-sky-500/60 bg-sky-600/90 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Play className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{isResuming ? 'Resuming...' : 'Resume Pipeline'}</span>
              </button>
            )}

            {canRetryFailed && (
              <button
                type="button"
                disabled={isRetrying}
                onClick={onRetryFailedStage}
                className="inline-flex min-h-[38px] items-center gap-2 rounded-lg border border-indigo-500/60 bg-indigo-600/90 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${isRetrying ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>{isRetrying ? 'Retrying...' : 'Retry Failed Agent'}</span>
              </button>
            )}

            <button
              type="button"
              onClick={onNewResearch}
              className="min-h-[38px] rounded-lg border border-slate-700/80 bg-[#060913]/80 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800/80 whitespace-nowrap shrink-0"
            >
              New Research
            </button>

            {session.report && (
              <button
                type="button"
                onClick={onViewReport}
                className="inline-flex min-h-[38px] items-center gap-2 rounded-lg bg-gradient-to-r from-violet-600 via-blue-600 to-cyan-600 px-4 py-2 text-xs font-semibold text-white hover:brightness-110 whitespace-nowrap shrink-0"
              >
                <FileText className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Open Final Report</span>
              </button>
            )}
          </div>
        </div>

        {/* Connected 6-Agent Pipeline Stepper */}
        <div className="pt-2 border-t border-slate-800/80 space-y-3">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span className="font-medium text-slate-300">Connected Pipeline Flow</span>
            <span className="font-mono tabular-nums">
              {completedCount} / {AGENT_METADATA.length} stages completed ({progressPercent}%)
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            {AGENT_METADATA.map((meta, idx) => {
              const st = session.agents[meta.id];
              const displayStatus: AgentStatus =
                (st.status === 'QUEUED' || st.status === 'PENDING') &&
                (session.status === 'FAILED' || session.status === 'CANCELLED')
                  ? 'SKIPPED'
                  : st.status;
              const Icon = AGENT_ICONS[meta.id];
              const nodeStyle = getStepNodeStyle(displayStatus);
              const isLast = idx === AGENT_METADATA.length - 1;
              return (
                <div key={meta.id} className="relative flex items-center">
                  <button
                    type="button"
                    onClick={() => handleStepClick(meta.id)}
                    className="w-full rounded-lg border border-slate-800/90 bg-[#060A15]/85 p-3 text-left transition-colors hover:border-slate-700 focus-visible:outline-2 focus-visible:outline-cyan-400"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`inline-flex h-7 w-7 items-center justify-center rounded-md border ${nodeStyle.ring}`}
                      >
                        <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                      </span>
                      <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                        {formatDuration(st.durationMs, st.startedAt, nowMs)}
                      </span>
                    </div>
                    <p className={`mt-2 text-xs font-semibold truncate ${nodeStyle.text}`}>
                      {meta.order}. {meta.name.replace(' Agent', '')}
                    </p>
                    <p className="mt-0.5 text-[11px] text-slate-400 truncate">
                      {displayStatus.replace(/_/g, ' ')}
                    </p>
                  </button>

                  {!isLast && (
                    <span
                      aria-hidden="true"
                      className={`hidden lg:block absolute -right-3 top-1/2 h-0.5 w-3 -translate-y-1/2 ${nodeStyle.connector}`}
                    />
                  )}
                </div>
              );
            })}
          </div>

          <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800/90">
            <div
              className={`h-full transition-all duration-300 ${
                session.status === 'FAILED'
                  ? 'bg-rose-500'
                  : session.status === 'COMPLETED'
                    ? 'bg-emerald-500'
                    : session.status === 'COMPLETED_WITH_WARNINGS'
                      ? 'bg-amber-500'
                      : 'bg-gradient-to-r from-blue-500 via-cyan-400 to-violet-500'
              }`}
              style={{ width: `${progressPercent}%` }}
            />
          </div>
        </div>

        {(session.status === 'FAILED' || session.status === 'PAUSED') &&
          (session.errorMessage || retryError) && (
            <div
              role="alert"
              className={`rounded-lg border p-3.5 text-xs flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 ${
                session.status === 'PAUSED'
                  ? 'border-sky-500/40 bg-sky-950/30 text-sky-200'
                  : 'border-rose-500/40 bg-rose-950/30 text-rose-200'
              }`}
            >
              <div className="flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{retryError || session.errorMessage}</span>
              </div>
              <button
                type="button"
                disabled={isResuming || isRetrying}
                onClick={session.status === 'PAUSED' ? onResumeSession : onRetryFailedStage}
                className="inline-flex items-center gap-1.5 rounded-md border border-current/30 bg-slate-900/50 px-3 py-1.5 text-xs font-medium hover:bg-slate-900/80 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <RefreshCw
                  className={`w-3 h-3 ${isResuming || isRetrying ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>
                  {session.status === 'PAUSED' ? 'Resume From Checkpoint' : 'Retry Failed Agent'}
                </span>
              </button>
            </div>
          )}
      </section>

      {/* Human-in-the-loop Follow-Up Approval Banner */}
      {showHumanApprovalBanner && (
        <section className="rounded-xl border border-amber-500/35 bg-amber-950/20 p-5 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div className="space-y-1 max-w-3xl">
            <h2 className="text-sm font-semibold text-amber-200">
              Optional Follow-Up Research Cycle Available
            </h2>
            <p className="text-xs text-amber-100/80 leading-relaxed">
              {session.critic?.reasoningGaps[0] ||
                'Critic Agent identified follow-up queries that could strengthen source coverage.'}{' '}
              Human approval is required before launching an additional cycle beyond the automated
              budget.
            </p>
            {refineError && <p className="text-xs text-rose-300 pt-1">{refineError}</p>}
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              disabled={isRefining}
              onClick={() => onApproveFollowUp(session.critic?.followUpQueries)}
              className="inline-flex items-center gap-2 rounded-lg bg-amber-600 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${isRefining ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>{isRefining ? 'Starting Cycle...' : 'Approve Follow-Up Cycle'}</span>
            </button>
          </div>
        </section>
      )}

      {/* Six-Agent Execution Grid */}
      <section className="grid grid-cols-1 md:grid-cols-2 gap-5">
        {AGENT_METADATA.map((meta) => {
          const state = session.agents[meta.id];
          const displayStatus: AgentStatus =
            (state.status === 'QUEUED' || state.status === 'PENDING') &&
            (session.status === 'FAILED' || session.status === 'CANCELLED')
              ? 'SKIPPED'
              : state.status;
          const displayTask =
            displayStatus === 'SKIPPED'
              ? 'Skipped because an upstream stage halted before completion'
              : state.currentTask;
          const isExpanded = expandedAgent === meta.id;
          const isErrorExpanded = expandedErrorAgent === meta.id;
          const hasOutput = Boolean(state.output);
          const Icon = AGENT_ICONS[meta.id];
          const processedSummary = getAgentProcessedSummary(meta.id, session);

          return (
            <article
              key={meta.id}
              id={`agent-card-${meta.id}`}
              className={`rounded-xl border p-5 flex flex-col justify-between gap-4 transition-colors ${getAgentCardStyle(
                displayStatus
              )}`}
            >
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <span className="mt-0.5 inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-800 bg-[#060913] text-cyan-300 shrink-0">
                      <Icon className="w-4 h-4" aria-hidden="true" />
                    </span>
                    <div>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                        <span className="font-mono text-cyan-300 tabular-nums">
                          0{meta.order}.
                        </span>
                        <span>{meta.role}</span>
                        {state.cycle > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums">Cycle {state.cycle}</span>
                          </>
                        )}
                        {state.retryCount > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums text-amber-300">
                              {state.retryCount} {state.retryCount === 1 ? 'retry' : 'retries'}
                            </span>
                          </>
                        )}
                      </div>
                      <h2 className="mt-0.5 font-display text-base font-semibold text-slate-100">
                        {meta.name}
                      </h2>
                    </div>
                  </div>

                  <AgentStatusIndicator status={displayStatus} />
                </div>

                {/* Progress Bar */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-3 text-xs">
                    <span className="text-slate-300 truncate">{displayTask}</span>
                    <div className="flex items-center gap-2.5 shrink-0 font-mono text-slate-400 tabular-nums">
                      <span>{state.progress}%</span>
                      <span>{formatDuration(state.durationMs, state.startedAt, nowMs)}</span>
                    </div>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800/90">
                    <div
                      className={`h-full transition-all duration-300 ${
                        displayStatus === 'FAILED'
                          ? 'bg-rose-500'
                          : state.status === 'NEEDS_REVIEW' ||
                              state.status === 'COMPLETED_WITH_WARNINGS'
                            ? 'bg-amber-500'
                            : state.status === 'COMPLETED'
                              ? 'bg-emerald-500'
                              : state.status === 'RUNNING' || state.status === 'RETRYING'
                                ? 'bg-gradient-to-r from-blue-500 to-cyan-400'
                                : state.status === 'PAUSED'
                                  ? 'bg-sky-500'
                                  : 'bg-slate-700'
                      }`}
                      style={{ width: `${state.progress}%` }}
                    />
                  </div>
                </div>

                {(processedSummary || state.lastCheckpoint) && (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                    {processedSummary ? (
                      <span className="font-mono text-slate-300 tabular-nums">
                        Processed: {processedSummary}
                      </span>
                    ) : (
                      <span />
                    )}
                    {state.lastCheckpoint && (
                      <span className="font-mono text-slate-500 truncate">
                        Checkpoint: {state.lastCheckpoint}
                      </span>
                    )}
                  </div>
                )}

                {state.error && (
                  <div className="text-xs text-rose-300 bg-rose-950/30 border border-rose-500/30 rounded-lg px-3 py-2.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-rose-200">
                        {formatErrorCategory(state.errorCategory)}
                      </span>
                      <div className="flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedErrorAgent(isErrorExpanded ? null : meta.id)
                          }
                          className="text-[11px] font-medium text-rose-200 hover:text-white underline"
                        >
                          {isErrorExpanded ? 'Hide Details' : 'Error Details'}
                        </button>
                        {session.status === 'FAILED' && (
                          <button
                            type="button"
                            disabled={isRetrying}
                            onClick={onRetryFailedStage}
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-rose-200 hover:text-white underline disabled:opacity-50"
                          >
                            <RefreshCw
                              className={`w-3 h-3 ${isRetrying ? 'animate-spin' : ''}`}
                              aria-hidden="true"
                            />
                            <span>Retry</span>
                          </button>
                        )}
                      </div>
                    </div>
                    {isErrorExpanded ? (
                      <p className="font-mono text-[11px] text-rose-200/90 break-words">
                        {state.error}
                      </p>
                    ) : (
                      <p className="line-clamp-2">{state.error}</p>
                    )}
                  </div>
                )}
              </div>

              {hasOutput && (
                <div className="pt-2 border-t border-slate-800/80">
                  <button
                    type="button"
                    onClick={() => setExpandedAgent(isExpanded ? null : meta.id)}
                    aria-expanded={isExpanded}
                    className="flex w-full items-center justify-between text-xs font-medium text-cyan-300 hover:text-cyan-200"
                  >
                    <span>{isExpanded ? 'Hide Agent Output' : 'Inspect Structured Output'}</span>
                    {isExpanded ? (
                      <ChevronUp className="w-4 h-4" aria-hidden="true" />
                    ) : (
                      <ChevronDown className="w-4 h-4" aria-hidden="true" />
                    )}
                  </button>

                  {isExpanded && (
                    <div className="mt-3 pt-3 border-t border-slate-800/60">
                      {renderAgentOutputPreview(meta.id, session)}
                    </div>
                  )}
                </div>
              )}
            </article>
          );
        })}
      </section>
    </main>
  );
}
