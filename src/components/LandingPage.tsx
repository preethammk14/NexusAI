import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BarChart3,
  CheckCircle2,
  Compass,
  Database,
  FileText,
  GitCompareArrows,
  Globe,
  Layers,
  Lock,
  Mic,
  Search,
  Scale,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { NexusLogo } from './NexusLogo';
import { SessionStatusIndicator } from './StatusBadge';
import {
  AGENT_METADATA,
  type AgentId,
  type ResearchSession,
  type SystemHealthStatus,
} from '../types/research';

interface LandingPageProps {
  sessions: ResearchSession[];
  health: SystemHealthStatus | null;
  isLoading?: boolean;
  onStartResearch: () => void;
  onLaunchPrompt: (prompt: string) => void;
  onOpenSession: (session: ResearchSession) => void;
  onOpenHistory: () => void;
  onOpenSettings?: () => void;
}

const AGENT_ICONS: Record<AgentId, typeof Compass> = {
  planner: Compass,
  research: Globe,
  analysis: GitCompareArrows,
  verification: ShieldCheck,
  critic: Scale,
  report: FileText,
};

const WORKFLOW_CONTRACTS: Record<
  AgentId,
  { input: string; output: string; guarantee: string }
> = {
  planner: {
    input: 'User research question, depth budget, and analytical mode',
    output: 'Objective, scoped subtasks, and bounded search queries',
    guarantee: 'Caps query count per cycle (2 Quick / 3 Standard / 4 Deep)',
  },
  research: {
    input: 'Targeted search queries from Planner or Critic follow-up pass',
    output: 'Deduplicated public URLs, snippets, extracted facts, and request timings',
    guarantee: 'Bounded concurrency with Tavily, Search Grounding, and OpenAlex/Wiki fallbacks',
  },
  analysis: {
    input: 'Normalized SourceDocuments and extracted empirical facts',
    output: 'Cross-source comparisons, consensus vs. divergence, and evidence-interpretation split',
    guarantee: 'Separates directly observed evidence from analytical interpretation',
  },
  verification: {
    input: 'Key claims and insights mapped against retrieved source snippets',
    output: 'Audited claim verdicts, contradictory positions, and URL traceability',
    guarantee: 'Flags unsupported claims rather than inventing external verification',
  },
  critic: {
    input: 'Full plan, evidence corpus, analysis, and verification audit',
    output: 'Completeness verdict, reasoning gaps, and optional follow-up queries',
    guarantee: 'Enforces bounded cycle ceiling to prevent endless loops',
  },
  report: {
    input: 'Approved multi-cycle evidence, verification audit, and critic review',
    output: 'Structured report with gaps, recommendations, clickable citations, and MD/PDF export',
    guarantee: 'Every citation index maps strictly to a retrieved public URL',
  },
};

const DEMO_PROMPTS = [
  {
    category: 'Compact Prompt · Energy & Hardware',
    question:
      'Compare LFP vs. sodium-ion utility grid battery storage economics and safety standards in 2026.',
  },
  {
    category: 'Standard Comparative · Enterprise AI',
    question:
      'How are open-weight reasoning LLMs comparing against proprietary frontier models on coding, latency, and enterprise TCO in 2025–2026?',
  },
  {
    category: 'Extended Multi-Part · Lakehouse Architecture',
    question:
      'Evaluate transitioning enterprise data platforms to open lakehouse architectures in 2026:\n1) Compare Apache Iceberg vs. Delta Lake on metadata scalability and multi-engine ACID isolation.\n2) Quantify compute-storage latency impact for BI vs. ML pipelines.\n3) Identify EU AI Act lineage compliance gaps and engineering break-even timelines.',
  },
];

function formatShortDate(iso: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function LandingPage({
  sessions,
  health,
  isLoading = false,
  onStartResearch,
  onLaunchPrompt,
  onOpenSession,
  onOpenHistory,
  onOpenSettings,
}: LandingPageProps) {
  const [selectedAgentId, setSelectedAgentId] = useState<AgentId>('planner');
  const selectedAgent =
    AGENT_METADATA.find((a) => a.id === selectedAgentId) ?? AGENT_METADATA[0];
  const selectedContract = WORKFLOW_CONTRACTS[selectedAgent.id];
  const SelectedIcon = AGENT_ICONS[selectedAgent.id];

  const stats = useMemo(() => {
    const total = sessions.length;
    const cleanCompleted = sessions.filter((s) => s.status === 'COMPLETED').length;
    const completedWithWarnings = sessions.filter(
      (s) => s.status === 'COMPLETED_WITH_WARNINGS'
    ).length;
    const completedTotal = cleanCompleted + completedWithWarnings;
    const activeCount = sessions.filter(
      (s) => s.status === 'RUNNING' || s.status === 'QUEUED' || s.status === 'RETRYING'
    ).length;
    const failedOrInterrupted = sessions.filter(
      (s) => s.status === 'FAILED' || s.status === 'PAUSED' || s.status === 'CANCELLED'
    ).length;

    let totalSources = 0;
    let totalClaims = 0;
    let verifiedClaims = 0;
    let partialClaims = 0;
    let reviewOrContradictedClaims = 0;
    let reportsReady = 0;

    for (const s of sessions) {
      totalSources += s.evidence?.sources.length ?? 0;
      if (s.report) reportsReady += 1;
      const checks = s.verification?.claimChecks ?? [];
      totalClaims += checks.length;
      for (const c of checks) {
        if (c.verdict === 'Verified' || c.verdict === 'Supported') {
          verifiedClaims += 1;
        } else if (c.verdict === 'Partially Verified' || c.verdict === 'Partially Supported') {
          partialClaims += 1;
        } else {
          reviewOrContradictedClaims += 1;
        }
      }
    }

    const completionRate = total > 0 ? Math.round((completedTotal / total) * 100) : 0;

    return {
      total,
      cleanCompleted,
      completedWithWarnings,
      completedTotal,
      activeCount,
      failedOrInterrupted,
      totalSources,
      totalClaims,
      verifiedClaims,
      partialClaims,
      reviewOrContradictedClaims,
      reportsReady,
      completionRate,
    };
  }, [sessions]);

  const recentSessions = useMemo(() => sessions.slice(0, 5), [sessions]);

  return (
    <main className="mx-auto max-w-7xl px-4 sm:px-6 py-8 sm:py-12 space-y-14">
      {/* 1. Welcome Command Center Hero */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-stretch">
        <div className="lg:col-span-7 flex flex-col justify-center space-y-5">
          <div className="inline-flex items-center gap-3">
            <NexusLogo size="md" />
            <p className="text-xs sm:text-sm font-medium text-cyan-300 tracking-wide">
              NexusAI · Autonomous Multi-Agent Research Platform
            </p>
          </div>

          <h1
            className="font-display text-3xl sm:text-5xl font-bold tracking-tight text-slate-50 leading-[1.1]"
            style={{ textWrap: 'balance' }}
          >
            Research Smarter. Verify Every Claim. Export With Sources.
          </h1>

          <p className="max-w-2xl text-sm sm:text-base leading-relaxed text-slate-300">
            NexusAI orchestrates six specialized agents that decompose quick questions or
            multi-part briefs, retrieve live public sources, audit claims against primary URLs,
            critique evidence gaps, and compile structured research reports.
          </p>

          <div className="flex flex-wrap items-center gap-3.5 pt-1">
            <button
              type="button"
              onClick={onStartResearch}
              className="inline-flex min-h-[42px] items-center gap-2 rounded-lg bg-gradient-to-r from-violet-600 via-blue-600 to-cyan-600 px-6 py-2.5 text-sm font-semibold text-white shadow-sm shadow-blue-950/60 transition-all duration-150 hover:brightness-110 active:scale-[0.99] whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-400"
            >
              <span>Start New Research</span>
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={onOpenHistory}
              className="inline-flex min-h-[42px] items-center gap-2 rounded-lg border border-slate-700/80 bg-[#0B1120]/80 px-5 py-2.5 text-sm font-medium text-slate-200 transition-colors duration-150 hover:border-slate-500 hover:bg-slate-800/80 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-400"
            >
              <span>Browse Past Reports</span>
            </button>

            {onOpenSettings && (
              <button
                type="button"
                onClick={onOpenSettings}
                className="inline-flex min-h-[42px] items-center gap-2 rounded-lg border border-slate-800 bg-transparent px-4 py-2.5 text-sm font-medium text-slate-300 transition-colors duration-150 hover:border-slate-700 hover:text-white whitespace-nowrap shrink-0"
              >
                <span>System &amp; Settings</span>
              </button>
            )}
          </div>

          <div className="pt-3 border-t border-slate-800/80 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-slate-400">
            <span>Six-Agent Pipeline</span>
            <span aria-hidden="true">·</span>
            <span>Real-Time SSE Telemetry</span>
            <span aria-hidden="true">·</span>
            <span>
              {health?.persistenceBackend === 'postgres' ? 'Neon PostgreSQL Persistence' : 'Durable Checkpoints'}
            </span>
            <span aria-hidden="true">·</span>
            <span>Markdown &amp; PDF Export</span>
          </div>
        </div>

        <div className="lg:col-span-5 flex">
          <div className="relative w-full min-h-[260px] lg:min-h-[320px] overflow-hidden rounded-xl border border-slate-800/90 bg-gradient-to-br from-[#0B1222] via-[#0F172A] to-[#08101E]">
            <img
              src="/src/assets/images/hero_research_intelligence_1795841499639.jpg"
              alt="Architectural network representing NexusAI multi-agent synthesis"
              referrerPolicy="no-referrer"
              className="h-full w-full object-cover opacity-85"
              onError={(e) => {
                e.currentTarget.style.display = 'none';
              }}
            />
            <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#050811] via-[#050811]/35 to-transparent" />
            <div className="absolute inset-x-0 bottom-0 p-5 sm:p-6 space-y-2">
              <div className="flex items-center gap-2 text-xs font-medium text-cyan-300">
                <Layers className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Typed Agent-to-Agent Verification</span>
              </div>
              <p className="text-xs sm:text-sm text-slate-100 leading-relaxed">
                Every report claim links directly to retrieved public URLs, verification verdicts,
                and explicit contradiction tracking.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* 2. Research Statistics & Analytics Cards */}
      <section aria-label="Research analytics summary" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {isLoading ? (
          Array.from({ length: 4 }).map((_, idx) => (
            <div
              key={idx}
              className="nexus-panel rounded-xl p-5 space-y-3 animate-pulse"
              aria-hidden="true"
            >
              <div className="h-3.5 w-28 rounded bg-slate-800" />
              <div className="h-8 w-20 rounded bg-slate-800" />
              <div className="h-3 w-36 rounded bg-slate-800/80" />
            </div>
          ))
        ) : (
          <>
            <div className="nexus-panel rounded-xl p-5 space-y-2">
              <div className="flex items-center justify-between text-xs font-medium text-slate-400">
                <span>Total Research Sessions</span>
                <Database className="w-4 h-4 text-blue-400" aria-hidden="true" />
              </div>
              <p className="font-mono text-2xl sm:text-3xl font-semibold text-slate-50 tabular-nums">
                {stats.total}
              </p>
              <p className="text-xs text-slate-400 font-mono tabular-nums">
                {stats.activeCount} active · {stats.reportsReady} reports ready
              </p>
            </div>

            <div className="nexus-panel rounded-xl p-5 space-y-2">
              <div className="flex items-center justify-between text-xs font-medium text-slate-400">
                <span>Completed Tasks</span>
                <CheckCircle2 className="w-4 h-4 text-emerald-400" aria-hidden="true" />
              </div>
              <p className="font-mono text-2xl sm:text-3xl font-semibold text-slate-50 tabular-nums">
                {stats.completedTotal}
              </p>
              <p className="text-xs text-slate-400 font-mono tabular-nums">
                {stats.total > 0 ? `${stats.completionRate}% completion rate` : 'No completed runs yet'}
              </p>
            </div>

            <div className="nexus-panel rounded-xl p-5 space-y-2">
              <div className="flex items-center justify-between text-xs font-medium text-slate-400">
                <span>Sources &amp; Verified Claims</span>
                <ShieldCheck className="w-4 h-4 text-cyan-400" aria-hidden="true" />
              </div>
              <p className="font-mono text-2xl sm:text-3xl font-semibold text-slate-50 tabular-nums">
                {stats.totalSources}
              </p>
              <p className="text-xs text-slate-400 font-mono tabular-nums">
                {stats.verifiedClaims} / {stats.totalClaims} claims verified
              </p>
            </div>

            <div className="nexus-panel rounded-xl p-5 space-y-2">
              <div className="flex items-center justify-between text-xs font-medium text-slate-400">
                <span>Success &amp; Warning Signals</span>
                <AlertTriangle className="w-4 h-4 text-amber-400" aria-hidden="true" />
              </div>
              <p className="font-mono text-2xl sm:text-3xl font-semibold text-slate-50 tabular-nums">
                {stats.cleanCompleted}
                <span className="text-base font-normal text-slate-400"> clean</span>
              </p>
              <p className="text-xs text-slate-400 font-mono tabular-nums">
                {stats.completedWithWarnings} warnings · {stats.failedOrInterrupted} halted
              </p>
            </div>
          </>
        )}
      </section>

      {/* 3. Real Analytics Distribution & Recent Activity / Quick Report Access */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Verification & Outcome Analytics Chart */}
        <div className="lg:col-span-5 nexus-panel rounded-xl p-5 sm:p-6 space-y-5">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-100">
                Verification &amp; Pipeline Outcomes
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Live breakdown computed from stored session telemetry
              </p>
            </div>
            <BarChart3 className="w-4 h-4 text-indigo-400 shrink-0" aria-hidden="true" />
          </div>

          {stats.total === 0 ? (
            <div className="rounded-lg border border-slate-800/80 bg-[#070B16]/70 p-6 text-center space-y-3">
              <Search className="w-6 h-6 text-slate-500 mx-auto" aria-hidden="true" />
              <p className="text-sm font-medium text-slate-200">No session telemetry recorded yet</p>
              <p className="text-xs text-slate-400">
                Run your first research task to visualize verification accuracy, source coverage,
                and completion signals here.
              </p>
            </div>
          ) : (
            <div className="space-y-5">
              {/* Session Outcome Distribution Bar */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs text-slate-300">
                  <span>Session Outcomes</span>
                  <span className="font-mono tabular-nums text-slate-400">
                    {stats.total} total
                  </span>
                </div>
                <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-slate-800/90">
                  {stats.cleanCompleted > 0 && (
                    <div
                      className="bg-emerald-500 transition-all duration-300"
                      style={{ width: `${(stats.cleanCompleted / stats.total) * 100}%` }}
                      title={`Clean Completed: ${stats.cleanCompleted}`}
                    />
                  )}
                  {stats.completedWithWarnings > 0 && (
                    <div
                      className="bg-amber-500 transition-all duration-300"
                      style={{ width: `${(stats.completedWithWarnings / stats.total) * 100}%` }}
                      title={`Completed with Warnings: ${stats.completedWithWarnings}`}
                    />
                  )}
                  {stats.activeCount > 0 && (
                    <div
                      className="bg-cyan-500 transition-all duration-300"
                      style={{ width: `${(stats.activeCount / stats.total) * 100}%` }}
                      title={`Active / Running: ${stats.activeCount}`}
                    />
                  )}
                  {stats.failedOrInterrupted > 0 && (
                    <div
                      className="bg-rose-500 transition-all duration-300"
                      style={{ width: `${(stats.failedOrInterrupted / stats.total) * 100}%` }}
                      title={`Failed / Halted: ${stats.failedOrInterrupted}`}
                    />
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2 pt-1 text-xs">
                  <div className="flex items-center justify-between rounded-lg bg-[#070B16]/75 px-3 py-2 border border-slate-800/70">
                    <span className="inline-flex items-center gap-1.5 text-emerald-300">
                      <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Completed</span>
                    </span>
                    <span className="font-mono tabular-nums text-slate-200">{stats.cleanCompleted}</span>
                  </div>
                  <div className="flex items-center justify-between rounded-lg bg-[#070B16]/75 px-3 py-2 border border-slate-800/70">
                    <span className="inline-flex items-center gap-1.5 text-amber-300">
                      <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Warnings</span>
                    </span>
                    <span className="font-mono tabular-nums text-slate-200">
                      {stats.completedWithWarnings}
                    </span>
                  </div>
                  <div className="flex items-center justify-between rounded-lg bg-[#070B16]/75 px-3 py-2 border border-slate-800/70">
                    <span className="inline-flex items-center gap-1.5 text-cyan-300">
                      <Layers className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Active</span>
                    </span>
                    <span className="font-mono tabular-nums text-slate-200">{stats.activeCount}</span>
                  </div>
                  <div className="flex items-center justify-between rounded-lg bg-[#070B16]/75 px-3 py-2 border border-slate-800/70">
                    <span className="inline-flex items-center gap-1.5 text-rose-300">
                      <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Halted</span>
                    </span>
                    <span className="font-mono tabular-nums text-slate-200">
                      {stats.failedOrInterrupted}
                    </span>
                  </div>
                </div>
              </div>

              {/* Claim Audit Breakdown */}
              <div className="pt-4 border-t border-slate-800/80 space-y-2.5">
                <div className="flex items-center justify-between text-xs text-slate-300">
                  <span>Audited Claim Verdicts</span>
                  <span className="font-mono tabular-nums text-slate-400">
                    {stats.totalClaims} claims
                  </span>
                </div>
                {stats.totalClaims === 0 ? (
                  <p className="text-xs text-slate-500">
                    Claim verification tallies will populate after Verification Agent completes a run.
                  </p>
                ) : (
                  <div className="space-y-2 text-xs">
                    {[
                      {
                        label: 'Verified',
                        count: stats.verifiedClaims,
                        barClass: 'bg-emerald-500',
                        textClass: 'text-emerald-300',
                      },
                      {
                        label: 'Partially Verified',
                        count: stats.partialClaims,
                        barClass: 'bg-sky-500',
                        textClass: 'text-sky-300',
                      },
                      {
                        label: 'Needs Review / Contradicted',
                        count: stats.reviewOrContradictedClaims,
                        barClass: 'bg-amber-500',
                        textClass: 'text-amber-300',
                      },
                    ].map((row) => (
                      <div key={row.label} className="space-y-1">
                        <div className="flex items-center justify-between">
                          <span className={row.textClass}>{row.label}</span>
                          <span className="font-mono tabular-nums text-slate-300">{row.count}</span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                          <div
                            className={`h-full ${row.barClass} transition-all duration-300`}
                            style={{
                              width: `${Math.round((row.count / Math.max(1, stats.totalClaims)) * 100)}%`,
                            }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Recent Research Activity & Quick Report Access */}
        <div className="lg:col-span-7 nexus-panel rounded-xl p-5 sm:p-6 space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-100">
                Recent Research Activity
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Jump directly into generated reports or active pipeline checkpoints
              </p>
            </div>
            <button
              type="button"
              onClick={onOpenHistory}
              className="text-xs font-medium text-cyan-300 hover:text-cyan-200 whitespace-nowrap shrink-0"
            >
              View All History
            </button>
          </div>

          {isLoading ? (
            <div className="space-y-3 border-t border-slate-800/80 pt-4 animate-pulse" aria-hidden="true">
              {Array.from({ length: 3 }).map((_, idx) => (
                <div key={idx} className="h-16 rounded-lg bg-slate-800/60" />
              ))}
            </div>
          ) : recentSessions.length === 0 ? (
            <div className="rounded-lg border border-slate-800/80 bg-[#070B16]/70 p-8 text-center space-y-3">
              <FileText className="w-6 h-6 text-slate-500 mx-auto" aria-hidden="true" />
              <p className="text-sm font-medium text-slate-200">No saved research reports yet</p>
              <p className="text-xs text-slate-400 max-w-md mx-auto">
                Start a research investigation in the Workspace or pick one of the curated prompts
                below.
              </p>
              <button
                type="button"
                onClick={onStartResearch}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 transition-colors"
              >
                <span>Open Research Workspace</span>
                <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          ) : (
            <ul className="divide-y divide-slate-800/80 border-t border-slate-800/80">
              {recentSessions.map((session) => (
                <li key={session.id} className="py-3.5 first:pt-3.5 last:pb-0">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <button
                        type="button"
                        onClick={() => onOpenSession(session)}
                        className="text-left text-sm font-medium text-slate-100 hover:text-cyan-300 transition-colors line-clamp-1"
                      >
                        {session.report?.title || session.question}
                      </button>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                        <SessionStatusIndicator status={session.status} />
                        <span aria-hidden="true">·</span>
                        <span className="capitalize">{session.depth}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          {session.evidence?.sources.length ?? 0} sources
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">{formatShortDate(session.createdAt)}</span>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => onOpenSession(session)}
                      className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                        session.report
                          ? 'border border-cyan-500/40 bg-cyan-950/35 text-cyan-200 hover:bg-cyan-900/45'
                          : 'border border-slate-700 bg-slate-900/80 text-slate-200 hover:bg-slate-800'
                      }`}
                    >
                      <span>{session.report ? 'Open Report' : 'Inspect Pipeline'}</span>
                      <ArrowRight className="w-3 h-3" aria-hidden="true" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      {/* 4. Interactive Six-Agent Architecture */}
      <section className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
          <div className="max-w-2xl space-y-1.5">
            <h2
              className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-slate-100"
              style={{ textWrap: 'balance' }}
            >
              Six Collaborating Agents, Inspected Stage by Stage
            </h2>
            <p className="text-sm text-slate-400">
              Select any stage in the pipeline to review its typed input contract, structured
              output, and verification safeguard.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          {AGENT_METADATA.map((agent) => {
            const active = agent.id === selectedAgentId;
            const Icon = AGENT_ICONS[agent.id];
            return (
              <button
                key={agent.id}
                type="button"
                onClick={() => setSelectedAgentId(agent.id)}
                className={`rounded-xl border p-4 text-left transition-all duration-150 focus-visible:outline-2 focus-visible:outline-cyan-400 ${
                  active
                    ? 'border-indigo-400/80 bg-indigo-950/50 text-slate-50 shadow-sm shadow-indigo-950/40'
                    : 'border-slate-800/90 bg-[#0B1120]/80 text-slate-300 hover:border-slate-700 hover:text-white'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-mono text-xs text-cyan-300 tabular-nums">0{agent.order}.</span>
                  <Icon
                    className={`w-4 h-4 ${active ? 'text-cyan-300' : 'text-slate-500'}`}
                    aria-hidden="true"
                  />
                </div>
                <div className="mt-2 font-display text-sm font-semibold leading-snug">
                  {agent.name}
                </div>
                <div className="mt-1 text-[11px] text-slate-400 line-clamp-2">{agent.role}</div>
              </button>
            );
          })}
        </div>

        <div className="nexus-panel rounded-xl p-6 sm:p-7 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-5 space-y-2">
            <div className="inline-flex items-center gap-2 text-xs text-cyan-300 font-mono tabular-nums">
              <SelectedIcon className="w-4 h-4" aria-hidden="true" />
              <span>
                Stage 0{selectedAgent.order} · {selectedAgent.role}
              </span>
            </div>
            <h3 className="font-display text-xl font-semibold text-slate-50">
              {selectedAgent.name}
            </h3>
            <p className="text-sm leading-relaxed text-slate-300">{selectedAgent.description}</p>
          </div>

          <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-3 gap-5 border-t lg:border-t-0 lg:border-l border-slate-800/80 pt-4 lg:pt-0 lg:pl-6 text-xs">
            <div className="space-y-1.5">
              <p className="font-semibold text-slate-200">Structured Input</p>
              <p className="text-slate-400 leading-relaxed">{selectedContract.input}</p>
            </div>
            <div className="space-y-1.5">
              <p className="font-semibold text-slate-200">Structured Output</p>
              <p className="text-slate-400 leading-relaxed">{selectedContract.output}</p>
            </div>
            <div className="space-y-1.5">
              <p className="font-semibold text-slate-200">Reliability Safeguard</p>
              <p className="text-slate-300 leading-relaxed">{selectedContract.guarantee}</p>
            </div>
          </div>
        </div>
      </section>

      {/* 5. Curated Research Launch Prompts & Guarantees */}
      <section className="space-y-6">
        <div className="space-y-1">
          <h2 className="font-display text-2xl font-semibold tracking-tight text-slate-100">
            Suggested Research Investigations
          </h2>
          <p className="text-sm text-slate-400">
            Load any structured question into the Workspace, adjust depth or constraints, and watch
            all six agents execute live.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          {DEMO_PROMPTS.map((demo, idx) => (
            <article
              key={idx}
              className="nexus-panel rounded-xl p-5 flex flex-col justify-between gap-4 transition-colors duration-150 hover:border-slate-700"
            >
              <div className="space-y-2">
                <p className="text-xs font-medium text-cyan-300">{demo.category}</p>
                <p className="text-sm text-slate-200 leading-relaxed">{demo.question}</p>
              </div>
              <button
                type="button"
                onClick={() => onLaunchPrompt(demo.question)}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-indigo-300 hover:text-cyan-300 transition-colors self-start"
              >
                <span>Open in Workspace</span>
                <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </article>
          ))}
        </div>

        <div className="nexus-panel rounded-xl p-5 sm:p-6 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5 text-xs">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 font-semibold text-slate-200">
              <Lock className="w-4 h-4 text-blue-400 shrink-0" aria-hidden="true" />
              <span>Server-Side Secrets</span>
            </div>
            <p className="text-slate-400 leading-relaxed">
              API credentials remain isolated on the backend and are never exposed in client bundles.
            </p>
          </div>
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 font-semibold text-slate-200">
              <Mic className="w-4 h-4 text-indigo-400 shrink-0" aria-hidden="true" />
              <span>Local Voice Input</span>
            </div>
            <p className="text-slate-400 leading-relaxed">
              Browser speech recognition runs locally on click with English, Hindi, and Kannada
              language selection.
            </p>
          </div>
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 font-semibold text-slate-200">
              <Search className="w-4 h-4 text-cyan-400 shrink-0" aria-hidden="true" />
              <span>Live Public Retrieval</span>
            </div>
            <p className="text-slate-400 leading-relaxed">
              Combines Tavily Search, Google Grounding, and OpenAlex/Wikipedia with SSRF and DNS
              protections.
            </p>
          </div>
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 font-semibold text-slate-200">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" aria-hidden="true" />
              <span>Source-Linked Audit</span>
            </div>
            <p className="text-slate-400 leading-relaxed">
              Every claim check and final citation maps strictly to verified, deduplicated retrieved
              sources.
            </p>
          </div>
        </div>
      </section>
    </main>
  );
}
