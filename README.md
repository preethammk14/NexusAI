# NexusAI — Multi-Agent Research Intelligence Platform

NexusAI is a production-ready autonomous multi-agent research platform where six specialized AI agents collaborate over typed schemas, durable checkpoints, and real-time Server-Sent Events (SSE) to plan investigations, gather live web sources, analyze cross-source evidence, verify claims against retrieved citations, critique gaps and contradictions, and produce exportable citation-linked reports.

## Six-Agent Architecture

1. **Agent 01 — Planner (`server/agents/plannerAgent.ts`)**: Classifies question complexity/domain, decomposes multi-part dimensions into focused sub-questions, deduplicates search queries, and assigns structured subtasks.
2. **Agent 02 — Research (`server/agents/researchAgent.ts`)**: Retrieves live web sources via Tavily Search (when configured), Gemini Google Search Grounding, and public academic/web APIs (`server/research/webSearch.ts`), validating URLs against SSRF/private IP ranges.
3. **Agent 03 — Analysis (`server/agents/analysisAgent.ts`)**: Synthesizes retrieved facts, cross-source comparisons, technical/economic implications, and separates observed evidence from analytical interpretation.
4. **Agent 04 — Verification (`server/agents/verificationAgent.ts`)**: Audits claims (`Verified`, `Partially Verified`, `Contradicted`, `Unverifiable`, `Needs Review`), preserves conflicting positions with dual citations, enforces multi-domain independence, and runs bounded safe HTTP accessibility probes.
5. **Agent 05 — Critic (`server/agents/criticAgent.ts`)**: Evaluates completeness, partially verified claims, unresolved contradictions, and synthesizes targeted non-duplicate follow-up queries.
6. **Agent 06 — Report Generator (`server/agents/reportAgent.ts`)**: Compiles structured reports with executive summaries, verification tables, tracked limitations, citations, and Markdown/Print-to-PDF exports.

## Tech Stack

- **Frontend (`src/`)**: React 19, TypeScript, Tailwind CSS v4, Lucide icons, Vite
- **Backend (`server/`, `server.ts`)**: Express 4 full-stack server with SSE streaming (`server/api/researchRoutes.ts`), resilient Gemini SDK integration (`server/services/geminiClient.ts`), and checkpoint orchestrator (`server/orchestration/orchestrator.ts`)
- **Persistence (`server/services/sessionStore.ts`)**: PostgreSQL / Neon (`DATABASE_URL`) with automatic ACID local SQLite fallback (`data/nexusai.db`)

## Workspace & Reliability Capabilities

- **Small, Medium & Multi-Part Prompts (10 – 8,000 characters)**: Supports compact fact checks as well as multi-paragraph architectural or comparative briefs via deterministic prompt digesting and search query bounding (`<= 160` characters per web query).
- **Resilient Live Telemetry**: Bounded SSE auto-reconnection (`MAX_RECONNECT_ATTEMPTS = 6` with exponential backoff) paired with checkpoint-resume and retry recovery.
- **Workspace Settings & System Profile**: Persistent browser-local research defaults (depth, mode, voice language, auto-open report, compact sidebar) alongside live read-only `/api/health` diagnostics.
- **Voice Dictation & Export**: Local Web Speech API dictation (`en-US`, `en-IN`, `hi-IN`, `kn-IN`) and structured Markdown (`.md`) / print-ready PDF exports.

## Environment Configuration

Copy `.env.example` to `.env` for local runs (never commit `.env` or secret keys) or configure Secrets in hosting settings:

- `GEMINI_API_KEY` *(Required)*: Server-side Gemini API key used by the six research agents and Google Search Grounding fallback.
- `TAVILY_API_KEY` *(Optional)*: Enables Tavily primary web search with automatic Google Search Grounding and OpenAlex/Wikipedia fallback.
- `GEMINI_PRIMARY_MODEL` *(Optional, default `gemini-4-hydrogen`)*: Primary Gemini reasoning model used across pipeline agents.
- `GEMINI_FALLBACK_MODEL` *(Optional, default `gemini-3.1-flash-lite`)*: Automatic fallback Gemini model used when transient overload/timeouts occur (`"none"` disables cross-model fallback).
- `DATABASE_URL` / `DATABASE_URL_UNPOOLED` *(Optional)*: PostgreSQL/Neon connection strings for durable external persistence; if omitted or unreachable, NexusAI fails over cleanly to local ACID SQLite (`data/nexusai.db`).
- `AGENT_TIMEOUT_MS` *(Optional, default `90000`)*: Base per-agent timeout budget in milliseconds. Stage overrides (`GEMINI_PLANNER_TIMEOUT_MS`, `GEMINI_RESEARCH_TIMEOUT_MS`, `GEMINI_ANALYSIS_TIMEOUT_MS`, `GEMINI_VERIFICATION_TIMEOUT_MS`, `GEMINI_CRITIC_TIMEOUT_MS`, `GEMINI_REPORT_TIMEOUT_MS`) are also supported.
- `RESEARCH_REQUEST_TIMEOUT_MS` *(Optional, default `18000`)*: Upstream web-search fetch timeout in milliseconds.
- `GEMINI_AUTO_RETRY_ATTEMPTS` *(Optional, default `2`, range `0..3`)*: Controlled automatic retry count with exponential backoff, jitter, and fallback model switching (`0` disables auto-retries).
- `RESEARCH_MAX_CYCLES` *(Optional, default `2`)*: Maximum Critic refinement loops per session.

## Setup & Running Locally

```bash
npm install
cp .env.example .env   # then add GEMINI_API_KEY
npm run dev
```

Open `http://localhost:3000`.

## Typechecking & Automated Tests

```bash
npm run lint
node --experimental-strip-types --test server/tests/*.test.ts
```

## Production Build & Start

```bash
npm run build
npm start
```

## Troubleshooting

- **Planner / Agent `HTTP 504 DEADLINE_EXCEEDED` or timeout errors**: Increase `AGENT_TIMEOUT_MS` (default `90000`) or stage-specific variables like `GEMINI_PLANNER_TIMEOUT_MS` / `GEMINI_REPORT_TIMEOUT_MS`, or click **Retry Failed Agent** to resume directly from the last completed checkpoint without re-running finished stages.
- **`HTTP 429 RESOURCE_EXHAUSTED` rate-limit errors**: NexusAI executes bounded controlled retries (default `GEMINI_AUTO_RETRY_ATTEMPTS=2`, max `3`) with jittered backoff and optional `GEMINI_FALLBACK_MODEL` switching. Set `GEMINI_AUTO_RETRY_ATTEMPTS=0` to disable automatic retries.
- **Missing or invalid `GEMINI_API_KEY` / `TAVILY_API_KEY`**: Ensure keys are saved cleanly without trailing quotes or whitespace in `.env` or Settings > Secrets. When `TAVILY_API_KEY` is omitted, Research Agent falls back to Google Search Grounding and OpenAlex/Wikipedia live APIs.
- **Database persistence (`PostgreSQL` vs `SQLite`)**: If `DATABASE_URL` is omitted or temporarily unreachable, `ResilientSessionStore` automatically fails over to local ACID SQLite (`data/nexusai.db`) without crashing startup or leaking database credentials.


