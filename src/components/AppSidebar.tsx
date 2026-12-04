import {
  Activity,
  FileText,
  History,
  Home,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  Sparkles,
  X,
} from 'lucide-react';
import { NexusLogo } from './NexusLogo';
import type { AppView } from './TopNav';
import type { ResearchSession } from '../types/research';

interface AppSidebarProps {
  activeView: AppView;
  collapsed: boolean;
  mobileOpen: boolean;
  activeSession: ResearchSession | null;
  isActiveSessionLive: boolean;
  onToggleCollapse: () => void;
  onCloseMobile: () => void;
  onNavigate: (view: AppView) => void;
}

export function AppSidebar({
  activeView,
  collapsed,
  mobileOpen,
  activeSession,
  isActiveSessionLive,
  onToggleCollapse,
  onCloseMobile,
  onNavigate,
}: AppSidebarProps) {
  const items: Array<{
    id: AppView;
    label: string;
    icon: typeof Home;
    disabled?: boolean;
    hint?: string;
    live?: boolean;
  }> = [
    { id: 'landing', label: 'Overview', icon: Home },
    { id: 'workspace', label: 'New Research', icon: Sparkles },
    {
      id: 'dashboard',
      label: 'Live Pipeline',
      icon: Activity,
      disabled: !activeSession,
      hint: 'Launch or select a session first',
      live: isActiveSessionLive,
    },
    {
      id: 'results',
      label: 'Final Report',
      icon: FileText,
      disabled: !activeSession?.report,
      hint: 'Complete a research run to view its report',
    },
    { id: 'history', label: 'History', icon: History },
    { id: 'settings', label: 'Settings & System', icon: Settings },
  ];

  const handleSelect = (view: AppView) => {
    onNavigate(view);
    onCloseMobile();
  };

  const renderSidebarContent = (isCompact: boolean) => (
    <div className="flex h-full flex-col justify-between p-3">
      <div className="space-y-4">
        <div
          className={`flex items-center ${
            isCompact ? 'justify-center' : 'justify-between px-1.5'
          } pt-1`}
        >
          {!isCompact && (
            <span className="text-xs font-medium text-slate-400 whitespace-nowrap">
              Navigation
            </span>
          )}
          <button
            type="button"
            onClick={onToggleCollapse}
            title={isCompact ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-label={isCompact ? 'Expand sidebar' : 'Collapse sidebar'}
            className="hidden lg:inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-800 bg-[#070B16] text-slate-400 hover:border-slate-700 hover:text-slate-100 transition-colors"
          >
            {isCompact ? (
              <PanelLeftOpen className="w-4 h-4" aria-hidden="true" />
            ) : (
              <PanelLeftClose className="w-4 h-4" aria-hidden="true" />
            )}
          </button>
        </div>

        <nav aria-label="Workspace sidebar" className="space-y-1">
          {items.map((item) => {
            const Icon = item.icon;
            const isActive = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                disabled={item.disabled}
                title={item.disabled ? item.hint : isCompact ? item.label : undefined}
                aria-current={isActive ? 'page' : undefined}
                onClick={() => handleSelect(item.id)}
                className={`group flex w-full items-center ${
                  isCompact ? 'justify-center px-2' : 'justify-between px-3'
                } min-h-[40px] rounded-lg border text-xs font-medium transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-cyan-400 ${
                  item.disabled
                    ? 'border-transparent text-slate-600 cursor-not-allowed'
                    : isActive
                      ? 'border-blue-500/40 bg-gradient-to-r from-violet-950/60 via-blue-950/60 to-cyan-950/40 text-white'
                      : 'border-transparent text-slate-400 hover:border-slate-800 hover:bg-slate-900/60 hover:text-slate-100'
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Icon
                    className={`w-4 h-4 shrink-0 ${
                      item.disabled
                        ? 'text-slate-600'
                        : isActive
                          ? 'text-cyan-300'
                          : 'text-slate-400 group-hover:text-slate-200'
                    }`}
                    aria-hidden="true"
                  />
                  {!isCompact && <span className="truncate">{item.label}</span>}
                </span>
                {!isCompact && item.live && (
                  <span
                    aria-label="Streaming updates active"
                    className="h-2 w-2 rounded-full bg-cyan-400 animate-pulse shrink-0"
                  />
                )}
              </button>
            );
          })}
        </nav>
      </div>

      {!isCompact && activeSession && (
        <div className="rounded-lg border border-slate-800/80 bg-[#060914]/90 p-3 space-y-2">
          <p className="text-[11px] font-medium text-slate-400">Active Session</p>
          <button
            type="button"
            onClick={() => handleSelect(activeSession.report ? 'results' : 'dashboard')}
            className="block w-full text-left text-xs font-medium text-slate-200 hover:text-cyan-300 line-clamp-2 transition-colors"
          >
            {activeSession.report?.title || activeSession.question}
          </button>
          <p className="font-mono text-[11px] text-slate-500 tabular-nums">
            Cycle {activeSession.currentCycle}/{activeSession.maxCycles} ·{' '}
            {activeSession.evidence?.sources.length ?? 0} sources
          </p>
        </div>
      )}
    </div>
  );

  return (
    <>
      {/* Desktop collapsible sidebar */}
      <aside
        className={`no-print hidden lg:flex flex-col shrink-0 border-r border-slate-800/80 bg-[#060A15]/80 transition-[width] duration-200 ${
          collapsed ? 'w-[72px]' : 'w-60'
        }`}
      >
        <div className="sticky top-[57px] h-[calc(100vh-57px)] overflow-y-auto">
          {renderSidebarContent(collapsed)}
        </div>
      </aside>

      {/* Mobile slide-over drawer */}
      {mobileOpen && (
        <div className="no-print fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/70 backdrop-blur-sm"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside
            aria-label="Mobile workspace sidebar"
            className="relative z-10 flex w-72 max-w-[85vw] flex-col border-r border-slate-800 bg-[#060A15] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3.5">
              <div className="flex items-center gap-2.5 font-display text-base font-semibold text-slate-100">
                <NexusLogo size="sm" />
                <span>NexusAI</span>
              </div>
              <button
                type="button"
                onClick={onCloseMobile}
                aria-label="Close navigation drawer"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-800 text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto">{renderSidebarContent(false)}</div>
          </aside>
        </div>
      )}
    </>
  );
}
