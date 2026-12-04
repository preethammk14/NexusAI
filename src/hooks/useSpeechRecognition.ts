import { useCallback, useEffect, useRef, useState } from 'react';

export type VoiceRecognitionState =
  | 'ready'
  | 'requesting_permission'
  | 'listening'
  | 'processing'
  | 'completed'
  | 'stopped'
  | 'error';

export type MicPermissionState =
  | 'granted'
  | 'denied'
  | 'prompt'
  | 'unsupported'
  | 'unavailable';

export type VoiceErrorKind =
  | 'permission_denied'
  | 'iframe_blocked'
  | 'service_blocked'
  | 'missing_microphone'
  | 'insecure_context'
  | 'unsupported_browser'
  | 'no_speech'
  | 'network'
  | 'language_unsupported'
  | 'unknown';

export interface VoiceLanguageOption {
  code: string;
  label: string;
  nativeLabel?: string;
}

export const VOICE_LANGUAGE_OPTIONS: VoiceLanguageOption[] = [
  { code: 'en-US', label: 'English (US)' },
  { code: 'en-IN', label: 'English (India)' },
  { code: 'en-GB', label: 'English (UK)' },
  { code: 'hi-IN', label: 'Hindi', nativeLabel: 'हिन्दी' },
  { code: 'kn-IN', label: 'Kannada', nativeLabel: 'ಕನ್ನಡ' },
];

interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence: number;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike extends Event {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionErrorEventLike extends Event {
  error: string;
  message?: string;
}

interface SpeechRecognitionInstanceLike extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onstart: ((this: SpeechRecognitionInstanceLike, ev: Event) => void) | null;
  onresult: ((this: SpeechRecognitionInstanceLike, ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((this: SpeechRecognitionInstanceLike, ev: SpeechRecognitionErrorEventLike) => void) | null;
  onend: ((this: SpeechRecognitionInstanceLike, ev: Event) => void) | null;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionInstanceLike;

function getSpeechRecognitionConstructor(): SpeechRecognitionConstructor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

function isSecureVoiceContext(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.isSecureContext ||
    window.location.hostname === 'localhost' ||
    window.location.hostname === '127.0.0.1'
  );
}

function isEmbeddedInIframe(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

function isIframeMicPolicyDisallowed(): boolean {
  if (typeof document === 'undefined') return false;
  const doc = document as unknown as {
    featurePolicy?: { allowsFeature?: (feature: string) => boolean };
    permissionsPolicy?: { allowsFeature?: (feature: string) => boolean };
  };
  const policy = doc.permissionsPolicy ?? doc.featurePolicy;
  if (policy && typeof policy.allowsFeature === 'function') {
    try {
      return !policy.allowsFeature('microphone');
    } catch {
      return false;
    }
  }
  return false;
}

function releaseMediaStream(stream: MediaStream | null) {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // ignore track stop failure
    }
  }
}

export interface UseSpeechRecognitionOptions {
  language: string;
  onSessionTranscriptChange: (transcript: string) => void;
  onSessionCancelled: () => void;
}

export function useSpeechRecognition({
  language,
  onSessionTranscriptChange,
  onSessionCancelled,
}: UseSpeechRecognitionOptions) {
  const isBrowserSupported = getSpeechRecognitionConstructor() !== null;
  const isSecureContext = isSecureVoiceContext();
  const isInIframe = isEmbeddedInIframe();

  const [voiceState, setVoiceState] = useState<VoiceRecognitionState>('ready');
  const [permissionState, setPermissionState] = useState<MicPermissionState>(() => {
    if (!isSecureContext) return 'unavailable';
    if (!isBrowserSupported) return 'unsupported';
    return 'prompt';
  });
  const [interimTranscript, setInterimTranscript] = useState('');
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [errorKind, setErrorKind] = useState<VoiceErrorKind | null>(null);

  const recognitionRef = useRef<SpeechRecognitionInstanceLike | null>(null);
  const activeStreamRef = useRef<MediaStream | null>(null);
  const onTranscriptChangeRef = useRef(onSessionTranscriptChange);
  const onCancelledRef = useRef(onSessionCancelled);

  const finalTextRef = useRef('');
  const interimTextRef = useRef('');
  const stopModeRef = useRef<'none' | 'stop' | 'cancel'>('none');
  const hadRecognitionErrorRef = useRef(false);
  const micProbeSucceededRef = useRef(false);
  const stateTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const permissionStatusRef = useRef<PermissionStatus | null>(null);

  onTranscriptChangeRef.current = onSessionTranscriptChange;
  onCancelledRef.current = onSessionCancelled;

  const clearStateTimer = () => {
    if (stateTimerRef.current) {
      clearTimeout(stateTimerRef.current);
      stateTimerRef.current = null;
    }
  };

  const cleanupMediaAndRecognition = useCallback(() => {
    releaseMediaStream(activeStreamRef.current);
    activeStreamRef.current = null;

    if (recognitionRef.current) {
      try {
        recognitionRef.current.onstart = null;
        recognitionRef.current.onresult = null;
        recognitionRef.current.onerror = null;
        recognitionRef.current.onend = null;
        recognitionRef.current.abort();
      } catch {
        // ignore abort failures during cleanup
      }
      recognitionRef.current = null;
    }
  }, []);

  const syncBrowserPermissionState = useCallback(async (): Promise<MicPermissionState> => {
    if (!isSecureVoiceContext()) {
      setPermissionState('unavailable');
      return 'unavailable';
    }
    if (!getSpeechRecognitionConstructor()) {
      setPermissionState('unsupported');
      return 'unsupported';
    }
    if (isEmbeddedInIframe() && isIframeMicPolicyDisallowed()) {
      setPermissionState('unavailable');
      return 'unavailable';
    }
    if (typeof navigator !== 'undefined' && navigator.permissions?.query) {
      try {
        const status = await navigator.permissions.query({
          name: 'microphone' as PermissionName,
        });
        permissionStatusRef.current = status;
        const mapped: MicPermissionState =
          status.state === 'granted'
            ? 'granted'
            : status.state === 'denied'
              ? 'denied'
              : 'prompt';
        setPermissionState(mapped);

        if (mapped === 'granted') {
          // Clear any stale permission-denied banner automatically once granted
          setVoiceError((prev) =>
            errorKind === 'permission_denied' || errorKind === 'iframe_blocked' ? null : prev
          );
          setErrorKind((prev) =>
            prev === 'permission_denied' || prev === 'iframe_blocked' ? null : prev
          );
          setVoiceState((prev) => (prev === 'error' ? 'ready' : prev));
        }

        status.onchange = () => {
          const nextState: MicPermissionState =
            status.state === 'granted'
              ? 'granted'
              : status.state === 'denied'
                ? 'denied'
                : 'prompt';
          setPermissionState(nextState);
          if (nextState === 'granted') {
            setVoiceError(null);
            setErrorKind(null);
            setVoiceState((curr) => (curr === 'error' ? 'ready' : curr));
          }
        };
        return mapped;
      } catch {
        // Safari and some browsers do not support permissions.query({ name: 'microphone' })
      }
    }
    return 'prompt';
  }, [errorKind]);

  useEffect(() => {
    void syncBrowserPermissionState();
    return () => {
      clearStateTimer();
      cleanupMediaAndRecognition();
      if (permissionStatusRef.current) {
        permissionStatusRef.current.onchange = null;
      }
    };
  }, [cleanupMediaAndRecognition, syncBrowserPermissionState]);

  const startListening = useCallback(async () => {
    clearStateTimer();
    setVoiceError(null);
    setErrorKind(null);

    if (!isSecureVoiceContext()) {
      setPermissionState('unavailable');
      setErrorKind('insecure_context');
      setVoiceError(
        'Voice input requires a secure HTTPS or localhost origin. Open the published HTTPS URL to use microphone transcription.'
      );
      setVoiceState('error');
      return;
    }

    const SpeechRec = getSpeechRecognitionConstructor();
    if (!SpeechRec) {
      setPermissionState('unsupported');
      setErrorKind('unsupported_browser');
      setVoiceError(
        'This browser does not support Web Speech API transcription. Use Google Chrome, Microsoft Edge, or Safari, or type your question directly.'
      );
      setVoiceState('error');
      return;
    }

    if (isEmbeddedInIframe() && isIframeMicPolicyDisallowed()) {
      setPermissionState('unavailable');
      setErrorKind('iframe_blocked');
      setVoiceError(
        'Microphone access is blocked by the host preview iframe permissions policy. Open the standalone or published app URL in a new tab to use voice input.'
      );
      setVoiceState('error');
      return;
    }

    cleanupMediaAndRecognition();
    micProbeSucceededRef.current = false;

    // Request / verify microphone permission directly on user click via getUserMedia when supported
    if (typeof navigator !== 'undefined' && navigator.mediaDevices?.getUserMedia) {
      setVoiceState('requesting_permission');
      let probeStream: MediaStream | null = null;
      try {
        probeStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        activeStreamRef.current = probeStream;
        micProbeSucceededRef.current = true;
        setPermissionState('granted');
        setVoiceError(null);
        setErrorKind(null);
      } catch (err) {
        const domErr = err as { name?: string; message?: string };
        const name = domErr?.name ?? '';
        const msg = (domErr?.message ?? '').toLowerCase();

        if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
          setPermissionState('unavailable');
          setErrorKind('missing_microphone');
          setVoiceError(
            'No microphone device was detected. Connect a microphone or check your system audio input settings.'
          );
          setVoiceState('error');
          return;
        }

        if (name === 'NotReadableError' || name === 'TrackStartError') {
          setPermissionState('unavailable');
          setErrorKind('missing_microphone');
          setVoiceError(
            'Your microphone is currently busy or unreadable by another application. Close other audio apps and retry.'
          );
          setVoiceState('error');
          return;
        }

        const queriedPerm = await syncBrowserPermissionState();
        const policyRestricted =
          msg.includes('permissions policy') ||
          msg.includes('feature policy') ||
          msg.includes('not allowed in this document') ||
          (isEmbeddedInIframe() && queriedPerm === 'granted');

        if (policyRestricted) {
          setPermissionState('unavailable');
          setErrorKind('iframe_blocked');
          setVoiceError(
            'The embedded preview frame prevented microphone capture even though browser permission is allowed. Open the standalone or published app URL in a new tab to test voice input.'
          );
        } else {
          setPermissionState('denied');
          setErrorKind('permission_denied');
          setVoiceError(
            isEmbeddedInIframe()
              ? 'Microphone access was blocked by the browser or preview frame. Confirm microphone is set to Allow for both this site and the host tab, or open the standalone app URL.'
              : 'Microphone permission was denied. Set Microphone to Allow in your browser address bar settings, then click Retry Permission.'
          );
        }
        setVoiceState('error');
        return;
      } finally {
        // Release microphone hardware tracks immediately so SpeechRecognition has exclusive audio access
        releaseMediaStream(probeStream);
        activeStreamRef.current = null;
      }
    }

    const recognition = new SpeechRec();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;
    recognition.lang = language || 'en-US';

    finalTextRef.current = '';
    interimTextRef.current = '';
    stopModeRef.current = 'none';
    hadRecognitionErrorRef.current = false;

    recognition.onstart = () => {
      setVoiceError(null);
      setErrorKind(null);
      setInterimTranscript('');
      setVoiceState('listening');
    };

    recognition.onresult = (event: SpeechRecognitionEventLike) => {
      let interim = '';
      let addedFinal = '';

      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        const text = res[0]?.transcript ?? '';
        if (!text) continue;
        if (res.isFinal) {
          addedFinal += `${text.trim()} `;
        } else {
          interim += text;
        }
      }

      if (addedFinal.trim()) {
        const cleanFinal = addedFinal.trim();
        finalTextRef.current = finalTextRef.current
          ? `${finalTextRef.current} ${cleanFinal}`
          : cleanFinal;
      }

      const cleanInterim = interim.trim();
      interimTextRef.current = cleanInterim;
      setInterimTranscript(cleanInterim);

      const combinedSessionText = [finalTextRef.current, cleanInterim].filter(Boolean).join(' ');
      if (stopModeRef.current !== 'cancel') {
        onTranscriptChangeRef.current(combinedSessionText);
      }
    };

    recognition.onerror = (event: SpeechRecognitionErrorEventLike) => {
      if (event.error === 'aborted' || stopModeRef.current === 'cancel') {
        return;
      }

      hadRecognitionErrorRef.current = true;
      setInterimTranscript('');
      interimTextRef.current = '';
      recognitionRef.current = null;

      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        if (micProbeSucceededRef.current) {
          // Hardware mic access was just granted, so Web Speech Recognition service/policy itself was blocked
          if (isEmbeddedInIframe()) {
            setErrorKind('iframe_blocked');
            setVoiceError(
              'Microphone hardware is allowed, but speech recognition is restricted inside this embedded preview iframe. Open the standalone or published app URL in a new tab.'
            );
          } else {
            setErrorKind('service_blocked');
            setVoiceError(
              'Microphone access is granted, but your browser speech recognition service is disabled or blocked (for example, in privacy-hardened browsers). Try Chrome or Edge.'
            );
          }
        } else if (isEmbeddedInIframe() && isIframeMicPolicyDisallowed()) {
          setPermissionState('unavailable');
          setErrorKind('iframe_blocked');
          setVoiceError(
            'The preview host iframe blocked microphone access. Open the standalone or published app URL in a new tab.'
          );
        } else {
          setPermissionState('denied');
          setErrorKind('permission_denied');
          setVoiceError(
            'Microphone access was denied. Enable microphone permission in your browser site settings and click Retry Permission.'
          );
        }
        setVoiceState('error');
        return;
      }

      if (event.error === 'audio-capture') {
        setPermissionState('unavailable');
        setErrorKind('missing_microphone');
        setVoiceError(
          'No working microphone was detected. Connect a microphone or check your audio input device.'
        );
        setVoiceState('error');
        return;
      }

      if (event.error === 'no-speech') {
        setErrorKind('no_speech');
        setVoiceError('No speech was detected. Speak clearly near your microphone and try again.');
        setVoiceState('error');
        return;
      }

      if (event.error === 'network') {
        setErrorKind('network');
        setVoiceError(
          'Browser speech recognition could not reach its transcription service. Check your network connection and retry.'
        );
        setVoiceState('error');
        return;
      }

      if (event.error === 'language-not-supported') {
        setErrorKind('language_unsupported');
        setVoiceError(
          'The selected language is not supported by your browser speech engine. Switch to English (US) or English (India) and retry.'
        );
        setVoiceState('error');
        return;
      }

      setErrorKind('unknown');
      setVoiceError('Voice recognition stopped unexpectedly. Click Retry Permission or type directly.');
      setVoiceState('error');
    };

    recognition.onend = () => {
      releaseMediaStream(activeStreamRef.current);
      activeStreamRef.current = null;
      recognitionRef.current = null;

      if (stopModeRef.current === 'cancel') {
        finalTextRef.current = '';
        interimTextRef.current = '';
        setInterimTranscript('');
        setVoiceState('stopped');
        clearStateTimer();
        stateTimerRef.current = setTimeout(() => {
          setVoiceState((curr) => (curr === 'stopped' ? 'ready' : curr));
        }, 2000);
        return;
      }

      if (hadRecognitionErrorRef.current) {
        return;
      }

      const finalResult = [finalTextRef.current, interimTextRef.current].filter(Boolean).join(' ').trim();
      if (finalResult) {
        onTranscriptChangeRef.current(finalResult);
      }
      interimTextRef.current = '';
      setInterimTranscript('');

      if (finalResult) {
        setVoiceState('completed');
        clearStateTimer();
        stateTimerRef.current = setTimeout(() => {
          setVoiceState((curr) => (curr === 'completed' ? 'ready' : curr));
        }, 3000);
      } else {
        setVoiceState(stopModeRef.current === 'stop' ? 'stopped' : 'ready');
        if (stopModeRef.current === 'stop') {
          clearStateTimer();
          stateTimerRef.current = setTimeout(() => {
            setVoiceState((curr) => (curr === 'stopped' ? 'ready' : curr));
          }, 2000);
        }
      }
    };

    recognitionRef.current = recognition;
    try {
      setVoiceState('listening');
      recognition.start();
    } catch {
      cleanupMediaAndRecognition();
      setErrorKind('unknown');
      setVoiceError('Could not initialize speech recognition. Click Retry Permission or type directly.');
      setVoiceState('error');
    }
  }, [cleanupMediaAndRecognition, language, syncBrowserPermissionState]);

  const stopListening = useCallback(() => {
    const rec = recognitionRef.current;
    releaseMediaStream(activeStreamRef.current);
    activeStreamRef.current = null;

    if (!rec) {
      setVoiceState('stopped');
      return;
    }

    stopModeRef.current = 'stop';
    setVoiceState('processing');
    try {
      rec.stop();
    } catch {
      cleanupMediaAndRecognition();
      setVoiceState('stopped');
    }
  }, [cleanupMediaAndRecognition]);

  const cancelListening = useCallback(() => {
    stopModeRef.current = 'cancel';
    finalTextRef.current = '';
    interimTextRef.current = '';
    setInterimTranscript('');
    setVoiceError(null);
    setErrorKind(null);
    onCancelledRef.current();
    cleanupMediaAndRecognition();
    setVoiceState('stopped');
    clearStateTimer();
    stateTimerRef.current = setTimeout(() => {
      setVoiceState((curr) => (curr === 'stopped' ? 'ready' : curr));
    }, 1800);
  }, [cleanupMediaAndRecognition]);

  const retryPermission = useCallback(async () => {
    setVoiceError(null);
    setErrorKind(null);
    await syncBrowserPermissionState();
    await startListening();
  }, [startListening, syncBrowserPermissionState]);

  const dismissVoiceError = useCallback(() => {
    setVoiceError(null);
    setErrorKind(null);
    setVoiceState((curr) => (curr === 'error' ? 'ready' : curr));
  }, []);

  return {
    voiceState,
    permissionState,
    interimTranscript,
    voiceError,
    errorKind,
    isBrowserSupported,
    isSecureContext,
    isInIframe,
    isAvailable: isBrowserSupported && isSecureContext,
    startListening,
    stopListening,
    cancelListening,
    retryPermission,
    dismissVoiceError,
  };
}
