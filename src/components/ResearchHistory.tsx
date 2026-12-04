import { useMemo, useState } from 'react';
import { FileText, Play, RefreshCw, Search, Trash2 } from 'lucide-react';
import { SessionStatusIndicator } from './StatusBadge';
import { AGENT_METADATA, type ResearchDepth, type ResearchSession } from '../types/research';

type StatusFilter = 'all' | 'completed' | 'warnings' | 'active' | 'halted';

interface ResearchHistoryProps {
  sessions: ResearchSession[];
  isLoading?: boolean;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  onOpenSession: (session: ResearchSession) => void;
  onResumeSession: (sessionId: string) => Promise<void>;
  onRetrySession: (sessionId: string) => Promise<void>;
  onDeleteSession: (sessionId: string) => Promise<void>;
  onStartResearch: () => void;
}

function countCompletedAgents(session: ResearchSession): number {
  return AGENT_METADATA.filter((meta) => {
    const st = session.agents[meta.id]?.status;
    return st === 'COMPLETED' || st === 'COMPLETED_WITH_WARNINGS' || st === 'NEEDS_REVIEW';
  }).length;
}

function matchesStatusFilter(session: ResearchSession, filter: StatusFilter): boolean {
  switch (filter) {
    case 'completed':
      return session.status === 'COMPLETED';
    case 'warnings':
      return session.status === 'COMPLETED_WITH_WARNINGS' || session.status === 'NEEDS_REVIEW';
    case 'active':
      return (
        session.status === 'RUNNING' ||
        session.status === 'QUEUED' ||
        session.status === 'RETRYING'
      );
    case 'halted':
      return (
        session.status === 'FAILED' ||
        session.status === 'PAUSED' ||
        session.status === 'CANCELLED'
      );
    case 'all':
    default:
      return true;
  }
}

export function ResearchHistory({
  sessions,
  isLoading = false,
  searchQuery,
  onSearchChange,
  onOpenSession,
  onResumeSession,
  onRetrySession,
  onDeleteSession,
  onStartResearch,
}: ResearchHistoryProps) {
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [depthFilter, setDepthFilter] = useState<'all' | ResearchDepth>('all');
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [resumingId, setResumingId] = useState<string | null>(null);

  const filteredSessions = useMemo(() => {
    return sessions.filter((s) => {
      if (!matchesStatusFilter(s, statusFilter)) return false;
      if (depthFilter !== 'all' && s.depth !== depthFilter) return false;
      return true;
    });
  }, [depthFilter, sessions, statusFilter]);

  const handleConfirmDelete = async (id: string) => {
    setDeletingId(id);
    try {
      await onDeleteSession(id);
    } finally {
      setDeletingId(null);
      setConfirmingDeleteId(null);
    }
  };

  const handleResumeClick = async (session: ResearchSession) => {
    setResumingId(session.id);
    try {
      if (session.status === 'FAILED') {
        await onRetrySession(session.id);
      } else {
        await onResumeSession(session.id);
      }
    } finally {
      setResumingId(null);
    }
  };

  const statusTabs: Array<{ id: StatusFilter; label: string }> = [
    { id: 'all', label: `All (${sessions.length})` },
    { id: 'completed', label: 'Completed' },
    { id: 'warnings', label: 'Warnings' },
    { id: 'active', label: 'Running' },
    { id: 'halted', label: 'Halted' },
  ];

  const hasActiveFilters = Boolean(searchQuery.trim()) || statusFilter !== 'all' || depthFilter !== 'all';

  return (
    <main className="mx-auto max-w-7xl px-4 sm:px-6 py-8 sm:py-10 space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-4">
        <div className="space-y-1">
          <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-slate-100">
            Research History
          </h1>
          <p className="text-sm text-slate-400">
            Search past investigations, reopen generated reports, resume paused runs, or retry failed
            stages.
          </p>
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
          <div className="relative w-full sm:w-72">
            <Search
              className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="Search questions or titles..."
              aria-label="Search research history"
              className="w-full rounded-lg border border-slate-700/90 bg-[#0B1120] pl-10 pr-4 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none focus:ring-1 focus:ring-cyan-500/40"
            />
          </div>

          <select
            aria-label="Filter by research depth"
            value={depthFilter}
            onChange={(e) => setDepthFilter(e.target.value as 'all' | ResearchDepth)}
            className="rounded-lg border border-slate-700/90 bg-[#0B1120] px-3 py-2 text-xs font-medium text-slate-200 focus:border-cyan-500 focus:outline-none"
          >
            <option value="all">All Depths</option>
            <option value="quick">Quick</option>
            <option value="standard">Standard</option>
            <option value="deep">Deep</option>
          </select>
        </div>
      </div>

      {/* Segmented Status Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="group"
          aria-label="Filter sessions by status"
          className="inline-flex flex-wrap items-center gap-1 rounded-lg border border-slate-800 bg-[#070B16] p-1"
        >
          {statusTabs.map((tab) => {
            const active = statusFilter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStatusFilter(tab.id)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {hasActiveFilters && (
          <button
            type="button"
            onClick={() => {
              onSearchChange('');
              setStatusFilter('all');
              setDepthFilter('all');
            }}
            className="text-xs font-medium text-cyan-300 hover:text-cyan-200 whitespace-nowrap"
          >
            Reset Filters
          </button>
        )}
      </div>

      {isLoading ? (
        <section className="nexus-panel rounded-xl p-6 space-y-3 animate-pulse" aria-hidden="true">
          {Array.from({ length: 4 }).map((_, idx) => (
            <div key={idx} className="h-14 rounded-lg bg-slate-800/60" />
          ))}
        </section>
      ) : filteredSessions.length === 0 ? (
        <section className="nexus-panel rounded-xl p-12 text-center space-y-3">
          <FileText className="w-7 h-7 text-slate-500 mx-auto" aria-hidden="true" />
          <h2 className="font-display text-lg font-semibold text-slate-200">
            {hasActiveFilters ? 'No matching research sessions' : 'No saved research sessions'}
          </h2>
          <p className="text-sm text-slate-400 max-w-md mx-auto">
            {hasActiveFilters
              ? 'Try clearing your search query or adjusting the status and depth filters.'
              : 'Launch a research run from the Workspace to populate your persistent session library.'}
          </p>
          <div className="pt-2">
            {hasActiveFilters ? (
              <button
                type="button"
                onClick={() => {
                  onSearchChange('');
                  setStatusFilter('all');
                  setDepthFilter('all');
                }}
                className="rounded-lg border border-slate-700 bg-slate-900 px-5 py-2.5 text-xs font-semibold text-slate-200 hover:bg-slate-800"
              >
                Clear All Filters
              </button>
            ) : (
              <button
                type="button"
                onClick={onStartResearch}
                className="rounded-lg bg-gradient-to-r from-violet-600 via-blue-600 to-cyan-600 px-5 py-2.5 text-xs font-semibold text-white hover:brightness-110"
              >
                Start First Research Run
              </button>
            )}
          </div>
        </section>
      ) : (
        <>
          {/* Mobile & Tablet Card List */}
          <section className="grid grid-cols-1 gap-3 lg:hidden">
            {filteredSessions.map((session) => {
              const isConfirming = confirmingDeleteId === session.id;
              const isDeleting = deletingId === session.id;
              const isResuming = resumingId === session.id;
              const completedAgents = countCompletedAgents(session);
              const canResumeOrRetry =
                !session.report &&
                (session.status === 'PAUSED' ||
                  session.status === 'FAILED' ||
                  session.status === 'CANCELLED' ||
                  session.status === 'NEEDS_REVIEW');

              return (
                <article key={session.id} className="nexus-panel rounded-xl p-4 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <button
                      type="button"
                      onClick={() => onOpenSession(session)}
                      className="text-left text-sm font-semibold text-slate-100 hover:text-cyan-300 transition-colors line-clamp-2"
                    >
                      {session.report?.title || session.question}
                    </button>
                    <SessionStatusIndicator status={session.status} />
                  </div>

                  {session.report?.title && (
                    <p className="text-xs text-slate-400 line-clamp-2">{session.question}</p>
                  )}

                  {session.errorMessage && (
                    <p className="text-[11px] text-rose-300/90 line-clamp-2">
                      {session.errorMessage}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400 font-mono tabular-nums">
                    <span className="font-sans capitalize">{session.depth}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-sans capitalize">{session.mode}</span>
                    <span aria-hidden="true">·</span>
                    <span>{completedAgents}/6 agents</span>
                    <span aria-hidden="true">·</span>
                    <span>{session.evidence?.sources.length ?? 0} sources</span>
                    <span aria-hidden="true">·</span>
                    <span>{new Date(session.createdAt).toLocaleDateString()}</span>
                  </div>

                  <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-800/80">
                    {canResumeOrRetry && (
                      <button
                        type="button"
                        disabled={isResuming}
                        onClick={() => handleResumeClick(session)}
                        className="inline-flex min-h-[36px] items-center gap-1 rounded-md border border-sky-500/50 bg-sky-950/40 px-3 py-1.5 text-xs font-medium text-sky-200 hover:bg-sky-900/60 disabled:opacity-50"
                      >
                        {session.status === 'FAILED' ? (
                          <RefreshCw
                            className={`w-3 h-3 ${isResuming ? 'animate-spin' : ''}`}
                            aria-hidden="true"
                          />
                        ) : (
                          <Play className="w-3 h-3" aria-hidden="true" />
                        )}
                        <span>
                          {isResuming
                            ? 'Resuming...'
                            : session.status === 'FAILED'
                              ? 'Retry'
                              : 'Resume'}
                        </span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => onOpenSession(session)}
                      className="min-h-[36px] rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
                    >
                      {session.report ? 'Open Report' : 'Inspect Pipeline'}
                    </button>

                    {isConfirming ? (
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={isDeleting}
                          onClick={() => handleConfirmDelete(session.id)}
                          className="min-h-[36px] rounded-md bg-rose-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-500 disabled:opacity-50"
                        >
                          {isDeleting ? 'Deleting...' : 'Confirm Delete'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmingDeleteId(null)}
                          className="min-h-[36px] rounded-md border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        aria-label={`Delete session ${session.question}`}
                        onClick={() => setConfirmingDeleteId(session.id)}
                        className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-md border border-slate-800 text-slate-400 hover:text-rose-300 hover:bg-rose-950/30 transition-colors"
                      >
                        <Trash2 className="w-4 h-4" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </section>

          {/* Desktop High-Density Table */}
          <section className="hidden lg:block nexus-panel rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-slate-800 text-xs text-slate-400">
                    <th className="py-3.5 px-5 font-medium">Research Question</th>
                    <th className="py-3.5 px-4 font-medium">Configuration</th>
                    <th className="py-3.5 px-4 font-medium">Status</th>
                    <th className="py-3.5 px-4 font-medium text-right">Agents</th>
                    <th className="py-3.5 px-4 font-medium text-right">Sources</th>
                    <th className="py-3.5 px-4 font-medium">Report</th>
                    <th className="py-3.5 px-4 font-medium">Date &amp; Time</th>
                    <th className="py-3.5 px-5 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {filteredSessions.map((session) => {
                    const isConfirming = confirmingDeleteId === session.id;
                    const isDeleting = deletingId === session.id;
                    const isResuming = resumingId === session.id;
                    const completedAgents = countCompletedAgents(session);
                    const canResumeOrRetry =
                      !session.report &&
                      (session.status === 'PAUSED' ||
                        session.status === 'FAILED' ||
                        session.status === 'CANCELLED' ||
                        session.status === 'NEEDS_REVIEW');

                    return (
                      <tr key={session.id} className="hover:bg-slate-900/50 transition-colors">
                        <td className="py-3.5 px-5 max-w-md">
                          <button
                            type="button"
                            onClick={() => onOpenSession(session)}
                            className="text-left font-medium text-slate-100 hover:text-cyan-300 transition-colors line-clamp-2"
                          >
                            {session.report?.title || session.question}
                          </button>
                          {session.report?.title && (
                            <p className="mt-0.5 text-xs text-slate-400 line-clamp-1">
                              {session.question}
                            </p>
                          )}
                          {session.errorMessage && (
                            <p className="mt-1 text-[11px] text-rose-300/90 line-clamp-1">
                              {session.errorMessage}
                            </p>
                          )}
                        </td>
                        <td className="py-3.5 px-4 text-xs text-slate-400 whitespace-nowrap">
                          <span className="capitalize">{session.depth}</span>
                          <span aria-hidden="true"> · </span>
                          <span className="capitalize">{session.mode}</span>
                        </td>
                        <td className="py-3.5 px-4 whitespace-nowrap">
                          <SessionStatusIndicator status={session.status} />
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono text-xs text-slate-300 tabular-nums whitespace-nowrap">
                          {completedAgents} / 6
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono text-xs text-slate-300 tabular-nums whitespace-nowrap">
                          {session.evidence?.sources.length ?? 0}
                        </td>
                        <td className="py-3.5 px-4 text-xs whitespace-nowrap">
                          {session.report ? (
                            <span className="text-emerald-300">Ready</span>
                          ) : (
                            <span className="text-slate-500">Pending</span>
                          )}
                        </td>
                        <td className="py-3.5 px-4 text-xs text-slate-400 whitespace-nowrap font-mono tabular-nums">
                          {new Date(session.createdAt).toLocaleString()}
                        </td>
                        <td className="py-3.5 px-5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center justify-end gap-2">
                            {canResumeOrRetry && (
                              <button
                                type="button"
                                disabled={isResuming}
                                onClick={() => handleResumeClick(session)}
                                className="inline-flex items-center gap-1 rounded-md border border-sky-500/50 bg-sky-950/40 px-2.5 py-1.5 text-xs font-medium text-sky-200 hover:bg-sky-900/60 disabled:opacity-50"
                              >
                                {session.status === 'FAILED' ? (
                                  <RefreshCw
                                    className={`w-3 h-3 ${isResuming ? 'animate-spin' : ''}`}
                                    aria-hidden="true"
                                  />
                                ) : (
                                  <Play className="w-3 h-3" aria-hidden="true" />
                                )}
                                <span>
                                  {isResuming
                                    ? 'Resuming...'
                                    : session.status === 'FAILED'
                                      ? 'Retry'
                                      : 'Resume'}
                                </span>
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() => onOpenSession(session)}
                              className="rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
                            >
                              {session.report ? 'Open Report' : 'Inspect Pipeline'}
                            </button>

                            {isConfirming ? (
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={isDeleting}
                                  onClick={() => handleConfirmDelete(session.id)}
                                  className="rounded-md bg-rose-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-rose-500 disabled:opacity-50"
                                >
                                  {isDeleting ? 'Deleting...' : 'Confirm'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmingDeleteId(null)}
                                  className="rounded-md border border-slate-700 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
                                >
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                aria-label={`Delete session ${session.question}`}
                                onClick={() => setConfirmingDeleteId(session.id)}
                                className="rounded-md p-1.5 text-slate-400 hover:text-rose-300 hover:bg-rose-950/30 transition-colors"
                              >
                                <Trash2 className="w-4 h-4" aria-hidden="true" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </main>
  );
}
