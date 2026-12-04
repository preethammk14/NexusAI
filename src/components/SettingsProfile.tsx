import { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Database,
  Globe,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sliders,
} from 'lucide-react';
import { VOICE_LANGUAGE_OPTIONS } from '../hooks/useSpeechRecognition';
import {
  DEFAULT_WORKSPACE_PREFERENCES,
  type ResearchDepth,
  type ResearchMode,
  type SystemHealthStatus,
  type WorkspacePreferences,
} from '../types/research';

interface SettingsProfileProps {
  preferences: WorkspacePreferences;
  health: SystemHealthStatus | null;
  isCheckingHealth: boolean;
  onUpdatePreferences: (next: WorkspacePreferences) => void;
  onRefreshHealth: () => Promise<void>;
  onStartResearch: () => void;
}

const DEPTH_CHOICES: Array<{ id: ResearchDepth; label: string; note: string }> = [
  { id: 'quick', label: 'Quick', note: '2 queries · 1 cycle' },
  { id: 'standard', label: 'Standard', note: '3 queries · up to 2 cycles' },
  { id: 'deep', label: 'Deep', note: '4 queries · up to 2 cycles' },
];

const MODE_CHOICES: Array<{ id: ResearchMode; label: string; note: string }> = [
  { id: 'balanced', label: 'Balanced', note: 'Empirical + industry framing' },
  { id: 'academic', label: 'Academic', note: 'Peer-reviewed & benchmark focus' },
  { id: 'market', label: 'Market', note: 'Economics, TCO & adoption focus' },
];

export function SettingsProfile({
  preferences,
  health,
  isCheckingHealth,
  onUpdatePreferences,
  onRefreshHealth,
  onStartResearch,
}: SettingsProfileProps) {
  const [savedNotice, setSavedNotice] = useState(false);

  const applyChange = (patch: Partial<WorkspacePreferences>) => {
    onUpdatePreferences({ ...preferences, ...patch });
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 1800);
  };

  const handleResetDefaults = () => {
    onUpdatePreferences(DEFAULT_WORKSPACE_PREFERENCES);
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 1800);
  };

  return (
    <main className="mx-auto max-w-6xl px-4 sm:px-6 py-8 sm:py-10 space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div className="space-y-1.5">
          <h1
            className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-slate-50"
            style={{ textWrap: 'balance' }}
          >
            Workspace Settings &amp; System Profile
          </h1>
          <p className="text-sm text-slate-400">
            Configure research defaults saved in your browser and inspect live backend runtime
            capabilities.
          </p>
        </div>

        <div className="flex items-center gap-3">
          {savedNotice && (
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-300">
              <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Preferences saved</span>
            </span>
          )}
          <button
            type="button"
            onClick={onStartResearch}
            className="rounded-lg bg-gradient-to-r from-violet-600 via-blue-600 to-cyan-600 px-4 py-2 text-xs font-semibold text-white hover:brightness-110 transition-all whitespace-nowrap shrink-0"
          >
            Open Workspace
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-7 items-start">
        {/* Left: Workspace Preferences */}
        <section className="lg:col-span-7 nexus-panel rounded-xl p-5 sm:p-7 space-y-6">
          <div className="flex items-center justify-between gap-3 border-b border-slate-800/80 pb-4">
            <div className="flex items-center gap-2.5">
              <Sliders className="w-4 h-4 text-cyan-400" aria-hidden="true" />
              <h2 className="font-display text-base font-semibold text-slate-100">
                Research &amp; Interface Defaults
              </h2>
            </div>

            <button
              type="button"
              onClick={handleResetDefaults}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-slate-100 transition-colors whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Reset Defaults</span>
            </button>
          </div>

          {/* Default Depth */}
          <div className="space-y-2.5">
            <p className="text-xs font-semibold text-slate-200">Default Research Depth</p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {DEPTH_CHOICES.map((opt) => {
                const active = preferences.defaultDepth === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => applyChange({ defaultDepth: opt.id })}
                    className={`rounded-lg border px-3.5 py-3 text-left transition-colors ${
                      active
                        ? 'border-cyan-400/80 bg-blue-950/50 text-white'
                        : 'border-slate-800 bg-[#060A15] text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    <div className="text-xs font-semibold">{opt.label}</div>
                    <div className="mt-0.5 font-mono text-[11px] text-slate-400">{opt.note}</div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Default Mode */}
          <div className="space-y-2.5">
            <p className="text-xs font-semibold text-slate-200">Default Analytical Mode</p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {MODE_CHOICES.map((opt) => {
                const active = preferences.defaultMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => applyChange({ defaultMode: opt.id })}
                    className={`rounded-lg border px-3.5 py-3 text-left transition-colors ${
                      active
                        ? 'border-violet-400/80 bg-violet-950/45 text-white'
                        : 'border-slate-800 bg-[#060A15] text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    <div className="text-xs font-semibold">{opt.label}</div>
                    <div className="mt-0.5 text-[11px] text-slate-400 leading-snug">{opt.note}</div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Voice Language */}
          <div className="space-y-2">
            <label
              htmlFor="settings-voice-language"
              className="block text-xs font-semibold text-slate-200"
            >
              Default Speech Recognition Language
            </label>
            <select
              id="settings-voice-language"
              value={preferences.voiceLanguage}
              onChange={(e) => applyChange({ voiceLanguage: e.target.value })}
              className="w-full sm:w-72 rounded-lg border border-slate-700/80 bg-[#060A15] px-3.5 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
            >
              {VOICE_LANGUAGE_OPTIONS.map((lang) => (
                <option key={lang.code} value={lang.code}>
                  {lang.nativeLabel ? `${lang.label} (${lang.nativeLabel})` : lang.label}
                </option>
              ))}
            </select>
          </div>

          {/* Behavior Toggles */}
          <div className="space-y-3 pt-3 border-t border-slate-800/80">
            <label className="flex items-start justify-between gap-4 rounded-lg border border-slate-800/80 bg-[#060A15]/75 p-4 cursor-pointer hover:border-slate-700">
              <div className="space-y-0.5">
                <span className="block text-xs font-semibold text-slate-100">
                  Auto-Open Completed Report
                </span>
                <span className="block text-xs text-slate-400">
                  Automatically transition from the Live Pipeline view to the structured Report once
                  all six agents complete.
                </span>
              </div>
              <input
                type="checkbox"
                checked={preferences.autoOpenCompletedReport}
                onChange={(e) => applyChange({ autoOpenCompletedReport: e.target.checked })}
                className="mt-0.5 h-4 w-4 rounded border-slate-600 bg-slate-900 accent-cyan-500"
              />
            </label>

            <label className="flex items-start justify-between gap-4 rounded-lg border border-slate-800/80 bg-[#060A15]/75 p-4 cursor-pointer hover:border-slate-700">
              <div className="space-y-0.5">
                <span className="block text-xs font-semibold text-slate-100">
                  Compact Desktop Sidebar
                </span>
                <span className="block text-xs text-slate-400">
                  Keep the workspace navigation rail collapsed to icon-only mode on desktop screens.
                </span>
              </div>
              <input
                type="checkbox"
                checked={preferences.sidebarCollapsed}
                onChange={(e) => applyChange({ sidebarCollapsed: e.target.checked })}
                className="mt-0.5 h-4 w-4 rounded border-slate-600 bg-slate-900 accent-cyan-500"
              />
            </label>
          </div>
        </section>

        {/* Right: Live Server System Profile */}
        <aside className="lg:col-span-5 nexus-panel rounded-xl p-5 sm:p-7 space-y-5">
          <div className="flex items-center justify-between gap-3 border-b border-slate-800/80 pb-4">
            <div className="flex items-center gap-2.5">
              <Cpu className="w-4 h-4 text-violet-400" aria-hidden="true" />
              <h2 className="font-display text-base font-semibold text-slate-100">
                Server Runtime Profile
              </h2>
            </div>

            <button
              type="button"
              disabled={isCheckingHealth}
              onClick={onRefreshHealth}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-[#060913] px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${isCheckingHealth ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>Re-check</span>
            </button>
          </div>

          {!health ? (
            <div className="rounded-lg border border-slate-800 bg-[#060913] p-5 text-xs text-slate-400">
              Runtime diagnostics are currently unavailable. Click Re-check to query `/api/health`.
            </div>
          ) : (
            <div className="space-y-4 text-xs">
              <dl className="divide-y divide-slate-800/80 border-y border-slate-800/80">
                <div className="py-3 flex items-center justify-between gap-3">
                  <dt className="text-slate-400 flex items-center gap-2">
                    <ShieldCheck className="w-3.5 h-3.5 text-blue-400" aria-hidden="true" />
                    <span>Gemini API Secret</span>
                  </dt>
                  <dd
                    className={`font-medium ${
                      health.geminiConfigured ? 'text-emerald-300' : 'text-amber-300'
                    }`}
                  >
                    {health.geminiConfigured ? 'Configured (Server-Side)' : 'Missing Secret'}
                  </dd>
                </div>

                <div className="py-3 flex items-center justify-between gap-3">
                  <dt className="text-slate-400 flex items-center gap-2">
                    <Cpu className="w-3.5 h-3.5 text-violet-400" aria-hidden="true" />
                    <span>Model Routing</span>
                  </dt>
                  <dd className="font-mono text-right text-slate-200">
                    {health.geminiPrimaryModel ?? 'gemini-4-hydrogen'}
                    {health.geminiFallbackModel ? ` -> ${health.geminiFallbackModel}` : ''}
                  </dd>
                </div>

                <div className="py-3 flex items-center justify-between gap-3">
                  <dt className="text-slate-400 flex items-center gap-2">
                    <Globe className="w-3.5 h-3.5 text-cyan-400" aria-hidden="true" />
                    <span>Web Retrieval Engine</span>
                  </dt>
                  <dd className="text-right text-slate-200">
                    {health.tavilyConfigured
                      ? 'Tavily + Grounding + OpenAlex'
                      : 'Google Grounding + OpenAlex/Wiki'}
                  </dd>
                </div>

                <div className="py-3 flex items-center justify-between gap-3">
                  <dt className="text-slate-400 flex items-center gap-2">
                    <Database className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
                    <span>Checkpoint Storage</span>
                  </dt>
                  <dd className="font-mono text-right text-slate-200 tabular-nums">
                    {health.persistenceBackend === 'postgres' ? 'Neon PostgreSQL' : 'Local SQLite'}
                    {typeof health.databaseLatencyMs === 'number'
                      ? ` (${health.databaseLatencyMs} ms)`
                      : ''}
                  </dd>
                </div>

                <div className="py-3 flex items-center justify-between gap-3">
                  <dt className="text-slate-400 flex items-center gap-2">
                    <Sliders className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                    <span>Orchestration Guardrails</span>
                  </dt>
                  <dd className="font-mono text-right text-slate-200 tabular-nums">
                    {Math.round(health.agentTimeoutMs / 1000)}s timeout · max {health.maxCycles}{' '}
                    cycles · {health.autoRetryAttempts ?? 2} retries
                  </dd>
                </div>
              </dl>

              {health.environmentWarnings && health.environmentWarnings.length > 0 && (
                <div className="rounded-lg border border-amber-500/35 bg-amber-950/25 p-3.5 space-y-1.5 text-amber-200">
                  <div className="flex items-center gap-1.5 font-semibold">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
                    <span>Environment Notices</span>
                  </div>
                  <ul className="list-disc list-inside space-y-1 text-amber-100/85">
                    {health.environmentWarnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="rounded-lg border border-slate-800/80 bg-[#060913]/80 p-3.5 space-y-1.5 text-slate-400 leading-relaxed">
                <p className="font-semibold text-slate-200">Workspace Security &amp; Scope</p>
                <p>
                  All LLM and web-search API keys are managed exclusively via server environment
                  secrets and never enter browser code. NexusAI operates as a unified single-tenant
                  research workspace without requiring user account login.
                </p>
              </div>
            </div>
          )}
        </aside>
      </div>
    </main>
  );
}
