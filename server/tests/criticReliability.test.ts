import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ThinkingLevel, type GenerateContentParameters } from '@google/genai';
import {
  GEMINI_FALLBACK_MODEL,
  GEMINI_PRIMARY_MODEL,
  classifyErrorCategory,
  generateStructuredJson,
} from '../services/geminiClient.ts';
import { runCriticAgent } from '../agents/criticAgent.ts';
import { createSessionStore } from '../services/sessionStore.ts';
import { createOrchestrator, type OrchestratorAgents } from '../orchestration/orchestrator.ts';
import type {
  AgentId,
  AnalysisOutput,
  CollectedEvidence,
  CriticOutput,
  ResearchPlan,
  ResearchReport,
  VerificationOutput,
} from '../../src/types/research.ts';

function makeTempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexusai-critic-rel-'));
  return {
    dbPath: path.join(dir, 'test.db'),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

function makePlan(): ResearchPlan {
  return {
    objective: 'Evaluate solid-state battery manufacturing yields and commercialization dates.',
    scopeAndConstraints: '2025-2026 disclosures and academic studies.',
    subQuestions: [
      'What pilot yield is demonstrated?',
      'When does GWh-scale production start?',
    ],
    searchQueries: [
      'solid state battery pilot yield 2026',
      'solid state battery GWh commercialization 2028 2030',
    ],
    targetSourceTypes: ['Peer-reviewed papers', 'OEM technical reports'],
    subtasks: [
      {
        id: 'st-1',
        title: 'Collect yield benchmarks',
        assignedAgent: 'Research Agent',
        rationale: 'Compare pilot vs commercial projections',
      },
    ],
  };
}

function makeEvidence(): CollectedEvidence {
  return {
    queriesExecuted: [
      'solid state battery pilot yield 2026',
      'solid state battery GWh commercialization 2028 2030',
    ],
    sources: [
      {
        id: 'src-1',
        index: 1,
        title: 'Journal Review on Sulfide Electrolyte Manufacturing',
        url: 'https://journal.example.org/sulfide-yield',
        domain: 'journal.example.org',
        publishedDate: '2026-01-10',
        snippet: 'Academic review places GWh commercial scale post-2030.',
        queryUsed: 'solid state battery GWh commercialization 2028 2030',
        retrievalStatus: 'retrieved',
        provider: 'tavily',
      },
      {
        id: 'src-2',
        index: 2,
        title: 'OEM Pilot Facility Disclosure',
        url: 'https://oem.example.com/pilot-2027',
        domain: 'oem.example.com',
        publishedDate: '2026-02-14',
        snippet: 'OEM expects pilot vehicle integration in 2027.',
        queryUsed: 'solid state battery pilot yield 2026',
        retrievalStatus: 'retrieved',
        provider: 'tavily',
      },
    ],
    extractedFacts: [
      {
        fact: 'Academic review estimates GWh commercial parity after 2030.',
        category: 'finding',
        sourceIndex: 1,
        sourceUrl: 'https://journal.example.org/sulfide-yield',
        sourceTitle: 'Journal Review on Sulfide Electrolyte Manufacturing',
      },
      {
        fact: 'OEM targets limited pilot vehicle deployment in 2027.',
        category: 'date',
        sourceIndex: 2,
        sourceUrl: 'https://oem.example.com/pilot-2027',
        sourceTitle: 'OEM Pilot Facility Disclosure',
      },
    ],
    retrievalNotes: 'Collected 2 retrieved primary sources.',
    partialExtractionUsed: false,
  };
}

function makeAnalysis(): AnalysisOutput {
  return {
    crossSourceComparisons: [
      {
        topic: 'Commercial timeline',
        consensus: 'Pilot integration starts before mass manufacturing.',
        divergences: '2027 pilot vs post-2030 mass commercialization.',
        sourceIndices: [1, 2],
      },
    ],
    keyTrendsAndPatterns: ['Dry-room costs dominate early capex.'],
    importantInsights: ['Pilot line delivery precedes cost-competitive GWh volume by several years.'],
    technicalImplications: ['Stack pressure control remains challenging.'],
    economicImplications: ['Initial pack cost remains above conventional lithium-ion.'],
    uncertainties: ['Calendar aging performance at commercial yield levels.'],
    evidenceVsInterpretation: [
      {
        claim: 'Pilot integration in 2027 guarantees mass-market EV parity',
        observedEvidence: 'Source #2 states 2027 pilot while Source #1 projects post-2030 mass scale.',
        analyticalInterpretation: 'Pilot volumes do not imply mass-market parity.',
        sourceIndices: [1, 2],
      },
    ],
  };
}

function makeVerification(): VerificationOutput {
  return {
    claimChecks: [
      {
        claim: 'Solid-state batteries will reach mass-market commercialization in 2027',
        verdict: 'Needs Review',
        rationale: 'OEM targets 2027 pilot while academic review projects post-2030 mass commercialization.',
        supportingSourceIndices: [2],
        supportingSourceUrls: ['https://oem.example.com/pilot-2027'],
        conflictingSourceIndices: [1],
        conflictingSourceUrls: ['https://journal.example.org/sulfide-yield'],
        verificationProcess: 'Checked retrieved snippet and publication date',
      },
    ],
    contradictoryFindings: [
      {
        topic: 'Commercialization timeline (2027 vs post-2030)',
        positionA: 'Academic review projects mass commercialization only post-2030.',
        positionB: 'OEM disclosure announces pilot vehicle deployment in 2027.',
        sourceIndices: [1, 2],
        positionASourceIndices: [1],
        positionBSourceIndices: [2],
        positionASourceUrls: ['https://journal.example.org/sulfide-yield'],
        positionBSourceUrls: ['https://oem.example.com/pilot-2027'],
        resolutionStatus: 'unresolved',
        assessment: 'Unresolved divergence between limited pilot shipments and full GWh commercialization.',
      },
    ],
    flaggedUnreliableClaims: ['Unresolved commercialization date conflict (#1 vs #2).'],
    traceabilitySummary: 'Audited 1 claim with 1 unresolved contradiction.',
  };
}

function makeCritic(): CriticOutput {
  return {
    completenessAssessment: 'Needs Refinement',
    evidenceQualitySummary: 'Covers 2027 pilot disclosure and post-2030 academic projection with unresolved timeline conflict.',
    sourceDiversityAssessment: '2 distinct domains across 2 retrieved sources.',
    unansweredSubQuestions: ['What pilot yield percentage has been measured on automotive-scale lines?'],
    criticalInconsistencies: [
      'Commercialization timeline (2027 vs post-2030): Sources #1 vs #2 diverge on pilot vs mass-market scale.',
    ],
    reasoningGaps: ['Pilot GWh capacity not quantified.'],
    missingInformation: ['Measured separator defect rate at commercial line speed.'],
    needsAdditionalResearch: false,
    followUpQueries: [],
    improvementSuggestions: [
      'Reconcile conflicting claims on "Commercialization timeline" across Sources #1 and #2.',
    ],
    finalQualityAssessment: 'Needs Refinement pending reconciled yield disclosure.',
  };
}

function makeReport(): ResearchReport {
  return {
    title: 'Solid-State Battery Commercialization Readiness Report',
    executiveSummary: 'Pilot deployment starts in 2027 while GWh cost parity remains post-2030.',
    methodology: 'Six-agent verification pipeline.',
    keyFindings: [
      {
        heading: 'Pilot vs Mass Scale Divergence',
        summary: 'Sources #1 and #2 point to distinct timelines for pilot vs commercial volume.',
        supportingEvidence: 'OEM pilot disclosure vs academic review.',
        citationIndices: [1, 2],
      },
    ],
    technicalAnalysis: 'Sulfide stack pressure remains an active engineering constraint.',
    comparativeAnalysis: 'Pilot announcements precede commercial volume.',
    supportingEvidenceOverview: '2 primary retrieved sources.',
    contradictoryFindings: ['2027 pilot (#2) vs post-2030 mass commercialization (#1).'],
    uncertainties: ['[Needs Review] Mass-market commercialization year remains contested.'],
    analysisAndInsights: ['Separate pilot demonstration from GWh parity.'],
    verificationResultsSummary: '1 claim audited, 1 contradiction tracked.',
    limitations: ['Yield rates remain undisclosed.'],
    researchGaps: ['Defect rate measurements at scale.'],
    criticalAssessment: 'Needs Refinement on GWh timeline.',
    conclusion: 'Monitor pilot yield updates prior to forecasting commercial adoption.',
    recommendations: ['Audit independent yield disclosures before 2028 capex decisions.'],
    references: [
      {
        index: 1,
        title: 'Journal Review on Sulfide Electrolyte Manufacturing',
        url: 'https://journal.example.org/sulfide-yield',
        domain: 'journal.example.org',
        publishedDate: '2026-01-10',
      },
      {
        index: 2,
        title: 'OEM Pilot Facility Disclosure',
        url: 'https://oem.example.com/pilot-2027',
        domain: 'oem.example.com',
        publishedDate: '2026-02-14',
      },
    ],
    markdownReport: '# Solid-State Battery Report',
    generatedAt: new Date().toISOString(),
  };
}

test('Critic execution disables hidden SDK retries, adapts on transient timeout, and preserves contradictions', async () => {
  const seenCalls: Array<{
    model: string;
    sdkAttempts?: number;
    hasCompactPrompt: boolean;
    hasCompactSystemInstruction: boolean;
    hasCompactSchema: boolean;
    promptText: string;
  }> = [];
  const retryEvents: number[] = [];

  const result = await runCriticAgent({
    question: 'When will solid-state EV batteries reach mass commercialization?',
    depth: 'standard',
    currentCycle: 1,
    maxCycles: 2,
    plan: makePlan(),
    evidence: makeEvidence(),
    analysis: makeAnalysis(),
    verification: makeVerification(),
    timeoutMs: 60,
    onRetry: (attempt) => {
      retryEvents.push(attempt);
    },
    generateJsonFn: ((params) =>
      generateStructuredJson({
        ...params,
        maxAttempts: params.maxAttempts ?? 2,
        totalDeadlineMs: 1200,
        baseDelayMs: 15,
        generateContentFn: async (req: GenerateContentParameters) => {
          const promptText = String(req.contents || '');
          const sysText = String(req.config?.systemInstruction || '');
          const requiredFields =
            (req.config?.responseSchema as { required?: string[] } | undefined)?.required || [];

          seenCalls.push({
            model: String(req.model),
            sdkAttempts: req.config?.httpOptions?.retryOptions?.attempts,
            hasCompactPrompt: promptText.startsWith('Q: '),
            hasCompactSystemInstruction: sysText.startsWith('Critic Agent (cycle '),
            hasCompactSchema: !requiredFields.includes('reasoningGaps'),
            promptText,
          });

          // Attempt 1 stalls beyond 60ms timeout; Attempt 2 succeeds cleanly on fallback model
          if (seenCalls.length === 1) {
            await new Promise((resolve) => setTimeout(resolve, 180));
          }

          return {
            text: JSON.stringify({
              completenessAssessment: 'Sufficient', // Must be overridden to Needs Refinement due to unresolved contradiction!
              evidenceQualitySummary: 'Pilot and post-2030 forecasts compared.',
              unansweredSubQuestions: [],
              criticalInconsistencies: [],
              needsAdditionalResearch: false,
              followUpQueries: [],
              improvementSuggestions: [],
            }),
          };
        },
      })) as typeof generateStructuredJson,
  });

  assert.equal(seenCalls.length, 2);
  assert.deepEqual(retryEvents, [1]);

  // SDK hidden retry loop must be explicitly disabled on every request
  assert.equal(seenCalls[0].sdkAttempts, 1);
  assert.equal(seenCalls[1].sdkAttempts, 1);

  // Critic starts on primary full payload, then immediately switches to fallback + compact payload/system/schema after LOW timeout
  assert.equal(seenCalls[0].model, GEMINI_PRIMARY_MODEL);
  assert.equal(seenCalls[0].hasCompactPrompt, false);
  assert.equal(seenCalls[1].model, GEMINI_FALLBACK_MODEL);
  assert.equal(seenCalls[1].hasCompactPrompt, true);
  assert.equal(seenCalls[1].hasCompactSystemInstruction, true);
  assert.equal(seenCalls[1].hasCompactSchema, true);

  // Both sides of contradiction MUST be present in Critic prompt & compactPrompt
  assert.ok(seenCalls[0].promptText.includes('A(#1)') && seenCalls[0].promptText.includes('B(#2)'));
  assert.ok(seenCalls[1].promptText.includes('A(#1)') && seenCalls[1].promptText.includes('B(#2)'));

  // Output preserves deterministic normalization & both conflicting source indices
  assert.equal(result.completenessAssessment, 'Needs Refinement');
  assert.ok(result.sourceDiversityAssessment && result.sourceDiversityAssessment.includes('2 distinct domains'));
  assert.ok(result.finalQualityAssessment && result.finalQualityAssessment.includes('Needs Refinement'));
  assert.ok(
    result.criticalInconsistencies?.some((item) => item.includes('#1') && item.includes('#2')),
    'Normalized criticalInconsistencies must cite both conflicting sides'
  );
  assert.ok(
    result.improvementSuggestions.some((s) => /Reconcile conflicting claims/i.test(s)),
    'Actionable reconciliation suggestion must be present'
  );
});

test('Critic execution halts retries cleanly when insufficient stage deadline remains instead of launching doomed attempts', async () => {
  let attempts = 0;

  // Simulate realistic production ratio: baseTimeoutMs = 200ms -> minRemainingForRetryMs = 70ms (35%),
  // totalDeadlineMs = 450ms -> Attempt 1 (200ms) + wait (25ms) + Attempt 2 (200ms) leaves ~25ms (< 70ms),
  // so Attempt 3 MUST NOT be launched!
  await assert.rejects(
    () =>
      generateStructuredJson({
        label: 'Critic Agent',
        stage: 'critic',
        thinkingLevel: ThinkingLevel.LOW,
        timeoutMs: 200,
        totalDeadlineMs: 450,
        maxAttempts: 3,
        baseDelayMs: 25,
        systemInstruction: 'Return JSON',
        prompt: 'Audit critic',
        responseSchema: { type: 'OBJECT', properties: { completenessAssessment: { type: 'STRING' } } },
        generateContentFn: async () => {
          attempts += 1;
          await new Promise((resolve) => setTimeout(resolve, 400));
          return { text: '{}' };
        },
      }),
    (err: unknown) => {
      assert.equal(classifyErrorCategory(err), 'timeout');
      assert.match((err as Error).message, /timed out/i);
      return true;
    }
  );

  // Only 2 attempts executed; Attempt 3 skipped cleanly because remaining time (~25ms) < 35% of 200ms (70ms)
  assert.equal(attempts, 2);
});

test('Retry exhaustion across all bounded attempts reports clean timeout error', async () => {
  let calls = 0;
  const models: string[] = [];

  await assert.rejects(
    () =>
      runCriticAgent({
        question: 'Exhaust retries test',
        depth: 'quick',
        currentCycle: 1,
        maxCycles: 2,
        plan: makePlan(),
        evidence: makeEvidence(),
        analysis: makeAnalysis(),
        verification: makeVerification(),
        timeoutMs: 45,
        generateJsonFn: ((params) =>
          generateStructuredJson({
            ...params,
            totalDeadlineMs: 1200,
            maxAttempts: 3,
            baseDelayMs: 10,
            generateContentFn: async (req) => {
              calls += 1;
              models.push(String(req.model));
              await new Promise((resolve) => setTimeout(resolve, 120));
              return { text: '{}' };
            },
          })) as typeof generateStructuredJson,
      }),
    /timed out before returning a response/i
  );

  assert.equal(calls, 3);
  // Attempt 1 tries Primary -> Attempt 2 tries Fallback -> Attempt 3 rotates off stalled Fallback back to Primary LOW
  assert.deepEqual(models, [GEMINI_PRIMARY_MODEL, GEMINI_FALLBACK_MODEL, GEMINI_PRIMARY_MODEL]);
});

test('Active Critic cancellation aborts signal immediately, halts Report Generator, and preserves upstream checkpoints', async () => {
  const tmp = makeTempDb();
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
    let notifyCriticStarted: (() => void) | undefined;
    const criticStarted = new Promise<void>((resolve) => {
      notifyCriticStarted = resolve;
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
      runAnalysisAgent: async () => {
        counts.analysis += 1;
        return makeAnalysis();
      },
      runVerificationAgent: async () => {
        counts.verification += 1;
        return makeVerification();
      },
      runCriticAgent: async (params) => {
        counts.critic += 1;
        notifyCriticStarted?.();
        return await generateStructuredJson<CriticOutput>({
          label: 'Critic Agent',
          stage: 'critic',
          timeoutMs: 5000,
          maxAttempts: 3,
          baseDelayMs: 200,
          signal: params.signal,
          systemInstruction: 'Return JSON',
          prompt: 'Evaluate quality',
          responseSchema: { type: 'OBJECT', properties: { completenessAssessment: { type: 'STRING' } } },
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
      runReportAgent: async () => {
        counts.report += 1;
        return makeReport();
      },
    };

    const orch = createOrchestrator({ store, agents });
    const session = await store.createSession({
      question: 'Cancel during active Critic call',
      depth: 'quick',
      mode: 'balanced',
      maxCycles: 1,
    });

    const runPromise = orch.startSession(session.id);
    await criticStarted;
    await orch.cancelSession(session.id);
    await runPromise;

    const cancelled = await store.getById(session.id);
    assert.equal(observedAbort, true);
    assert.equal(cancelled?.status, 'CANCELLED');
    assert.equal(cancelled?.agents.planner.status, 'COMPLETED');
    assert.equal(cancelled?.agents.research.status, 'COMPLETED');
    assert.equal(cancelled?.agents.analysis.status, 'COMPLETED');
    assert.equal(cancelled?.agents.verification.status, 'NEEDS_REVIEW');
    assert.equal(cancelled?.agents.report.status, 'CANCELLED');
    assert.equal(cancelled?.report, null);
    assert.equal(counts.critic, 1);
    assert.equal(counts.report, 0);
  } finally {
    await store.close();
    tmp.cleanup();
  }
});

test('Critic failure never fabricates quality assessment or runs Report, and checkpoint recovery resumes strictly from Critic', async () => {
  const tmp = makeTempDb();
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
    let shouldFailCritic = true;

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
        return makeAnalysis();
      },
      runVerificationAgent: async () => {
        counts.verification += 1;
        return makeVerification();
      },
      runCriticAgent: async () => {
        counts.critic += 1;
        if (shouldFailCritic) {
          throw new Error('Gemini model request timed out before returning a response. Please resume or retry the stage.');
        }
        return makeCritic();
      },
      runReportAgent: async () => {
        counts.report += 1;
        return makeReport();
      },
    };

    const orch = createOrchestrator({ store, agents });
    const session = await store.createSession({
      question: 'Recover cleanly from failed Critic checkpoint',
      depth: 'standard',
      mode: 'balanced',
      maxCycles: 1,
    });

    // Run 1: Critic fails after Verification completed with NEEDS_REVIEW
    await orch.startSession(session.id);
    const failed = await store.getById(session.id);

    assert.equal(failed?.status, 'FAILED');
    assert.equal(failed?.errorCategory, 'timeout');
    assert.equal(failed?.agents.planner.status, 'COMPLETED');
    assert.equal(failed?.agents.research.status, 'COMPLETED');
    assert.equal(failed?.agents.analysis.status, 'COMPLETED');
    assert.equal(failed?.agents.verification.status, 'NEEDS_REVIEW');
    assert.equal(failed?.agents.critic.status, 'FAILED');
    assert.equal(failed?.agents.report.status, 'QUEUED');
    assert.equal(failed?.critic, null);
    assert.equal(failed?.report, null);
    assert.equal(counts.report, 0);

    // Run 2: Resume strictly from failed Critic checkpoint (preserve upstream outputs)
    shouldFailCritic = false;
    await orch.retrySession(session.id, { restartFromScratch: false });

    // Wait until background resume finishes
    const deadline = Date.now() + 3000;
    let recovered = await store.getById(session.id);
    while (
      Date.now() < deadline &&
      recovered &&
      recovered.status !== 'COMPLETED' &&
      recovered.status !== 'COMPLETED_WITH_WARNINGS' &&
      recovered.status !== 'FAILED'
    ) {
      await new Promise((r) => setTimeout(r, 25));
      recovered = await store.getById(session.id);
    }

    assert.ok(recovered);
    assert.equal(recovered.status, 'COMPLETED_WITH_WARNINGS');
    // Upstream completed stages MUST NOT re-execute on checkpoint recovery
    assert.equal(counts.planner, 1);
    assert.equal(counts.research, 1);
    assert.equal(counts.analysis, 1);
    assert.equal(counts.verification, 1);
    // Only Critic & Report execute during recovery
    assert.equal(counts.critic, 2);
    assert.equal(counts.report, 1);
    assert.equal(recovered.agents.critic.status, 'NEEDS_REVIEW');
    assert.equal(recovered.agents.report.status, 'COMPLETED');
    assert.ok(recovered.critic);
    assert.ok(recovered.report);
  } finally {
    await store.close();
    tmp.cleanup();
  }
});
