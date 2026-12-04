import { Menu } from 'lucide-react';
import { NexusLogo } from './NexusLogo';

export type AppView =
  | 'landing'
  | 'workspace'
  | 'dashboard'
  | 'results'
  | 'history'
  | 'settings';

interface TopNavProps {
  activeView: AppView;
  hasActiveSession: boolean;
  hasReport: boolean;
  isActiveSessionLive?: boolean;
  onNavigate: (view: AppView) => void;
  onStartResearch: () => void;
  onOpenMobileMenu?: () => void;
}

export function TopNav({
  activeView,
  hasActiveSession,
  hasReport,
  isActiveSessionLive = false,
  onNavigate,
  onStartResearch,
  onOpenMobileMenu,
}: TopNavProps) {
  const navItems: Array<{
    id: AppView;
    label: string;
    disabled?: boolean;
    disabledHint?: string;
  }> = [
    { id: 'landing', label: 'Overview' },
    { id: 'workspace', label: 'Workspace' },
    {
      id: 'dashboard',
      label: isActiveSessionLive ? 'Pipeline · Live' : 'Pipeline',
      disabled: !hasActiveSession,
      disabledHint: 'Start or open a research session to view the live pipeline',
    },
    {
      id: 'results',
      label: 'Report',
      disabled: !hasReport,
      disabledHint: 'Complete a research run to open the generated report',
    },
    { id: 'history', label: 'History' },
  ];

  return (
    <header className="no-print sticky top-0 z-30 border-b border-slate-800/80 bg-[#050811]/88 backdrop-blur-xl">
      <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-8 px-4 sm:px-6 py-3">
        {/* Zone 1: Single-line Brand wordmark */}
        <div className="flex items-center gap-3 shrink-0">
          {onOpenMobileMenu && (
            <button
              type="button"
              onClick={onOpenMobileMenu}
              aria-label="Open workspace navigation drawer"
              className="lg:hidden inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-800 bg-[#0A101E] text-slate-300 hover:border-slate-700 hover:text-white transition-colors"
            >
              <Menu className="w-4 h-4" aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            onClick={() => onNavigate('landing')}
            className="inline-flex items-center gap-2.5 font-display text-lg font-semibold tracking-tight text-slate-50 whitespace-nowrap shrink-0 hover:text-white transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-cyan-400"
          >
            <NexusLogo size="sm" />
            <span>NexusAI</span>
          </button>
        </div>

        {/* Zone 2: 5 single-line navigation links */}
        <nav aria-label="Primary navigation" className="hidden md:flex items-center gap-7">
          {navItems.map((item) => {
            const isActive = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                disabled={item.disabled}
                title={item.disabled ? item.disabledHint : undefined}
                aria-current={isActive ? 'page' : undefined}
                onClick={() => onNavigate(item.id)}
                className={`relative py-1 text-sm font-medium whitespace-nowrap shrink-0 transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-cyan-400 ${
                  item.disabled
                    ? 'text-slate-600 cursor-not-allowed'
                    : isActive
                      ? 'text-white'
                      : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                <span>{item.label}</span>
                {isActive && !item.disabled && (
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-0 -bottom-[13px] h-0.5 bg-gradient-to-r from-violet-400 via-blue-400 to-cyan-400"
                  />
                )}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Single Primary Action */}
        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={onStartResearch}
            className="rounded-lg bg-gradient-to-r from-violet-600 via-blue-600 to-cyan-600 px-4 py-2 text-xs font-semibold text-white shadow-sm shadow-blue-950/50 transition-all duration-150 hover:brightness-110 active:scale-[0.99] whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-400"
          >
            Start Research
          </button>
        </div>
      </div>

      {/* Compact mobile navigation row */}
      <nav
        aria-label="Mobile navigation"
        className="flex md:hidden items-center gap-4 overflow-x-auto border-t border-slate-800/70 px-4 py-1.5"
      >
        {[...navItems, { id: 'settings' as AppView, label: 'Settings' }].map((item) => {
          const isActive = activeView === item.id;
          return (
            <button
              key={item.id}
              type="button"
              disabled={item.disabled}
              aria-current={isActive ? 'page' : undefined}
              onClick={() => onNavigate(item.id)}
              className={`min-h-[30px] text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                item.disabled
                  ? 'text-slate-600 cursor-not-allowed'
                  : isActive
                    ? 'text-cyan-300'
                    : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </nav>
    </header>
  );
}
