import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';
import { AppSidebar } from './components/AppSidebar';
import { TopNav, type AppView } from './components/TopNav';
import { LandingPage } from './components/LandingPage';
import { ResearchWorkspace } from './components/ResearchWorkspace';
import { LiveAgentDashboard } from './components/LiveAgentDashboard';
import { ResearchResults } from './components/ResearchResults';
import { ResearchHistory } from './components/ResearchHistory';
import { SettingsProfile } from './components/SettingsProfile';
import { LoadingScreen } from './components/LoadingScreen';
import { NexusLogo } from './components/NexusLogo';
import {
  cancelResearchSession,
  createResearchSession,
  deleteResearchSession,
  fetchSessionById,
  fetchSessions,
  fetchSystemHealth,
  resumeResearchSession,
  retryResearchSession,
  subscribeToSessionStream,
  triggerFollowUpCycle,
  type StreamConnectionState,
} from './services/researchApi';
import {
  DEFAULT_WORKSPACE_PREFERENCES,
  type ResearchDepth,
  type ResearchMode,
  type ResearchSession,
  type SystemHealthStatus,
  type WorkspacePreferences,
} from './types/research';

const ACTIVE_SESSION_STORAGE_KEY = 'nexusai_active_session_id';
const ACTIVE_VIEW_STORAGE_KEY = 'nexusai_active_view';
const WORKSPACE_PREFS_STORAGE_KEY = 'nexusai_workspace_preferences';

function loadSavedPreferences(): WorkspacePreferences {
  if (typeof window === 'undefined') return DEFAULT_WORKSPACE_PREFERENCES;
  try {
    const raw = window.localStorage.getItem(WORKSPACE_PREFS_STORAGE_KEY);
    if (!raw) return DEFAULT_WORKSPACE_PREFERENCES;
    const parsed = JSON.parse(raw) as Partial<WorkspacePreferences>;
    return {
      defaultDepth:
        parsed.defaultDepth === 'quick' ||
        parsed.defaultDepth === 'standard' ||
        parsed.defaultDepth === 'deep'
          ? parsed.defaultDepth
          : DEFAULT_WORKSPACE_PREFERENCES.defaultDepth,
      defaultMode:
        parsed.defaultMode === 'balanced' ||
        parsed.defaultMode === 'academic' ||
        parsed.defaultMode === 'market'
          ? parsed.defaultMode
          : DEFAULT_WORKSPACE_PREFERENCES.defaultMode,
      voiceLanguage:
        typeof parsed.voiceLanguage === 'string' && parsed.voiceLanguage.trim()
          ? parsed.voiceLanguage
          : DEFAULT_WORKSPACE_PREFERENCES.voiceLanguage,
      autoOpenCompletedReport:
        typeof parsed.autoOpenCompletedReport === 'boolean'
          ? parsed.autoOpenCompletedReport
          : DEFAULT_WORKSPACE_PREFERENCES.autoOpenCompletedReport,
      sidebarCollapsed:
        typeof parsed.sidebarCollapsed === 'boolean'
          ? parsed.sidebarCollapsed
          : DEFAULT_WORKSPACE_PREFERENCES.sidebarCollapsed,
    };
  } catch {
    return DEFAULT_WORKSPACE_PREFERENCES;
  }
}

function isSessionLive(status?: ResearchSession['status'] | null): boolean {
  return status === 'QUEUED' || status === 'PENDING' || status === 'RUNNING' || status === 'RETRYING';
}

function isSessionComplete(status?: ResearchSession['status'] | null): boolean {
  return status === 'COMPLETED' || status === 'COMPLETED_WITH_WARNINGS';
}

export default function App() {
  const [view, setView] = useState<AppView>(() => {
    const saved =
      typeof window !== 'undefined'
        ? window.sessionStorage.getItem(ACTIVE_VIEW_STORAGE_KEY)
        : null;
    if (
      saved === 'landing' ||
      saved === 'workspace' ||
      saved === 'dashboard' ||
      saved === 'results' ||
      saved === 'history' ||
      saved === 'settings'
    ) {
      return saved;
    }
    return 'landing';
  });

  const [preferences, setPreferences] = useState<WorkspacePreferences>(() => loadSavedPreferences());
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);

  const [health, setHealth] = useState<SystemHealthStatus | null>(null);
  const [isCheckingHealth, setIsCheckingHealth] = useState(false);
  const [sessions, setSessions] = useState<ResearchSession[]>([]);
  const [historySearch, setHistorySearch] = useState('');
  const [activeSession, setActiveSession] = useState<ResearchSession | null>(null);
  const [streamState, setStreamState] = useState<StreamConnectionState>('closed');

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isRefining, setIsRefining] = useState(false);
  const [refineError, setRefineError] = useState<string | null>(null);
  const [isRetrying, setIsRetrying] = useState(false);
  const [isResuming, setIsResuming] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isCancelling, setIsCancelling] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);
  const [prefilledPrompt, setPrefilledPrompt] = useState<string>('');
  const [isLoadingSessions, setIsLoadingSessions] = useState(true);
  const [initialLoadError, setInitialLoadError] = useState<string | null>(null);

  const viewRef = useRef(view);
  viewRef.current = view;
  const autoOpenReportRef = useRef(preferences.autoOpenCompletedReport);
  autoOpenReportRef.current = preferences.autoOpenCompletedReport;

  const updatePreferences = useCallback((next: WorkspacePreferences) => {
    setPreferences(next);
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(WORKSPACE_PREFS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage quota errors
      }
    }
  }, []);

  const refreshHealthOnly = useCallback(async () => {
    setIsCheckingHealth(true);
    try {
      const h = await fetchSystemHealth();
      setHealth(h);
    } finally {
      setIsCheckingHealth(false);
    }
  }, []);

  const loadHealthAndSessions = useCallback(async (query = '') => {
    setIsLoadingSessions(true);
    setInitialLoadError(null);
    try {
      const [h, list] = await Promise.all([fetchSystemHealth(), fetchSessions(query)]);
      setHealth(h);
      setSessions(list);

      // Reconnect to any active or previously viewed session on page refresh
      const savedId = window.sessionStorage.getItem(ACTIVE_SESSION_STORAGE_KEY);
      const savedView = window.sessionStorage.getItem(ACTIVE_VIEW_STORAGE_KEY);
      if (savedId) {
        const matchedFromList = list.find((s) => s.id === savedId);
        let matched = matchedFromList;
        if (!matched) {
          try {
            matched = await fetchSessionById(savedId);
          } catch {
            matched = undefined;
          }
        }
        if (matched) {
          setActiveSession((prev) => prev ?? matched!);
          if (
            isSessionLive(matched.status) ||
            matched.status === 'PAUSED' ||
            matched.status === 'FAILED'
          ) {
            if (savedView !== 'history' && savedView !== 'workspace' && savedView !== 'settings') {
              setView('dashboard');
            }
          } else if (savedView === 'results' && matched.report) {
            setView('results');
          } else if (savedView === 'dashboard') {
            setView('dashboard');
          }
        } else if (savedView === 'dashboard' || savedView === 'results') {
          setView('landing');
        }
      } else if (savedView === 'dashboard' || savedView === 'results') {
        setView('landing');
      }
    } catch (err) {
      console.error('Failed to load initial state:', err);
      setInitialLoadError(
        err instanceof Error
          ? err.message
          : 'Unable to reach the NexusAI backend server. Check connectivity and retry.'
      );
    } finally {
      setIsLoadingSessions(false);
    }
  }, []);

  useEffect(() => {
    void loadHealthAndSessions();
  }, [loadHealthAndSessions]);

  useEffect(() => {
    window.sessionStorage.setItem(ACTIVE_VIEW_STORAGE_KEY, view);
  }, [view]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void fetchSessions(historySearch)
        .then(setSessions)
        .catch((err) => console.error('Search history failed:', err));
    }, 180);
    return () => clearTimeout(timer);
  }, [historySearch]);

  useEffect(() => {
    if (activeSession?.id) {
      window.sessionStorage.setItem(ACTIVE_SESSION_STORAGE_KEY, activeSession.id);
    }
  }, [activeSession?.id]);

  // Subscribe to SSE live updates whenever viewing an active/running/queued/retrying session
  const activeSessionId = activeSession?.id ?? null;
  const activeSessionStatus = activeSession?.status ?? null;

  useEffect(() => {
    if (!activeSessionId || !isSessionLive(activeSessionStatus)) {
      setStreamState('closed');
      return;
    }

    const unsubscribe = subscribeToSessionStream(
      activeSessionId,
      (event) => {
        if (event.type === 'session_snapshot') {
          setActiveSession(event.session);
        } else if (event.type === 'agent_update') {
          setActiveSession((prev) => {
            if (!prev || prev.id !== event.sessionId) return prev;
            return {
              ...prev,
              currentCycle: event.currentCycle,
              currentStage: event.currentStage,
              lastCheckpoint: event.lastCheckpoint,
              agents: {
                ...prev.agents,
                [event.agentId]: event.state,
              },
            };
          });
          if (
            event.state.status === 'COMPLETED' ||
            event.state.status === 'COMPLETED_WITH_WARNINGS' ||
            event.state.status === 'NEEDS_REVIEW' ||
            event.state.status === 'FAILED'
          ) {
            void fetchSessionById(event.sessionId)
              .then((full) => setActiveSession(full))
              .catch(() => {});
          }
        } else if (event.type === 'cycle_started') {
          void fetchSessionById(event.sessionId)
            .then((full) => setActiveSession(full))
            .catch(() => {});
        } else if (event.type === 'session_completed') {
          setActiveSession(event.session);
          void fetchSessions(historySearch).then(setSessions).catch(() => {});
          if (
            autoOpenReportRef.current &&
            event.session.report &&
            viewRef.current === 'dashboard'
          ) {
            setView('results');
          }
        } else if (event.type === 'session_failed') {
          setActiveSession(event.session);
          void fetchSessions(historySearch).then(setSessions).catch(() => {});
        }
      },
      undefined,
      (nextState) => setStreamState(nextState)
    );

    // Safety poll every 4s in case SSE connection buffers or drops across proxy restarts
    const fallbackPoll = setInterval(() => {
      void fetchSessionById(activeSessionId)
        .then((fresh) => {
          setActiveSession(fresh);
          if (!isSessionLive(fresh.status)) {
            void fetchSessions(historySearch).then(setSessions).catch(() => {});
            if (
              autoOpenReportRef.current &&
              isSessionComplete(fresh.status) &&
              fresh.report &&
              viewRef.current === 'dashboard'
            ) {
              setView('results');
            }
          }
        })
        .catch(() => {});
    }, 4000);

    return () => {
      unsubscribe();
      clearInterval(fallbackPoll);
    };
  }, [activeSessionId, activeSessionStatus, historySearch]);

  const handleStartResearchSubmit = async (params: {
    question: string;
    depth: ResearchDepth;
    mode: ResearchMode;
  }) => {
    setIsSubmitting(true);
    setSubmitError(null);
    try {
      const created = await createResearchSession(params);
      setActiveSession(created);
      setSessions((prev) => [created, ...prev.filter((s) => s.id !== created.id)]);
      setView('dashboard');
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Failed to start research session.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleOpenSession = async (session: ResearchSession) => {
    try {
      const fresh = await fetchSessionById(session.id);
      setActiveSession(fresh);
      setView(fresh.report && isSessionComplete(fresh.status) ? 'results' : 'dashboard');
    } catch {
      setActiveSession(session);
      setView(session.report && isSessionComplete(session.status) ? 'results' : 'dashboard');
    }
  };

  const handleApproveFollowUp = async (queries?: string[]) => {
    if (!activeSession) return;
    setIsRefining(true);
    setRefineError(null);
    try {
      await triggerFollowUpCycle(activeSession.id, queries);
      const fresh = await fetchSessionById(activeSession.id);
      setActiveSession(fresh);
      setView('dashboard');
    } catch (err) {
      setRefineError(err instanceof Error ? err.message : 'Failed to start follow-up cycle.');
    } finally {
      setIsRefining(false);
    }
  };

  const handleResumeSession = async (targetId?: string) => {
    const id = targetId ?? activeSession?.id;
    if (!id || isResuming) return;
    setIsResuming(true);
    setRetryError(null);
    try {
      const resumed = await resumeResearchSession(id);
      setActiveSession(resumed);
      setSessions((prev) => [resumed, ...prev.filter((s) => s.id !== resumed.id)]);
      setView('dashboard');
    } catch (err) {
      setRetryError(err instanceof Error ? err.message : 'Failed to resume research session.');
    } finally {
      setIsResuming(false);
    }
  };

  const handleRetryFailedStage = async (targetId?: string) => {
    const id = targetId ?? activeSession?.id;
    if (!id || isRetrying) return;
    setIsRetrying(true);
    setRetryError(null);
    try {
      const restarted = await retryResearchSession(id, false);
      setActiveSession(restarted);
      setSessions((prev) => [restarted, ...prev.filter((s) => s.id !== restarted.id)]);
      setView('dashboard');
    } catch (err) {
      setRetryError(err instanceof Error ? err.message : 'Failed to retry failed stage.');
    } finally {
      setIsRetrying(false);
    }
  };

  const handleRefreshSession = async () => {
    if (!activeSession || isRefreshing) return;
    setIsRefreshing(true);
    try {
      const fresh = await fetchSessionById(activeSession.id);
      setActiveSession(fresh);
      setSessions((prev) => [fresh, ...prev.filter((s) => s.id !== fresh.id)]);
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleCancelSession = async () => {
    if (!activeSession || isCancelling) return;
    setIsCancelling(true);
    try {
      const cancelled = await cancelResearchSession(activeSession.id);
      setActiveSession(cancelled);
      setSessions((prev) => [cancelled, ...prev.filter((s) => s.id !== cancelled.id)]);
    } finally {
      setIsCancelling(false);
    }
  };

  const handleDeleteSession = async (sessionId: string) => {
    await deleteResearchSession(sessionId);
    setSessions((prev) => prev.filter((s) => s.id !== sessionId));
    if (activeSession?.id === sessionId) {
      window.sessionStorage.removeItem(ACTIVE_SESSION_STORAGE_KEY);
      setActiveSession(null);
      if (view === 'dashboard' || view === 'results') {
        setView('workspace');
      }
    }
  };

  const showSidebarShell = view !== 'landing';

  return (
    <div className="min-h-screen flex flex-col text-slate-100">
      <TopNav
        activeView={view}
        hasActiveSession={Boolean(activeSession)}
        hasReport={Boolean(activeSession?.report)}
        isActiveSessionLive={isSessionLive(activeSession?.status)}
        onNavigate={setView}
        onStartResearch={() => setView('workspace')}
        onOpenMobileMenu={() => setMobileDrawerOpen(true)}
      />

      {initialLoadError && (
        <div
          role="alert"
          className="no-print border-b border-rose-500/35 bg-rose-950/35 px-4 sm:px-6 py-2.5"
        >
          <div className="mx-auto max-w-[1440px] flex flex-wrap items-center justify-between gap-3 text-xs text-rose-200">
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" aria-hidden="true" />
              <span>{initialLoadError}</span>
            </div>
            <button
              type="button"
              onClick={() => void loadHealthAndSessions(historySearch)}
              className="inline-flex items-center gap-1.5 rounded-md border border-rose-400/50 bg-rose-900/50 px-3 py-1 text-xs font-medium text-rose-100 hover:bg-rose-900"
            >
              <RefreshCw className="w-3 h-3" aria-hidden="true" />
              <span>Retry Connection</span>
            </button>
          </div>
        </div>
      )}

      <div className="flex-1 flex min-w-0">
        {showSidebarShell && (
          <AppSidebar
            activeView={view}
            collapsed={preferences.sidebarCollapsed}
            mobileOpen={mobileDrawerOpen}
            activeSession={activeSession}
            isActiveSessionLive={isSessionLive(activeSession?.status)}
            onToggleCollapse={() =>
              updatePreferences({
                ...preferences,
                sidebarCollapsed: !preferences.sidebarCollapsed,
              })
            }
            onCloseMobile={() => setMobileDrawerOpen(false)}
            onNavigate={setView}
          />
        )}

        <div className="flex-1 min-w-0">
          {view === 'landing' && (
            <LandingPage
              sessions={sessions}
              health={health}
              isLoading={isLoadingSessions}
              onStartResearch={() => setView('workspace')}
              onLaunchPrompt={(prompt) => {
                setPrefilledPrompt(prompt);
                setView('workspace');
              }}
              onOpenSession={handleOpenSession}
              onOpenHistory={() => setView('history')}
              onOpenSettings={() => setView('settings')}
            />
          )}

          {view === 'workspace' && (
            <ResearchWorkspace
              health={health}
              preferences={preferences}
              recentSessions={sessions}
              isLoadingSessions={isLoadingSessions}
              initialPrompt={prefilledPrompt}
              onConsumeInitialPrompt={() => setPrefilledPrompt('')}
              isSubmitting={isSubmitting}
              submitError={submitError}
              onSubmitResearch={handleStartResearchSubmit}
              onOpenSession={handleOpenSession}
              onViewAllHistory={() => setView('history')}
              onOpenSettings={() => setView('settings')}
            />
          )}

          {(view === 'dashboard' || view === 'results') && !activeSession && (
            isLoadingSessions ? (
              <LoadingScreen />
            ) : (
              <main className="mx-auto max-w-4xl px-4 sm:px-6 py-16">
                <div className="nexus-panel rounded-xl p-8 text-center space-y-3">
                  <p className="text-sm font-medium text-slate-200">
                    Saved research session is no longer available.
                  </p>
                  <button
                    type="button"
                    onClick={() => setView('workspace')}
                    className="inline-flex items-center rounded-lg bg-gradient-to-r from-violet-600 via-blue-600 to-cyan-600 px-4 py-2 text-xs font-semibold text-white hover:brightness-110"
                  >
                    Start New Research
                  </button>
                </div>
              </main>
            )
          )}

          {view === 'dashboard' && activeSession && (
            <LiveAgentDashboard
              session={activeSession}
              streamState={streamState}
              isRefining={isRefining}
              isRetrying={isRetrying}
              isResuming={isResuming}
              isRefreshing={isRefreshing}
              isCancelling={isCancelling}
              refineError={refineError}
              retryError={retryError}
              onViewReport={() => setView('results')}
              onApproveFollowUp={handleApproveFollowUp}
              onRetryFailedStage={() => handleRetryFailedStage()}
              onResumeSession={() => handleResumeSession()}
              onRefreshSession={handleRefreshSession}
              onCancelSession={handleCancelSession}
              onNewResearch={() => setView('workspace')}
            />
          )}

          {view === 'results' && activeSession && (
            <ResearchResults
              session={activeSession}
              isRefining={isRefining}
              onBackToWorkspace={() => setView('workspace')}
              onOpenPipeline={() => setView('dashboard')}
              onApproveFollowUp={handleApproveFollowUp}
            />
          )}

          {view === 'history' && (
            <ResearchHistory
              sessions={sessions}
              isLoading={isLoadingSessions}
              searchQuery={historySearch}
              onSearchChange={setHistorySearch}
              onOpenSession={handleOpenSession}
              onResumeSession={handleResumeSession}
              onRetrySession={handleRetryFailedStage}
              onDeleteSession={handleDeleteSession}
              onStartResearch={() => setView('workspace')}
            />
          )}

          {view === 'settings' && (
            <SettingsProfile
              preferences={preferences}
              health={health}
              isCheckingHealth={isCheckingHealth}
              onUpdatePreferences={updatePreferences}
              onRefreshHealth={refreshHealthOnly}
              onStartResearch={() => setView('workspace')}
            />
          )}
        </div>
      </div>

      <footer className="no-print border-t border-slate-800/70 py-5 px-6">
        <div className="mx-auto max-w-[1440px] flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-500">
          <div className="flex items-center gap-2 text-slate-400">
            <NexusLogo size="xs" />
            <span>NexusAI — Autonomous Multi-Agent Research Platform</span>
          </div>
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => setView('history')}
              className="hover:text-slate-300 transition-colors"
            >
              History
            </button>
            <button
              type="button"
              onClick={() => setView('settings')}
              className="hover:text-slate-300 transition-colors"
            >
              Settings &amp; System
            </button>
            <span>Source-linked verification · Markdown &amp; PDF export</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
