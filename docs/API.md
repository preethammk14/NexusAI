# NexusAI REST & Streaming API

## `GET /api/health`
Returns server configuration readiness (`geminiConfigured`, `tavilyConfigured`, `activeSearchProvider`, `maxCycles`, `agentTimeoutMs`) without exposing secrets.

## `GET /api/sessions?q=<query>`
Lists persisted research sessions ordered newest-first, optionally filtered by question, report title, or executive summary.

## `POST /api/sessions`
Creates and starts a new multi-agent research session.
- Body: `{ "question": string (10..1500 chars), "depth": "quick" | "standard" | "deep", "mode": "balanced" | "academic" | "market" }`
- Response `201`: `{ "session": ResearchSession }`

## `GET /api/sessions/:id`
Returns the full `ResearchSession` state including agent statuses, outputs, sources, and final report.

## `GET /api/sessions/:id/stream`
Server-Sent Events (SSE) stream emitting real-time `ResearchStreamEvent` payloads:
- `session_snapshot`
- `agent_update`
- `cycle_started`
- `session_completed`
- `session_failed`

## `POST /api/sessions/:id/refine`
Triggers a user-approved follow-up research cycle (up to hard ceiling of 4 cycles).
- Body: `{ "followUpQueries"?: string[] }`
- Response `202`: `{ "accepted": true, "sessionId": string }`

## `GET /api/sessions/:id/export/markdown`
Downloads the generated Markdown report with `Content-Disposition: attachment`.

## `DELETE /api/sessions/:id`
Deletes a persisted research session by UUID.
