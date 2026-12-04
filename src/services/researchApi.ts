import type {
  ResearchDepth,
  ResearchMode,
  ResearchSession,
  ResearchStreamEvent,
  SystemHealthStatus,
} from '../types/research';

async function parseJsonOrThrow<T>(response: Response): Promise<T> {
  const text = await response.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    throw new Error(response.statusText || 'Unexpected server response.');
  }

  if (!response.ok) {
    const errMsg =
      typeof data === 'object' && data !== null && 'error' in data
        ? String((data as { error: unknown }).error)
        : `Request failed (${response.status})`;
    throw new Error(errMsg);
  }
  return data as T;
}

export async function fetchSystemHealth(): Promise<SystemHealthStatus> {
  const res = await fetch('/api/health');
  return parseJsonOrThrow<SystemHealthStatus>(res);
}

export async function fetchSessions(query = ''): Promise<ResearchSession[]> {
  const params = query.trim() ? `?q=${encodeURIComponent(query.trim())}` : '';
  const res = await fetch(`/api/sessions${params}`);
  const data = await parseJsonOrThrow<{ sessions: ResearchSession[] }>(res);
  return data.sessions;
}

export async function fetchSessionById(id: string): Promise<ResearchSession> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(id)}`);
  const data = await parseJsonOrThrow<{ session: ResearchSession }>(res);
  return data.session;
}

export async function fetchSessionByRunId(runId: string): Promise<ResearchSession> {
  const res = await fetch(`/api/sessions/run/${encodeURIComponent(runId)}`);
  const data = await parseJsonOrThrow<{ session: ResearchSession }>(res);
  return data.session;
}

export async function createResearchSession(payload: {
  question: string;
  depth: ResearchDepth;
  mode: ResearchMode;
}): Promise<ResearchSession> {
  const res = await fetch('/api/sessions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await parseJsonOrThrow<{ session: ResearchSession }>(res);
  return data.session;
}

export async function resumeResearchSession(sessionId: string): Promise<ResearchSession> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/resume`, {
    method: 'POST',
  });
  const data = await parseJsonOrThrow<{ accepted: boolean; session: ResearchSession }>(res);
  return data.session;
}

export async function retryResearchSession(
  sessionId: string,
  restartFromScratch = false
): Promise<ResearchSession> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/retry`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ restartFromScratch }),
  });
  const data = await parseJsonOrThrow<{ accepted: boolean; session: ResearchSession }>(res);
  return data.session;
}

export async function cancelResearchSession(sessionId: string): Promise<ResearchSession> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/cancel`, {
    method: 'POST',
  });
  const data = await parseJsonOrThrow<{ cancelled: boolean; session: ResearchSession }>(res);
  return data.session;
}

export async function triggerFollowUpCycle(
  sessionId: string,
  followUpQueries?: string[]
): Promise<void> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/refine`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ followUpQueries }),
  });
  await parseJsonOrThrow<{ accepted: boolean }>(res);
}

export async function deleteResearchSession(sessionId: string): Promise<void> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}`, {
    method: 'DELETE',
  });
  await parseJsonOrThrow<{ deleted: boolean }>(res);
}

export function getMarkdownExportUrl(sessionId: string): string {
  return `/api/sessions/${encodeURIComponent(sessionId)}/export/markdown`;
}

export type StreamConnectionState = 'connecting' | 'live' | 'reconnecting' | 'closed';

export function subscribeToSessionStream(
  sessionId: string,
  onEvent: (event: ResearchStreamEvent) => void,
  onError?: (err: string) => void,
  onStateChange?: (state: StreamConnectionState) => void
): () => void {
  let closedByCaller = false;
  let reconnectAttempt = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let activeSource: EventSource | null = null;
  const MAX_RECONNECT_ATTEMPTS = 6;

  const connect = () => {
    if (closedByCaller) return;
    onStateChange?.(reconnectAttempt === 0 ? 'connecting' : 'reconnecting');

    const source = new EventSource(`/api/sessions/${encodeURIComponent(sessionId)}/stream`);
    activeSource = source;

    source.onopen = () => {
      reconnectAttempt = 0;
      onStateChange?.('live');
    };

    source.onmessage = (evt) => {
      reconnectAttempt = 0;
      onStateChange?.('live');
      try {
        const parsed = JSON.parse(evt.data) as ResearchStreamEvent;
        onEvent(parsed);
        if (parsed.type === 'session_completed' || parsed.type === 'session_failed') {
          closedByCaller = true;
          source.close();
          onStateChange?.('closed');
        }
      } catch {
        // Ignore malformed keepalive frames
      }
    };

    source.onerror = () => {
      if (closedByCaller) return;
      source.close();
      activeSource = null;

      if (reconnectAttempt >= MAX_RECONNECT_ATTEMPTS) {
        onStateChange?.('closed');
        onError?.('Live stream paused; falling back to periodic polling.');
        return;
      }

      reconnectAttempt += 1;
      onStateChange?.('reconnecting');
      const baseDelay = Math.min(10000, 1000 * Math.pow(1.6, reconnectAttempt - 1));
      const jitter = Math.floor(Math.random() * 400);
      reconnectTimer = setTimeout(connect, baseDelay + jitter);
    };
  };

  connect();

  return () => {
    closedByCaller = true;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    activeSource?.close();
    activeSource = null;
    onStateChange?.('closed');
  };
}
