import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import {
  AlertCircle,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Eraser,
  ExternalLink,
  Globe,
  Loader2,
  Mic,
  RefreshCw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Square,
  X,
} from 'lucide-react';
import { SessionStatusIndicator } from './StatusBadge';
import {
  useSpeechRecognition,
  VOICE_LANGUAGE_OPTIONS,
  type MicPermissionState,
  type VoiceRecognitionState,
} from '../hooks/useSpeechRecognition';
import {
  DEFAULT_WORKSPACE_PREFERENCES,
  type ResearchDepth,
  type ResearchMode,
  type ResearchSession,
  type SystemHealthStatus,
  type WorkspacePreferences,
} from '../types/research';

interface ResearchWorkspaceProps {
  health: SystemHealthStatus | null;
  preferences?: WorkspacePreferences;
  recentSessions: ResearchSession[];
  isLoadingSessions?: boolean;
  initialPrompt?: string;
  onConsumeInitialPrompt?: () => void;
  isSubmitting: boolean;
  submitError: string | null;
  onSubmitResearch: (params: {
    question: string;
    depth: ResearchDepth;
    mode: ResearchMode;
  }) => Promise<void>;
  onOpenSession: (session: ResearchSession) => void;
  onViewAllHistory: () => void;
  onOpenSettings?: () => void;
}

const EXAMPLE_QUESTIONS: Array<{ tag: string; prompt: string }> = [
  {
    tag: 'Compact · Hardware',
    prompt: 'Compare Rust vs. Go memory safety guarantees and production runtime overhead.',
  },
  {
    tag: 'Standard · Energy',
    prompt:
      'What are the primary technical and economic bottlenecks for solid-state EV batteries reaching mass automotive commercialization by 2028?',
  },
  {
    tag: 'Standard · Enterprise AI',
    prompt:
      'How are open-weight reasoning LLMs comparing against proprietary frontier models on coding, latency, and enterprise TCO in 2025–2026?',
  },
  {
    tag: 'Extended Multi-Part · Architecture',
    prompt:
      'Evaluate transitioning enterprise data platforms to open lakehouse architectures in 2026:\n1) Compare Apache Iceberg vs. Delta Lake on metadata scalability and multi-engine ACID isolation.\n2) Quantify compute-storage latency overhead for BI dashboards vs. streaming ML pipelines.\n3) Assess EU AI Act lineage compliance gaps and engineering break-even timelines.',
  },
];

const DEPTH_OPTIONS: Array<{ id: ResearchDepth; label: string; badge: string; detail: string }> = [
  {
    id: 'quick',
    label: 'Quick',
    badge: '2 queries · 1 cycle',
    detail: 'Rapid factual synthesis & initial URL audit',
  },
  {
    id: 'standard',
    label: 'Standard',
    badge: '3 queries · Up to 2 cycles',
    detail: 'Balanced depth with cross-source verification',
  },
  {
    id: 'deep',
    label: 'Deep',
    badge: '4 queries · Up to 2 cycles',
    detail: 'Exhaustive multi-angle audit & refinement',
  },
];

const MODE_OPTIONS: Array<{ id: ResearchMode; label: string; detail: string }> = [
  {
    id: 'balanced',
    label: 'Balanced',
    detail: 'Empirical metrics, industry reporting & policy context',
  },
  {
    id: 'academic',
    label: 'Comprehensive & Academic',
    detail: 'Peer-reviewed studies, methodologies & primary benchmarks',
  },
  {
    id: 'market',
    label: 'Market & Strategy',
    detail: 'Commercial adoption, economics, TCO & regulation',
  },
];

const SOURCE_PREFERENCE_OPTIONS = [
  'Peer-reviewed papers & preprints',
  'Official technical docs & filings',
  'Independent benchmarks',
  'Regulatory & market reports',
];

const MAX_QUESTION_CHARS = 8000;
const MIN_QUESTION_CHARS = 10;

function describePromptScale(charCount: number): string {
  if (charCount === 0) return 'Supports quick queries up to multi-part 8,000-char briefs';
  if (charCount <= 160) return 'Compact prompt';
  if (charCount <= 800) return 'Standard investigation';
  return 'Extended multi-part brief';
}

function formatRelativeDate(iso: string): string {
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

function formatVoiceStateLabel(state: VoiceRecognitionState): string {
  switch (state) {
    case 'requesting_permission':
      return 'Requesting permission';
    case 'listening':
      return 'Listening';
    case 'processing':
      return 'Processing speech';
    case 'completed':
      return 'Transcription completed';
    case 'stopped':
      return 'Recording stopped';
    case 'error':
      return 'Microphone notice';
    case 'ready':
    default:
      return 'Ready';
  }
}

function formatPermissionLabel(permission: MicPermissionState): string {
  switch (permission) {
    case 'granted':
      return 'Permission: Granted';
    case 'denied':
      return 'Permission: Denied';
    case 'unsupported':
      return 'Browser unsupported';
    case 'unavailable':
      return 'Mic unavailable';
    case 'prompt':
    default:
      return 'Permission: Prompt on click';
  }
}

export function ResearchWorkspace({
  health,
  preferences = DEFAULT_WORKSPACE_PREFERENCES,
  recentSessions,
  isLoadingSessions = false,
  initialPrompt,
  onConsumeInitialPrompt,
  isSubmitting,
  submitError,
  onSubmitResearch,
  onOpenSession,
  onViewAllHistory,
  onOpenSettings,
}: ResearchWorkspaceProps) {
  const [question, setQuestion] = useState('');
  const [depth, setDepth] = useState<ResearchDepth>(preferences.defaultDepth);
  const [mode, setMode] = useState<ResearchMode>(preferences.defaultMode);
  const [voiceLang, setVoiceLang] = useState<string>(preferences.voiceLanguage);
  const [hasCustomizedConfig, setHasCustomizedConfig] = useState(false);
  const [selectedSources, setSelectedSources] = useState<string[]>([]);
  const [constraintsText, setConstraintsText] = useState('');
  const [showAdvancedOptions, setShowAdvancedOptions] = useState(true);
  const [validationError, setValidationError] = useState<string | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const submitLockRef = useRef(false);
  const preRecordingTextRef = useRef('');

  useEffect(() => {
    if (!hasCustomizedConfig) {
      setDepth(preferences.defaultDepth);
      setMode(preferences.defaultMode);
      setVoiceLang(preferences.voiceLanguage);
    }
  }, [hasCustomizedConfig, preferences.defaultDepth, preferences.defaultMode, preferences.voiceLanguage]);

  useEffect(() => {
    if (initialPrompt && initialPrompt.trim()) {
      setQuestion(initialPrompt.slice(0, MAX_QUESTION_CHARS));
      setValidationError(null);
      onConsumeInitialPrompt?.();
      textareaRef.current?.focus();
    }
  }, [initialPrompt, onConsumeInitialPrompt]);

  const handleSessionTranscriptChange = useCallback((sessionTranscript: string) => {
    const base = preRecordingTextRef.current.trimEnd();
    const cleanSpeech = sessionTranscript.trim();
    const combined = [base, cleanSpeech].filter(Boolean).join(' ');
    setQuestion(combined.slice(0, MAX_QUESTION_CHARS));
    setValidationError(null);
  }, []);

  const handleSessionCancelled = useCallback(() => {
    setQuestion(preRecordingTextRef.current);
  }, []);

  const {
    voiceState,
    permissionState,
    interimTranscript,
    voiceError,
    errorKind,
    isAvailable: isVoiceAvailable,
    startListening,
    stopListening,
    cancelListening,
    retryPermission,
    dismissVoiceError,
  } = useSpeechRecognition({
    language: voiceLang,
    onSessionTranscriptChange: handleSessionTranscriptChange,
    onSessionCancelled: handleSessionCancelled,
  });

  const handleStartVoice = useCallback(() => {
    preRecordingTextRef.current = question;
    void startListening();
  }, [question, startListening]);

  const handleToggleVoice = useCallback(() => {
    if (voiceState === 'listening' || voiceState === 'requesting_permission') {
      stopListening();
    } else if (voiceState !== 'processing') {
      handleStartVoice();
    }
  }, [handleStartVoice, stopListening, voiceState]);

  const handleRetryPermission = useCallback(() => {
    preRecordingTextRef.current = question;
    void retryPermission();
  }, [question, retryPermission]);

  const toggleSourcePreference = (pref: string) => {
    setSelectedSources((prev) =>
      prev.includes(pref) ? prev.filter((item) => item !== pref) : [...prev, pref]
    );
  };

  const composedPayloadQuestion = useMemo(() => {
    const base = question.trim();
    const extras: string[] = [];
    if (selectedSources.length > 0) {
      extras.push(`Source focus: ${selectedSources.join(', ')}.`);
    }
    const cleanConstraint = constraintsText.trim();
    if (cleanConstraint) {
      extras.push(`Constraints: ${cleanConstraint}`);
    }
    if (extras.length === 0 || base.length === 0) {
      return base;
    }
    return `${base}\n\n${extras.join(' ')}`;
  }, [constraintsText, question, selectedSources]);

  const submitQuestion = useCallback(async () => {
    if (submitLockRef.current || isSubmitting) return;
    if (voiceState === 'listening') {
      stopListening();
    }

    const baseTrimmed = question.trim();
    if (baseTrimmed.length < MIN_QUESTION_CHARS) {
      setValidationError(
        `Enter a clear research question of at least ${MIN_QUESTION_CHARS} characters.`
      );
      textareaRef.current?.focus();
      return;
    }
    if (composedPayloadQuestion.length > MAX_QUESTION_CHARS) {
      setValidationError(
        `Combined question and constraints must be ${MAX_QUESTION_CHARS} characters or fewer (currently ${composedPayloadQuestion.length}).`
      );
      textareaRef.current?.focus();
      return;
    }

    setValidationError(null);
    submitLockRef.current = true;
    try {
      await onSubmitResearch({ question: composedPayloadQuestion, depth, mode });
    } finally {
      submitLockRef.current = false;
    }
  }, [
    composedPayloadQuestion,
    depth,
    isSubmitting,
    mode,
    onSubmitResearch,
    question,
    stopListening,
    voiceState,
  ]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    await submitQuestion();
  };

  const handleTextareaKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      void submitQuestion();
    }
  };

  const handleClearQuestion = () => {
    if (voiceState === 'listening' || voiceState === 'requesting_permission') {
      cancelListening();
    }
    preRecordingTextRef.current = '';
    setQuestion('');
    setSelectedSources([]);
    setConstraintsText('');
    setValidationError(null);
    dismissVoiceError();
    textareaRef.current?.focus();
  };

  const isRecordingActive =
    voiceState === 'listening' || voiceState === 'requesting_permission';
  const totalPayloadLen = composedPayloadQuestion.length;
  const displayError = validationError || submitError;
  const geminiMissing = health !== null && !health.geminiConfigured;
  const standaloneUrl = typeof window !== 'undefined' ? window.location.href : '';

  return (
    <main className="mx-auto max-w-7xl px-4 sm:px-6 py-8 sm:py-10 space-y-8">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div className="space-y-1.5">
          <h1
            className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-slate-50"
            style={{ textWrap: 'balance' }}
          >
            Research Workspace
          </h1>
          <p className="text-sm text-slate-400">
            Configure your investigation scope, dictate or enter your research question, and dispatch
            all six specialized agents.
          </p>
        </div>

        <div className="flex items-center gap-2 text-xs text-slate-400">
          <span>Quick submit:</span>
          <kbd className="rounded border border-slate-700/80 bg-[#0B1120] px-2 py-0.5 font-mono text-[11px] text-slate-200">
            Ctrl + Enter
          </kbd>
        </div>
      </div>

      {geminiMissing && (
        <div
          role="alert"
          className="rounded-xl border border-amber-500/40 bg-amber-950/30 p-4 flex items-start gap-3"
        >
          <AlertCircle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-1 text-sm">
            <p className="font-semibold text-amber-200">GEMINI_API_KEY configuration required</p>
            <p className="text-amber-100/80">
              The backend server cannot execute reasoning until{' '}
              <code className="font-mono text-xs bg-amber-900/50 px-1.5 py-0.5 rounded">
                GEMINI_API_KEY
              </code>{' '}
              is configured in Settings &gt; Secrets.
            </p>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-7 items-start">
        {/* Left: Research Configuration Form */}
        <section className="lg:col-span-8 nexus-panel rounded-xl p-5 sm:p-8 space-y-7">
          <form onSubmit={handleSubmit} className="space-y-7">
            {/* 1. Large Research Question Input + Voice Dictation */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <label
                  htmlFor="research-question-input"
                  className="text-sm font-semibold text-slate-100"
                >
                  Research Question
                </label>

                <div className="flex flex-wrap items-center gap-3">
                  {/* Voice Language Selector (English, Hindi, Kannada) */}
                  <div className="inline-flex items-center gap-1.5">
                    <Globe className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                    <label htmlFor="voice-language-select" className="sr-only">
                      Voice recognition language
                    </label>
                    <select
                      id="voice-language-select"
                      value={voiceLang}
                      onChange={(e) => {
                        setHasCustomizedConfig(true);
                        setVoiceLang(e.target.value);
                      }}
                      disabled={isRecordingActive || voiceState === 'processing' || isSubmitting}
                      className="rounded-md border border-slate-700/80 bg-[#060913] px-2.5 py-1 text-xs text-slate-200 focus:border-cyan-500 focus:outline-none disabled:opacity-60"
                    >
                      {VOICE_LANGUAGE_OPTIONS.map((lang) => (
                        <option key={lang.code} value={lang.code}>
                          {lang.nativeLabel ? `${lang.label} (${lang.nativeLabel})` : lang.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  {(question.length > 0 || selectedSources.length > 0 || constraintsText.length > 0) && (
                    <button
                      type="button"
                      onClick={handleClearQuestion}
                      disabled={isSubmitting}
                      className="inline-flex items-center gap-1 text-xs font-medium text-slate-400 hover:text-slate-100 transition-colors disabled:opacity-50"
                    >
                      <Eraser className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Clear</span>
                    </button>
                  )}

                  <div className="flex items-center gap-2 text-xs text-slate-400">
                    <span className="hidden sm:inline">{describePromptScale(totalPayloadLen)}</span>
                    <span className="hidden sm:inline" aria-hidden="true">·</span>
                    <span
                      className={`font-mono tabular-nums ${
                        totalPayloadLen > MAX_QUESTION_CHARS
                          ? 'text-rose-400'
                          : question.trim().length >= MIN_QUESTION_CHARS
                            ? 'text-slate-300'
                            : 'text-slate-500'
                      }`}
                    >
                      {totalPayloadLen} / {MAX_QUESTION_CHARS}
                    </span>
                  </div>
                </div>
              </div>

              <div className="relative">
                <textarea
                  ref={textareaRef}
                  id="research-question-input"
                  rows={6}
                  value={question}
                  maxLength={MAX_QUESTION_CHARS + 50}
                  onChange={(e) => {
                    setQuestion(e.target.value);
                    if (validationError) setValidationError(null);
                  }}
                  onKeyDown={handleTextareaKeyDown}
                  placeholder="Ask a multi-faceted question requiring live web evidence, cross-source comparison, contradiction checks, and source-linked reporting—or click the microphone to dictate..."
                  className={`w-full rounded-xl border bg-[#060A15] pl-4 pr-16 py-4 text-sm sm:text-base leading-relaxed text-slate-100 placeholder:text-slate-500 transition-colors focus:outline-none focus:ring-1 ${
                    voiceState === 'listening'
                      ? 'border-rose-500/80 focus:border-rose-500 focus:ring-rose-500/40'
                      : voiceState === 'requesting_permission'
                        ? 'border-amber-500/70 focus:border-amber-500 focus:ring-amber-500/30'
                        : 'border-slate-700/90 focus:border-cyan-500/80 focus:ring-cyan-500/30'
                  }`}
                />

                {/* Embedded Microphone Button */}
                <div className="absolute top-3.5 right-3.5 flex flex-col items-center">
                  <button
                    type="button"
                    onClick={handleToggleVoice}
                    disabled={isSubmitting || voiceState === 'processing'}
                    title={
                      voiceState === 'listening'
                        ? 'Stop recording voice question'
                        : voiceState === 'requesting_permission'
                          ? 'Requesting microphone permission...'
                          : voiceState === 'processing'
                            ? 'Processing speech...'
                            : 'Start voice recording'
                    }
                    aria-label={
                      voiceState === 'listening'
                        ? 'Stop voice recording'
                        : voiceState === 'requesting_permission'
                          ? 'Requesting microphone permission'
                          : voiceState === 'processing'
                            ? 'Processing speech transcription'
                            : 'Start voice recording'
                    }
                    aria-pressed={voiceState === 'listening'}
                    className={`relative inline-flex h-11 w-11 items-center justify-center rounded-xl border transition-all duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-400 disabled:opacity-50 ${
                      voiceState === 'listening'
                        ? 'border-rose-500/90 bg-rose-600/25 text-rose-200 hover:bg-rose-600/35'
                        : voiceState === 'requesting_permission' || voiceState === 'processing'
                          ? 'border-cyan-500/70 bg-cyan-950/60 text-cyan-300'
                          : voiceState === 'completed'
                            ? 'border-emerald-500/70 bg-emerald-950/40 text-emerald-300'
                            : voiceState === 'error'
                              ? 'border-amber-500/70 bg-amber-950/35 text-amber-300 hover:bg-amber-950/55'
                              : isVoiceAvailable
                                ? 'border-slate-700 bg-slate-900/90 text-slate-200 hover:border-cyan-500/80 hover:text-white'
                                : 'border-slate-800 bg-slate-900/60 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                    }`}
                  >
                    {voiceState === 'listening' && (
                      <span
                        className="absolute inset-0 rounded-xl border-2 border-rose-400/60 animate-ping opacity-50 pointer-events-none"
                        aria-hidden="true"
                      />
                    )}
                    {voiceState === 'listening' ? (
                      <Mic className="w-4 h-4 text-rose-300" aria-hidden="true" />
                    ) : voiceState === 'requesting_permission' || voiceState === 'processing' ? (
                      <Loader2 className="w-4 h-4 animate-spin text-cyan-300" aria-hidden="true" />
                    ) : voiceState === 'completed' ? (
                      <Check className="w-4 h-4 text-emerald-400" aria-hidden="true" />
                    ) : (
                      <Mic className="w-4 h-4" aria-hidden="true" />
                    )}
                  </button>
                </div>
              </div>

              {/* Voice Status Strip */}
              <div className="rounded-lg border border-slate-800/80 bg-[#060913]/85 px-3.5 py-2.5 space-y-2 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    {voiceState === 'listening' ? (
                      <>
                        <span
                          className="h-2 w-2 rounded-full bg-rose-500 animate-pulse shrink-0"
                          aria-hidden="true"
                        />
                        <span className="font-semibold text-rose-300 shrink-0">
                          {formatVoiceStateLabel(voiceState)}
                        </span>
                        <span className="text-slate-400 truncate">
                          {interimTranscript
                            ? `Live preview: “${interimTranscript}”`
                            : 'Speak clearly — live transcription streams into the editor'}
                        </span>
                      </>
                    ) : voiceState === 'requesting_permission' || voiceState === 'processing' ? (
                      <>
                        <Loader2
                          className="w-3.5 h-3.5 animate-spin text-cyan-400 shrink-0"
                          aria-hidden="true"
                        />
                        <span className="font-medium text-cyan-200">
                          {formatVoiceStateLabel(voiceState)}...
                        </span>
                      </>
                    ) : voiceState === 'completed' ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" aria-hidden="true" />
                        <span className="font-medium text-emerald-300">
                          {formatVoiceStateLabel(voiceState)}
                        </span>
                        <span className="text-slate-400">
                          · Review the transcript above before starting.
                        </span>
                      </>
                    ) : voiceState === 'stopped' ? (
                      <>
                        <Square className="w-3 h-3 text-slate-400 shrink-0" aria-hidden="true" />
                        <span className="font-medium text-slate-200">
                          {formatVoiceStateLabel(voiceState)}
                        </span>
                        <span className="text-slate-400">· {formatPermissionLabel(permissionState)}</span>
                      </>
                    ) : voiceState === 'error' ? (
                      <>
                        <AlertCircle className="w-3.5 h-3.5 text-amber-400 shrink-0" aria-hidden="true" />
                        <span className="font-medium text-amber-200">
                          {formatVoiceStateLabel(voiceState)}
                        </span>
                        <span className="text-slate-400">· {formatPermissionLabel(permissionState)}</span>
                      </>
                    ) : (
                      <>
                        <Mic className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />
                        <span className="font-medium text-slate-200">
                          {formatVoiceStateLabel(voiceState)}
                        </span>
                        <span className="text-slate-400">· {formatPermissionLabel(permissionState)}</span>
                      </>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {isRecordingActive ? (
                      <>
                        <button
                          type="button"
                          onClick={stopListening}
                          disabled={voiceState === 'requesting_permission'}
                          className="inline-flex items-center gap-1.5 rounded-md border border-rose-500/60 bg-rose-600/25 px-3 py-1.5 text-xs font-medium text-rose-100 hover:bg-rose-600/40 transition-colors disabled:opacity-50 whitespace-nowrap"
                        >
                          <Square className="w-3 h-3 fill-current" aria-hidden="true" />
                          <span>Stop Recording</span>
                        </button>
                        <button
                          type="button"
                          onClick={cancelListening}
                          className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white hover:border-slate-600 transition-colors whitespace-nowrap"
                        >
                          <X className="w-3 h-3" aria-hidden="true" />
                          <span>Cancel</span>
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={handleStartVoice}
                        disabled={isSubmitting || voiceState === 'processing'}
                        className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-cyan-500/70 hover:text-white transition-colors disabled:opacity-50 whitespace-nowrap"
                      >
                        <Mic className="w-3 h-3" aria-hidden="true" />
                        <span>Dictate Question</span>
                      </button>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-1.5 text-[11px] text-slate-500 border-t border-slate-800/70 pt-2">
                  <ShieldCheck className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />
                  <span>
                    Speech is processed locally by your browser&apos;s Web Speech API — NexusAI never
                    uploads or stores microphone audio.
                  </span>
                </div>
              </div>

              {voiceError && (
                <div
                  role="alert"
                  className="rounded-lg border border-amber-500/40 bg-amber-950/30 px-4 py-3 text-xs text-amber-100 space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-2">
                      <AlertCircle
                        className="w-4 h-4 text-amber-400 shrink-0 mt-0.5"
                        aria-hidden="true"
                      />
                      <span className="leading-relaxed">{voiceError}</span>
                    </div>
                    <button
                      type="button"
                      onClick={dismissVoiceError}
                      aria-label="Dismiss microphone notice"
                      className="text-amber-300 hover:text-white shrink-0"
                    >
                      <X className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5 pl-6">
                    <button
                      type="button"
                      onClick={handleRetryPermission}
                      className="inline-flex items-center gap-1.5 rounded-md border border-amber-400/50 bg-amber-900/40 px-3 py-1.5 text-xs font-medium text-amber-100 hover:bg-amber-900/70 transition-colors whitespace-nowrap"
                    >
                      <RefreshCw className="w-3 h-3" aria-hidden="true" />
                      <span>Retry Permission</span>
                    </button>

                    {errorKind === 'iframe_blocked' && standaloneUrl && (
                      <a
                        href={standaloneUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 rounded-md border border-cyan-400/50 bg-cyan-950/60 px-3 py-1.5 text-xs font-medium text-cyan-200 hover:text-white hover:border-cyan-400 transition-colors whitespace-nowrap"
                      >
                        <span>Open Standalone App</span>
                        <ExternalLink className="w-3 h-3" aria-hidden="true" />
                      </a>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* 2. Research Depth & Research Mode Configuration */}
            <div className="grid grid-cols-1 gap-6 pt-2 border-t border-slate-800/80">
              {/* Depth Selector */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-slate-100">Research Depth</span>
                  <span className="text-xs text-slate-400">Controls query count &amp; cycle budget</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {DEPTH_OPTIONS.map((opt) => {
                    const active = depth === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          setHasCustomizedConfig(true);
                          setDepth(opt.id);
                        }}
                        aria-pressed={active}
                        className={`rounded-xl border px-4 py-3 text-left transition-all duration-150 focus-visible:outline-2 focus-visible:outline-cyan-400 ${
                          active
                            ? 'border-cyan-400/80 bg-indigo-950/50 text-slate-50 shadow-sm shadow-indigo-950/40'
                            : 'border-slate-800 bg-[#060A15]/80 text-slate-300 hover:border-slate-700 hover:text-white'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold">{opt.label}</span>
                          <span className="font-mono text-[11px] text-cyan-300 tabular-nums">
                            {opt.badge}
                          </span>
                        </div>
                        <p className="mt-1 text-[11px] text-slate-400 leading-snug">{opt.detail}</p>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Mode Selector */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-slate-100">Research Mode</span>
                  <span className="text-xs text-slate-400">Analytical framing &amp; source weighting</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {MODE_OPTIONS.map((opt) => {
                    const active = mode === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          setHasCustomizedConfig(true);
                          setMode(opt.id);
                        }}
                        aria-pressed={active}
                        className={`rounded-xl border px-4 py-3 text-left transition-all duration-150 focus-visible:outline-2 focus-visible:outline-cyan-400 ${
                          active
                            ? 'border-indigo-400/80 bg-indigo-950/50 text-slate-50 shadow-sm shadow-indigo-950/40'
                            : 'border-slate-800 bg-[#060A15]/80 text-slate-300 hover:border-slate-700 hover:text-white'
                        }`}
                      >
                        <div className="text-xs font-semibold">{opt.label}</div>
                        <p className="mt-1 text-[11px] text-slate-400 leading-snug">{opt.detail}</p>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 3. Source Preferences & Optional Constraints */}
              <div className="rounded-xl border border-slate-800/80 bg-[#060A15]/60 p-4 space-y-4">
                <button
                  type="button"
                  onClick={() => setShowAdvancedOptions((prev) => !prev)}
                  className="flex w-full items-center justify-between text-left text-xs font-semibold text-slate-200 hover:text-white"
                >
                  <span className="inline-flex items-center gap-2">
                    <SlidersHorizontal className="w-3.5 h-3.5 text-cyan-400" aria-hidden="true" />
                    <span>Source Preferences &amp; Optional Constraints</span>
                  </span>
                  {showAdvancedOptions ? (
                    <ChevronUp className="w-4 h-4 text-slate-400" aria-hidden="true" />
                  ) : (
                    <ChevronDown className="w-4 h-4 text-slate-400" aria-hidden="true" />
                  )}
                </button>

                {showAdvancedOptions && (
                  <div className="space-y-4 pt-2 border-t border-slate-800/70">
                    <div className="space-y-2">
                      <span className="block text-xs font-medium text-slate-300">
                        Prioritized Source Types
                      </span>
                      <div className="flex flex-wrap gap-2">
                        {SOURCE_PREFERENCE_OPTIONS.map((pref) => {
                          const active = selectedSources.includes(pref);
                          return (
                            <button
                              key={pref}
                              type="button"
                              onClick={() => toggleSourcePreference(pref)}
                              aria-pressed={active}
                              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                                active
                                  ? 'border-cyan-400/70 bg-cyan-950/45 text-cyan-200'
                                  : 'border-slate-800 bg-[#0B1120] text-slate-400 hover:border-slate-700 hover:text-slate-200'
                              }`}
                            >
                              {active && <Check className="w-3 h-3 text-cyan-300" aria-hidden="true" />}
                              <span>{pref}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <label
                        htmlFor="research-constraints-input"
                        className="block text-xs font-medium text-slate-300"
                      >
                        Optional Timeframe, Geography, or Scope Constraints
                      </label>
                      <input
                        id="research-constraints-input"
                        type="text"
                        value={constraintsText}
                        maxLength={280}
                        onChange={(e) => {
                          setConstraintsText(e.target.value);
                          if (validationError) setValidationError(null);
                        }}
                        placeholder="e.g., Focus on 2025–2026 empirical benchmarks; exclude promotional press releases."
                        className="w-full rounded-lg border border-slate-800 bg-[#0B1120] px-3.5 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>

            {displayError && (
              <div
                role="alert"
                className="rounded-lg border border-rose-500/40 bg-rose-950/30 px-4 py-3 text-xs text-rose-200 flex items-start gap-2.5"
              >
                <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{displayError}</span>
              </div>
            )}

            <div className="pt-4 border-t border-slate-800/80 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
              <div className="text-xs text-slate-400 flex flex-wrap items-center gap-x-3 gap-y-1">
                <span>
                  Retrieval Engine:{' '}
                  <span className="text-slate-200 font-medium">
                    {health?.tavilyConfigured
                      ? 'Tavily Search + Grounding Fallback'
                      : 'Google Search Grounding + Open Web APIs'}
                  </span>
                </span>
                {onOpenSettings && (
                  <>
                    <span aria-hidden="true">·</span>
                    <button
                      type="button"
                      onClick={onOpenSettings}
                      className="text-cyan-300 hover:text-cyan-200 font-medium"
                    >
                      Configure Defaults
                    </button>
                  </>
                )}
              </div>

              <button
                type="submit"
                disabled={isSubmitting || geminiMissing}
                className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-violet-600 via-blue-600 to-cyan-600 px-6 py-2.5 text-sm font-semibold text-white shadow-sm shadow-blue-950/60 transition-all duration-150 hover:brightness-110 disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-400"
              >
                {isSubmitting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                    <span>Launching Pipeline...</span>
                  </>
                ) : (
                  <>
                    <span>Start Research</span>
                    <ArrowRight className="w-4 h-4" aria-hidden="true" />
                  </>
                )}
              </button>
            </div>
          </form>

          {/* 4. Suggested Research Questions */}
          <div className="pt-4 border-t border-slate-800/80 space-y-3">
            <p className="text-xs font-semibold text-slate-300">Suggested Research Questions</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {EXAMPLE_QUESTIONS.map((sample, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => {
                    if (isRecordingActive) cancelListening();
                    setQuestion(sample.prompt);
                    setValidationError(null);
                  }}
                  className="rounded-lg border border-slate-800/90 bg-[#060A15]/70 p-3 text-left transition-colors hover:border-indigo-500/60 hover:bg-slate-900/70 space-y-1"
                >
                  <span className="block text-[11px] font-medium text-cyan-300">{sample.tag}</span>
                  <span className="block text-xs text-slate-300 leading-snug line-clamp-2">
                    {sample.prompt}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </section>

        {/* Right: Recent Research Projects */}
        <aside className="lg:col-span-4 nexus-panel rounded-xl p-5 sm:p-6 space-y-5">
          <div className="flex items-center justify-between gap-4">
            <h2 className="font-display text-base font-semibold text-slate-100">
              Recent Sessions
            </h2>
            <button
              type="button"
              onClick={onViewAllHistory}
              className="text-xs font-medium text-cyan-300 hover:text-cyan-200 whitespace-nowrap shrink-0"
            >
              View All History
            </button>
          </div>

          {isLoadingSessions ? (
            <div className="space-y-3 border-t border-slate-800/80 pt-4 animate-pulse" aria-hidden="true">
              {Array.from({ length: 4 }).map((_, idx) => (
                <div key={idx} className="h-14 rounded-lg bg-slate-800/60" />
              ))}
            </div>
          ) : recentSessions.length === 0 ? (
            <div className="py-10 text-center space-y-2 border-t border-slate-800/70">
              <Search className="w-6 h-6 text-slate-500 mx-auto" aria-hidden="true" />
              <p className="text-sm font-medium text-slate-300">No research sessions yet</p>
              <p className="text-xs text-slate-400 max-w-xs mx-auto">
                Submit or dictate a research question to watch all six agents collaborate in real
                time.
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-slate-800/80 border-t border-slate-800/80">
              {recentSessions.slice(0, 6).map((session) => (
                <li key={session.id} className="py-3.5 first:pt-3.5 last:pb-0">
                  <button
                    type="button"
                    onClick={() => onOpenSession(session)}
                    className="w-full text-left group space-y-1.5 focus-visible:outline-2 focus-visible:outline-cyan-400 rounded"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <p className="text-sm font-medium text-slate-200 group-hover:text-cyan-300 transition-colors line-clamp-2">
                        {session.report?.title || session.question}
                      </p>
                      <SessionStatusIndicator status={session.status} />
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                      <span className="capitalize">{session.depth}</span>
                      <span aria-hidden="true">·</span>
                      <span className="capitalize">{session.mode}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">
                        {session.evidence?.sources.length ?? 0} sources
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{formatRelativeDate(session.createdAt)}</span>
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </aside>
      </div>
    </main>
  );
}
