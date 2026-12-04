import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ThinkingLevel, type GenerateContentParameters } from '@google/genai';
import { getServerConfig } from '../config/env.ts';
import {
  classifyErrorCategory,
  GEMINI_FALLBACK_MODEL,
  GEMINI_PRIMARY_MODEL,
  generateStructuredJson,
  withRetry,
} from '../services/geminiClient.ts';
import { runAnalysisAgent } from '../agents/analysisAgent.ts';
import { createSessionStore, type DurableSessionStore } from '../services/sessionStore.ts';
import { createOrchestrator, type OrchestratorAgents } from '../orchestration/orchestrator.ts';
import { isAgentCompletedForCycle } from '../orchestration/stateMachine.ts';
import type {
  AgentId,
  AnalysisOutput,
  CollectedEvidence,
  CriticOutput,
  ResearchPlan,
  ResearchReport,
  VerificationOutput,
} from '../../src/types/research.ts';

function makeTempDbPaths() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexusai-analysis-timeout-'));
  return {
    dir,
    dbPath: path.join(dir, 'nexusai-test.db'),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

function makePlan(): ResearchPlan {
  return {
    objective: 'Analyze solid-state battery commercialization bottlenecks.',
    scopeAndConstraints: '2024-2026 technical and economic evidence.',
    searchStrategy: 'Combine scientific reviews and pilot line updates.',
    requiredEvidence: ['Electrolyte stability', 'Manufacturing yield'],
    completionCriteria: ['All sub-questions answered'],
    subQuestions: ['What electrolyte bottlenecks persist?', 'What limits mass manufacturing?'],
    searchQueries: ['solid state electrolyte commercialization bottlenecks', 'solid state battery pilot yield'],
    targetSourceTypes: ['Peer-reviewed journals', 'Industry filings'],
    subtasks: [
      { id: 't1', title: 'Collect sources', assignedAgent: 'Research Agent', rationale: 'Evidence base' },
      { id: 't2', title: 'Synthesize bottlenecks', assignedAgent: 'Analysis Agent', rationale: 'Cross-compare' },
    ],
  };
}

function makeEvidence(): CollectedEvidence {
  return {
    queriesExecuted: ['solid state electrolyte commercialization bottlenecks'],
    sources: Array.from({ length: 9 }, (_, i) => ({
      id: `src-${i + 1}`,
      index: i + 1,
      title: `Source ${i + 1}: Solid-State Battery Study`,
      url: `https://example.org/source-${i + 1}`,
      domain: 'example.org',
      publisher: 'Example Research',
      publishedDate: '2026-01-10',
      snippet: `Evidence snippet ${i + 1} discussing sulfide moisture sensitivity and stack pressure.`,
      queryUsed: 'solid state electrolyte commercialization bottlenecks',
      retrievalStatus: 'retrieved' as const,
      provider: 'tavily' as const,
    })),
    extractedFacts: Array.from({ length: 9 }, (_, i) => ({
      fact: `Verified fact ${i + 1}: dry-room dew point control drives cell assembly capex.`,
      category: 'finding' as const,
      sourceIndex: i + 1,
      sourceUrl: `https://example.org/source-${i + 1}`,
      sourceTitle: `Source ${i + 1}: Solid-State Battery Study`,
    })),
    retrievalNotes: 'Collected 9 sources and 9 facts.',
    partialExtractionUsed: false,
  };
}

function makeAnalysis(): AnalysisOutput {
  return {
    crossSourceComparisons: [
      {
        topic: 'Electrolyte scalability',
        consensus: 'Sulfide electrolytes require strict dry-room handling.',
        divergences: 'Commercialization dates range from 2028 to 2032.',
        sourceIndices: [1, 2],
      },
    ],
    keyTrendsAndPatterns: ['Pilot line focus on dry-room integration'],
    importantInsights: ['Dry-room manufacturing and interfacial resistance delay mass adoption.'],
    technicalImplications: ['Requires high stack pressure and moisture isolation.'],
    economicImplications: ['Higher capital cost than conventional LFP plants.'],
    uncertainties: ['Long-term cycle degradation under field thermal cycling.'],
    evidenceVsInterpretation: [
      {
        claim: 'Mass EV adoption before 2030 remains constrained',
        observedEvidence: 'Nine retrieved studies highlight low pilot line yields.',
        analyticalInterpretation: 'Initial scale will target premium segments first.',
        sourceIndices: [1, 3],
      },
    ],
  };
}

function makeVerification(): VerificationOutput {
  return {
    claimChecks: [
      {
        claim: 'Dry-room handling increases assembly CapEx',
        verdict: 'Verified',
        rationale: 'Supported by multiple retrieved sources.',
        supportingSourceIndices: [1, 2],
        supportingSourceUrls: ['https://example.org/source-1', 'https://example.org/source-2'],
        verificationProcess: 'Checked against retrieved snippets and metadata.',
      },
    ],
    contradictoryFindings: [],
    flaggedUnreliableClaims: [],
    traceabilitySummary: '1 claim verified.',
  };
}

function makeCritic(): CriticOutput {
  return {
    completenessAssessment: 'Sufficient',
    evidenceQualitySummary: 'Strong empirical coverage across 9 sources.',
    sourceDiversityAssessment: 'Diverse technical and OEM sources.',
    unansweredSubQuestions: [],
    criticalInconsistencies: [],
    reasoningGaps: [],
    missingInformation: [],
    needsAdditionalResearch: false,
    followUpQueries: [],
    improvementSuggestions: [],
    finalQualityAssessment: 'Ready for final report generation.',
  };
}

function makeReport(): ResearchReport {
  return {
    title: 'Solid-State EV Battery Bottlenecks',
    executiveSummary: 'Dry-room capex and interfacial stability constrain pre-2030 scale-up.',
    methodology: 'Six-agent verification workflow.',
    keyFindings: [
      {
        heading: 'Dry-Room Overhead',
        summary: 'Moisture sensitivity requires ultra-dry rooms.',
        supportingEvidence: 'Supported across retrieved sources.',
        citationIndices: [1, 2],
      },
    ],
    technicalAnalysis: 'Sulfide interface degradation and dendrite suppression remain active bottlenecks.',
    comparativeAnalysis: 'LFP retains near-term cost advantages.',
    supportingEvidenceOverview: 'Grounded in 9 retrieved sources.',
    contradictoryFindings: [],
    uncertainties: ['Yield curves beyond 2028 pilot scale.'],
    analysisAndInsights: ['Dry-room CapEx dominates manufacturing cost.'],
    verificationResultsSummary: 'Claims audited.',
    limitations: ['Snippet-level retrieval scope.'],
    researchGaps: [],
    criticalAssessment: 'Well-grounded evidence.',
    conclusion: 'Mass commercialization faces engineering and cost hurdles through 2030.',
    recommendations: ['Track OEM pilot line yield milestones.'],
    references: [
      {
        index: 1,
        title: 'Source 1',
        url: 'https://example.org/source-1',
        domain: 'example.org',
        publishedDate: '2026-01-10',
      },
    ],
    markdownReport: '# Solid-State EV Battery Bottlenecks\n\nSummary.',
    generatedAt: new Date().toISOString(),
  };
}

async function waitForStatus(
  store: DurableSessionStore,
  sessionId: string,
  targets: string[],
  timeoutMs = 5000
) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const s = await store.getById(sessionId);
    if (s && targets.includes(s.status)) return s;
    await new Promise((r) => setTimeout(r, 15));
  }
  const latest = await store.getById(sessionId);
  throw new Error(`Timed out waiting for ${targets.join('/')}; got ${latest?.status}`);
}

test('Stage-appropriate timeouts are configurable via env and exceed the old 30s hard cap for Analysis/Report', () => {
  const prevAgent = process.env.AGENT_TIMEOUT_MS;
  const prevAnalysis = process.env.GEMINI_ANALYSIS_TIMEOUT_MS;

  try {
    process.env.AGENT_TIMEOUT_MS = '120000';
    delete process.env.GEMINI_ANALYSIS_TIMEOUT_MS;
    const cfgDefaultScaled = getServerConfig();
    assert.equal(cfgDefaultScaled.agentTimeoutMs, 120000);
    assert.ok(cfgDefaultScaled.stageTimeouts.analysis > 30000);
    assert.equal(cfgDefaultScaled.stageTimeouts.analysis, 70000);
    assert.equal(cfgDefaultScaled.stageTimeouts.report, 85000);

    process.env.GEMINI_ANALYSIS_TIMEOUT_MS = '62000';
    const cfgExplicit = getServerConfig();
    assert.equal(cfgExplicit.stageTimeouts.analysis, 62000);
  } finally {
    if (prevAgent === undefined) delete process.env.AGENT_TIMEOUT_MS;
    else process.env.AGENT_TIMEOUT_MS = prevAgent;
    if (prevAnalysis === undefined) delete process.env.GEMINI_ANALYSIS_TIMEOUT_MS;
    else process.env.GEMINI_ANALYSIS_TIMEOUT_MS = prevAnalysis;
  }
});

test('Gemini timeout triggers cleanly and exhausts bounded retries without hanging indefinitely', async () => {
  let calls = 0;
  const retryDelays: number[] = [];

  await assert.rejects(
    () =>
      generateStructuredJson<{ ok: boolean }>({
        label: 'Analysis Agent',
        stage: 'analysis',
        timeoutMs: 45,
        totalDeadlineMs: 500,
        maxAttempts: 3,
        baseDelayMs: 15,
        systemInstruction: 'Return JSON',
        prompt: 'Analyze',
        responseSchema: { type: 'OBJECT', properties: { ok: { type: 'BOOLEAN' } } },
        onRetry: (_attempt, _err, delayMs) => {
          retryDelays.push(delayMs);
        },
        generateContentFn: async () => {
          calls += 1;
          await new Promise((resolve) => setTimeout(resolve, 150));
          return { text: '{"ok":true}' };
        },
      }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /Gemini model request timed out before returning a response/i);
      assert.equal(classifyErrorCategory(err), 'timeout');
      return true;
    }
  );

  assert.equal(calls, 3);
  assert.equal(retryDelays.length, 2);
});

test('Gemini retry adapts thinking level to LOW and switches to compactPrompt after timeout, and recovers via fallback on overload', async () => {
  const seenCalls: Array<{
    model: string;
    thinkingLevel?: ThinkingLevel;
    contents: unknown;
  }> = [];

  // 1) Attempt 1 times out on MEDIUM + full prompt; Attempt 2 succeeds on LOW + compact prompt
  const recovered = await generateStructuredJson<{ insight: string }>({
    label: 'Analysis Agent',
    stage: 'analysis',
    thinkingLevel: ThinkingLevel.MEDIUM,
    timeoutMs: 50,
    totalDeadlineMs: 800,
    maxAttempts: 3,
    baseDelayMs: 15,
    systemInstruction: 'Return JSON',
    prompt: 'FULL_DETAILED_PROMPT',
    compactPrompt: 'COMPACT_PROMPT',
    responseSchema: { type: 'OBJECT', properties: { insight: { type: 'STRING' } } },
    generateContentFn: async (req: GenerateContentParameters) => {
      seenCalls.push({
        model: String(req.model),
        thinkingLevel: req.config?.thinkingConfig?.thinkingLevel,
        contents: req.contents,
      });
      if (seenCalls.length === 1) {
        await new Promise((resolve) => setTimeout(resolve, 140));
      }
      return { text: JSON.stringify({ insight: 'Recovered with compact low-thinking retry' }) };
    },
  });

  assert.equal(recovered.insight, 'Recovered with compact low-thinking retry');
  assert.equal(seenCalls.length, 2);
  assert.equal(seenCalls[0].model, GEMINI_PRIMARY_MODEL);
  assert.equal(seenCalls[0].thinkingLevel, ThinkingLevel.MEDIUM);
  assert.equal(seenCalls[0].contents, 'FULL_DETAILED_PROMPT');
  assert.equal(seenCalls[1].model, GEMINI_PRIMARY_MODEL);
  assert.equal(seenCalls[1].thinkingLevel, ThinkingLevel.LOW);
  assert.equal(seenCalls[1].contents, 'COMPACT_PROMPT');

  // 2) If primary hits 503 overload, Attempt 2 switches directly to GEMINI_FALLBACK_MODEL
  const modelsTried: string[] = [];
  const fallbackRes = await generateStructuredJson<{ ok: boolean }>({
    label: 'Analysis Agent',
    stage: 'analysis',
    timeoutMs: 100,
    totalDeadlineMs: 800,
    maxAttempts: 3,
    baseDelayMs: 10,
    systemInstruction: 'Return JSON',
    prompt: 'Analyze',
    responseSchema: { type: 'OBJECT', properties: { ok: { type: 'BOOLEAN' } } },
    generateContentFn: async (req) => {
      modelsTried.push(String(req.model));
      if (modelsTried.length === 1) {
        throw new Error('503 UNAVAILABLE high demand');
      }
      return { text: '{"ok":true}' };
    },
  });

  assert.equal(fallbackRes.ok, true);
  assert.deepEqual(modelsTried, [GEMINI_PRIMARY_MODEL, GEMINI_FALLBACK_MODEL]);

  // 3) If Planner/Research (ThinkingLevel.LOW) times out on Attempt 1, Attempt 2 uses GEMINI_FALLBACK_MODEL + compactPrompt
  const plannerModels: Array<{ model: string; contents: unknown }> = [];
  const plannerRecovered = await generateStructuredJson<{ ok: boolean }>({
    label: 'Planner Agent',
    stage: 'planner',
    thinkingLevel: ThinkingLevel.LOW,
    timeoutMs: 45,
    totalDeadlineMs: 800,
    maxAttempts: 3,
    baseDelayMs: 10,
    systemInstruction: 'Return JSON',
    prompt: 'FULL_PLAN_PROMPT',
    compactPrompt: 'COMPACT_PLAN_PROMPT',
    responseSchema: { type: 'OBJECT', properties: { ok: { type: 'BOOLEAN' } } },
    generateContentFn: async (req) => {
      plannerModels.push({ model: String(req.model), contents: req.contents });
      if (plannerModels.length === 1) {
        await new Promise((resolve) => setTimeout(resolve, 120));
      }
      return { text: '{"ok":true}' };
    },
  });

  assert.equal(plannerRecovered.ok, true);
  assert.deepEqual(plannerModels, [
    { model: GEMINI_PRIMARY_MODEL, contents: 'FULL_PLAN_PROMPT' },
    { model: GEMINI_FALLBACK_MODEL, contents: 'COMPACT_PLAN_PROMPT' },
  ]);
});

test('Stage deadline stops retries cleanly when remaining time budget is insufficient', async () => {
  let attempts = 0;
  await assert.rejects(
    () =>
      withRetry(
        async () => {
          attempts += 1;
          await new Promise((resolve) => setTimeout(resolve, 40));
          throw new Error('503 UNAVAILABLE');
        },
        5,
        100,
        undefined,
        {
          deadlineAt: Date.now() + 55,
          minRemainingForRetryMs: 40,
        }
      ),
    /503/
  );
  assert.equal(attempts, 1);
});

test('Incomplete Analysis output is rejected and downstream Verification/Critic/Report never execute', async () => {
  // 1) runAnalysisAgent rejects empty sources directly
  await assert.rejects(
    () =>
      runAnalysisAgent({
        question: 'Test missing sources',
        mode: 'balanced',
        plan: makePlan(),
        evidence: { ...makeEvidence(), sources: [] },
      }),
    /requires retrieved sources/i
  );

  // 2) Orchestrator rejects empty importantInsights from Analysis Agent and halts downstream stages
  const tmp = makeTempDbPaths();
  const store = createSessionStore({ dbPath: tmp.dbPath });
  try {
    const counts: Record<AgentId, number> = {
      planner: 0,
      research: 0,
      analysis: 0,
      verification: 0,
      critic: 0,
      report: 0,
    };
    const agents: OrchestratorAgents = {
      runPlannerAgent: async () => {
        counts.planner += 1;
        return makePlan();
      },
      runResearchAgent: async () => {
        counts.research += 1;
        return { evidence: makeEvidence(), providersUsed: new Set(['tavily']) };
      },
      runAnalysisAgent: async () => {
        counts.analysis += 1;
        return {
          ...makeAnalysis(),
          importantInsights: [],
        };
      },
      runVerificationAgent: async () => {
        counts.verification += 1;
        return makeVerification();
      },
      runCriticAgent: async () => {
        counts.critic += 1;
        return makeCritic();
      },
      runReportAgent: async () => {
        counts.report += 1;
        return makeReport();
      },
    };

    const orch = createOrchestrator({ store, agents });
    const session = await store.createSession({
      question: 'Reject incomplete analysis output',
      depth: 'quick',
      mode: 'balanced',
      maxCycles: 1,
    });

    await orch.startSession(session.id);
    const failed = await store.getById(session.id);

    assert.equal(failed?.status, 'FAILED');
    assert.equal(failed?.agents.planner.status, 'COMPLETED');
    assert.equal(failed?.agents.research.status, 'COMPLETED');
    assert.equal(failed?.agents.analysis.status, 'FAILED');
    assert.match(failed?.agents.analysis.error || '', /incomplete synthesis/i);
    assert.equal(failed?.analysis, null);
    assert.equal(failed?.agents.verification.status, 'QUEUED');
    assert.equal(failed?.agents.critic.status, 'QUEUED');
    assert.equal(failed?.agents.report.status, 'QUEUED');
    assert.equal(counts.verification, 0);
    assert.equal(counts.critic, 0);
    assert.equal(counts.report, 0);
  } finally {
    await store.close();
    tmp.cleanup();
  }
});

test('Analysis timeout preserves Planner and Research checkpoints, prevents downstream execution, and resumes cleanly from failed Analysis', async () => {
  const tmp = makeTempDbPaths();
  const store = createSessionStore({ dbPath: tmp.dbPath });
  try {
    const counts: Record<AgentId, number> = {
      planner: 0,
      research: 0,
      analysis: 0,
      verification: 0,
      critic: 0,
      report: 0,
    };
    let shouldFailAnalysis = true;

    const agents: OrchestratorAgents = {
      runPlannerAgent: async () => {
        counts.planner += 1;
        return makePlan();
      },
      runResearchAgent: async () => {
        counts.research += 1;
        return { evidence: makeEvidence(), providersUsed: new Set(['tavily']) };
      },
      runAnalysisAgent: async () => {
        counts.analysis += 1;
        if (shouldFailAnalysis) {
          throw new Error(
            'Gemini model request timed out before returning a response. Please resume or retry the stage.'
          );
        }
        return makeAnalysis();
      },
      runVerificationAgent: async () => {
        counts.verification += 1;
        return makeVerification();
      },
      runCriticAgent: async () => {
        counts.critic += 1;
        return makeCritic();
      },
      runReportAgent: async () => {
        counts.report += 1;
        return makeReport();
      },
    };

    const orch = createOrchestrator({ store, agents });
    const session = await store.createSession({
      question: 'Solid-state EV battery commercialization timeout recovery',
      depth: 'standard',
      mode: 'balanced',
      maxCycles: 1,
    });

    // First run fails at Analysis due to timeout
    await orch.startSession(session.id);
    const failed = await store.getById(session.id);

    assert.equal(failed?.status, 'FAILED');
    assert.equal(failed?.errorCategory, 'timeout');
    assert.equal(failed?.agents.planner.status, 'COMPLETED');
    assert.equal(failed?.agents.research.status, 'COMPLETED');
    assert.equal(failed?.agents.analysis.status, 'FAILED');
    assert.equal(failed?.agents.verification.status, 'QUEUED');
    assert.equal(failed?.agents.critic.status, 'QUEUED');
    assert.equal(failed?.agents.report.status, 'QUEUED');
    assert.ok(failed?.plan);
    assert.equal(failed?.evidence?.sources.length, 9);
    assert.equal(failed?.evidence?.extractedFacts.length, 9);
    assert.equal(isAgentCompletedForCycle(failed!, 'planner', 1), true);
    assert.equal(isAgentCompletedForCycle(failed!, 'research', 1), true);
    assert.equal(isAgentCompletedForCycle(failed!, 'analysis', 1), false);
    assert.equal(counts.verification, 0);
    assert.equal(counts.critic, 0);
    assert.equal(counts.report, 0);

    // Resume from failed checkpoint: Planner & Research must NOT re-run; Analysis + downstream must complete
    shouldFailAnalysis = false;
    await orch.retrySession(session.id, { restartFromScratch: false });
    const completed = await waitForStatus(store, session.id, ['COMPLETED', 'COMPLETED_WITH_WARNINGS']);

    assert.equal(completed.status, 'COMPLETED');
    assert.equal(counts.planner, 1, 'Planner checkpoint must be preserved without re-running');
    assert.equal(counts.research, 1, 'Research checkpoint must be preserved without re-running');
    assert.equal(counts.analysis, 2, 'Analysis should resume once from its failed checkpoint');
    assert.equal(counts.verification, 1);
    assert.equal(counts.critic, 1);
    assert.equal(counts.report, 1);
    assert.ok(completed.analysis);
    assert.ok(completed.verification);
    assert.ok(completed.critic);
    assert.ok(completed.report);
  } finally {
    await store.close();
    tmp.cleanup();
  }
});

test('Cancelling session during active Analysis wait aborts signal immediately and stops downstream stages', async () => {
  const tmp = makeTempDbPaths();
  const store = createSessionStore({ dbPath: tmp.dbPath });
  try {
    const counts: Record<AgentId, number> = {
      planner: 0,
      research: 0,
      analysis: 0,
      verification: 0,
      critic: 0,
      report: 0,
    };
    let observedAbort = false;
    let notifyAnalysisStarted: (() => void) | undefined;
    const analysisStarted = new Promise<void>((resolve) => {
      notifyAnalysisStarted = resolve;
    });

    const agents: OrchestratorAgents = {
      runPlannerAgent: async () => {
        counts.planner += 1;
        return makePlan();
      },
      runResearchAgent: async () => {
        counts.research += 1;
        return { evidence: makeEvidence(), providersUsed: new Set(['tavily']) };
      },
      runAnalysisAgent: async (params) => {
        counts.analysis += 1;
        notifyAnalysisStarted?.();
        return await generateStructuredJson<AnalysisOutput>({
          label: 'Analysis Agent',
          stage: 'analysis',
          timeoutMs: 5000,
          maxAttempts: 3,
          baseDelayMs: 500,
          signal: params.signal,
          systemInstruction: 'Return JSON',
          prompt: 'Analyze',
          responseSchema: { type: 'OBJECT', properties: { importantInsights: { type: 'ARRAY' } } },
          generateContentFn: async (req) => {
            await new Promise<void>((_, reject) => {
              const s = req.config?.abortSignal;
              if (s?.aborted) {
                observedAbort = true;
                reject(new DOMException('The operation was aborted', 'AbortError'));
                return;
              }
              s?.addEventListener(
                'abort',
                () => {
                  observedAbort = true;
                  reject(new DOMException('The operation was aborted', 'AbortError'));
                },
                { once: true }
              );
            });
            return { text: '{}' };
          },
        });
      },
      runVerificationAgent: async () => {
        counts.verification += 1;
        return makeVerification();
      },
      runCriticAgent: async () => {
        counts.critic += 1;
        return makeCritic();
      },
      runReportAgent: async () => {
        counts.report += 1;
        return makeReport();
      },
    };

    const orch = createOrchestrator({ store, agents });
    const session = await store.createSession({
      question: 'Cancel during active analysis call',
      depth: 'quick',
      mode: 'balanced',
      maxCycles: 1,
    });

    const runPromise = orch.startSession(session.id);
    await analysisStarted;
    await orch.cancelSession(session.id);
    await runPromise;

    const cancelled = await store.getById(session.id);
    assert.equal(observedAbort, true);
    assert.equal(cancelled?.status, 'CANCELLED');
    assert.equal(cancelled?.agents.planner.status, 'COMPLETED');
    assert.equal(cancelled?.agents.research.status, 'COMPLETED');
    assert.equal(counts.analysis, 1);
    assert.equal(counts.verification, 0);
    assert.equal(counts.critic, 0);
    assert.equal(counts.report, 0);
  } finally {
    await store.close();
    tmp.cleanup();
  }
});
