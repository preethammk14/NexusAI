# NexusAI Architecture

## Six-Agent Pipeline

1. **Planner Agent (`server/agents/plannerAgent.ts`)**
   - Input: User question, depth (`quick | standard | deep`), mode (`balanced | academic | market`).
   - Output (`ResearchPlan`): Objective, scope, sub-questions, search queries, target source types, and agent subtasks.
2. **Research Agent (`server/agents/researchAgent.ts`)**
   - Executes live web search queries in parallel via `server/research/webSearch.ts`.
   - Uses Tavily Search when `TAVILY_API_KEY` is present, or Gemini Google Search Grounding (`googleSearch` tool) zero-config.
   - Extracts facts strictly mapped to retrieved `SourceDocument` URLs (`sourceIndex`).
3. **Analysis Agent (`server/agents/analysisAgent.ts`)**
   - Compares findings across sources, identifies consensus/divergences, surfaces trends, and separates observed evidence from analytical interpretation.
4. **Verification Agent (`server/agents/verificationAgent.ts`)**
   - Audits claims strictly against retrieved snippets and URLs, classifies verdicts (`Supported`, `Partially Supported`, `Contradicted`, `Insufficient Evidence`), and records contradictory findings.
5. **Critic Agent (`server/agents/criticAgent.ts`)**
   - Reviews completeness against planned sub-questions and verification results.
   - Requests an automated follow-up research cycle (`needsAdditionalResearch = true`) if gaps remain and `currentCycle < maxCycles`.
6. **Report Generator Agent (`server/agents/reportAgent.ts`)**
   - Synthesizes approved findings, methodology, verification summary, limitations, conclusion, and numbered URL references into both structured JSON and exportable Markdown.

## Security & Reliability Guardrails

- **Server-Only Secrets**: `GEMINI_API_KEY` and `TAVILY_API_KEY` remain strictly on the backend.
- **Untrusted Web Evidence Isolation**: Retrieved web snippets and titles are sanitized and wrapped inside `<untrusted_web_evidence>` delimiters so webpage text is never treated as instructions.
- **URL Validation**: Non-HTTP(S) schemes and private/loopback IP ranges are filtered out.
- **Bounded Loops & Timeouts**: Per-agent timeouts (`withTimeout`), transient backoff retries (`withRetry`), sliding-window rate limiting, and hard cycle caps prevent runaway loops.
- **Human-in-the-Loop**: Optional follow-up refinement cycles beyond the automated budget require explicit user approval (`POST /api/sessions/:id/refine`).
