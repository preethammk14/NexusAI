import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ThinkingLevel } from '@google/genai';
import { getServerConfig } from '../config/env.ts';
import { runVerificationAgent } from '../agents/verificationAgent.ts';
import { runCriticAgent } from '../agents/criticAgent.ts';
import { runReportAgent } from '../agents/reportAgent.ts';
import { createSessionStore } from '../services/sessionStore.ts';
import { createOrchestrator } from '../orchestration/orchestrator.ts';
import type {
  AnalysisOutput,
  CollectedEvidence,
  CriticOutput,
  ResearchPlan,
  SourceDocument,
  UrlCheckResult,
} from '../../src/types/research.ts';

function makePlan(): ResearchPlan {
  return {
    objective: 'Assess solid-state battery commercialization claims.',
    scopeAndConstraints: '2025-2026 peer-reviewed and OEM engineering disclosures.',
    subQuestions: [
      'What cycle life is demonstrated at cell level?',
      'When does mass-market commercialization begin?',
    ],
    searchQueries: [
      'solid state battery cycle life benchmark',
      'solid state EV commercialization timeline 2027 2030',
    ],
    targetSourceTypes: ['Peer-reviewed papers', 'OEM technical reports'],
    subtasks: [
      {
        id: 'st-1',
        title: 'Collect empirical benchmarks',
        assignedAgent: 'Research Agent',
        rationale: 'Verify lab vs commercial claims',
      },
    ],
  };
}

function makeSources(retrievalStatus: SourceDocument['retrievalStatus'] = 'retrieved'): SourceDocument[] {
  return [
    {
      id: 'src-1',
      index: 1,
      title: 'Journal of Energy Storage Study on Sulfide Solid-State Cells',
      url: 'https://journal.example.org/sulfide-cells-2025',
      domain: 'journal.example.org',
      publishedDate: '2025-10-10',
      snippet: 'Laboratory sulfide cells achieved 800 cycles under high external stack pressure; commercial volume starts post-2030.',
      queryUsed: 'solid state battery cycle life benchmark',
      retrievalStatus,
      provider: retrievalStatus === 'snippet_only' ? 'google_search_grounding' : 'tavily',
    },
    {
      id: 'src-2',
      index: 2,
      title: 'Automaker Pilot Line Roadmap Press Disclosure',
      url: 'https://oem.example.com/solid-state-2027',
      domain: 'oem.example.com',
      publishedDate: '2026-02-01',
      snippet: 'Automaker targets limited pilot vehicle deployment of solid-state batteries in 2027.',
      queryUsed: 'solid state EV commercialization timeline 2027 2030',
      retrievalStatus,
      provider: retrievalStatus === 'snippet_only' ? 'google_search_grounding' : 'tavily',
    },
    {
      id: 'src-3',
      index: 3,
      title: 'Independent Supply Chain Cost Benchmark Report',
      url: 'https://research.example.net/battery-cost-2026',
      domain: 'research.example.net',
      publishedDate: '2026-01-12',
      snippet: 'Dry-room capital intensity keeps sulfide cell cost elevated through 2029.',
      queryUsed: 'solid state EV commercialization timeline 2027 2030',
      retrievalStatus,
      provider: retrievalStatus === 'snippet_only' ? 'google_search_grounding' : 'tavily',
    },
  ];
}

function makeEvidence(retrievalStatus: SourceDocument['retrievalStatus'] = 'retrieved'): CollectedEvidence {
  const sources = makeSources(retrievalStatus);
  return {
    queriesExecuted: [
      'solid state battery cycle life benchmark',
      'solid state EV commercialization timeline 2027 2030',
    ],
    sources,
    extractedFacts: [
      {
        fact: 'Academic study projects mass commercialization post-2030 due to stack pressure.',
        category: 'finding',
        sourceIndex: 1,
        sourceUrl: sources[0].url,
        sourceTitle: sources[0].title,
      },
      {
        fact: 'OEM disclosure announces limited 2027 pilot vehicle deployment.',
        category: 'date',
        sourceIndex: 2,
        sourceUrl: sources[1].url,
        sourceTitle: sources[1].title,
      },
    ],
    retrievalNotes: 'Collected 3 sources.',
    partialExtractionUsed: retrievalStatus === 'snippet_only',
  };
}

function makeAnalysis(): AnalysisOutput {
  return {
    crossSourceComparisons: [
      {
        topic: 'Commercialization timeline',
        consensus: 'Pilot manufacturing trials precede mass production.',
        divergences: 'OEM targets 2027 pilot rollout whereas academic review sees mass adoption post-2030.',
        sourceIndices: [1, 2],
      },
    ],
    keyTrendsAndPatterns: ['Dry-room requirements limit early yield.'],
    importantInsights: ['Pilot launch dates differ sharply from mass-market pricing parity.'],
    technicalImplications: ['High stack pressure remains an engineering hurdle.'],
    economicImplications: ['Cell CapEx exceeds LFP benchmarks.'],
    uncertainties: ['Long-term calendar aging under automotive thermal cycling.'],
    evidenceVsInterpretation: [
      {
        claim: 'Solid-state EVs will achieve mass-market rollout in 2027',
        observedEvidence: 'OEM announces 2027 pilot; academic review projects post-2030 mass commercialization.',
        analyticalInterpretation: 'Pilot volumes in 2027 do not equate to mass-market parity.',
        sourceIndices: [1, 2],
      },
    ],
  };
}

test('Contradictory claims: Verification, Critic, and Report preserve both Position A & Position B sources and refuse false Verified/Sufficient status', async () => {
  const evidence = makeEvidence('retrieved');
  const analysis = makeAnalysis();
  const plan = makePlan();

  const verification = await runVerificationAgent({
    question: 'When will solid-state EV batteries reach commercialization?',
    evidence,
    analysis,
    skipLiveUrlChecks: true,
    generateJsonFn: (async () => ({
      claimChecks: [
        {
          claim: 'Solid-state EVs will achieve mass-market rollout in 2027',
          // Simulate model overly optimistic or marking Verified despite conflict
          verdict: 'Verified',
          rationale: 'OEM announced 2027 target while academic review cites post-2030 timeline.',
          supportingSourceIndices: [1, 2],
          conflictingSourceIndices: [1],
          verificationProcess: 'Checked against retrieved source snippet, publication metadata, and HTTP reachability check',
        },
        {
          claim: 'Dry-room capital intensity keeps sulfide cell cost elevated through 2029',
          verdict: 'Verified',
          rationale: 'Supported by cost benchmark and journal study.',
          supportingSourceIndices: [1, 3],
          verificationProcess: 'Checked against retrieved source snippet, publication metadata, and HTTP reachability check',
        },
      ],
      contradictoryFindings: [
        {
          topic: 'Commercialization timeline (2027 vs post-2030)',
          positionA: 'Academic manufacturing review projects mass commercialization only after 2030.',
          positionB: 'OEM press disclosure announces initial solid-state vehicle deployment in 2027.',
          sourceIndices: [1, 2],
          positionASourceIndices: [1],
          positionBSourceIndices: [2],
          resolutionStatus: 'unresolved',
          assessment: 'Unresolved divergence between limited pilot vehicle launch and mass-market readiness.',
        },
      ],
      flaggedUnreliableClaims: [],
      traceabilitySummary: 'Audited 2 claims with 1 unresolved contradiction.',
    })) as unknown as NonNullable<Parameters<typeof runVerificationAgent>[0]['generateJsonFn']>,
  });

  // Conflicting claim must NEVER remain Verified
  assert.equal(verification.claimChecks[0].verdict, 'Needs Review');
  assert.deepEqual(verification.claimChecks[0].conflictingSourceIndices, [1]);
  assert.deepEqual(verification.claimChecks[0].conflictingSourceUrls, [evidence.sources[0].url]);

  // Independent corroborated claim across #1 and #3 (both retrieved & accessible) stays Verified
  assert.equal(verification.claimChecks[1].verdict, 'Verified');

  // Contradiction preserves both Position A and Position B sources & URLs
  const conflict = verification.contradictoryFindings[0];
  assert.deepEqual(conflict.positionASourceIndices, [1]);
  assert.deepEqual(conflict.positionBSourceIndices, [2]);
  assert.deepEqual(conflict.positionASourceUrls, [evidence.sources[0].url]);
  assert.deepEqual(conflict.positionBSourceUrls, [evidence.sources[1].url]);
  assert.deepEqual(conflict.sourceIndices, [1, 2]);

  // Critic evaluates contradiction even if raw Critic LLM tried to return "Sufficient" & empty inconsistencies
  const critic = await runCriticAgent({
    question: 'When will solid-state EV batteries reach commercialization?',
    depth: 'standard',
    currentCycle: 1,
    maxCycles: 2,
    plan,
    evidence,
    analysis,
    verification,
    generateJsonFn: (async () => ({
      completenessAssessment: 'Sufficient',
      evidenceQualitySummary: 'Covers cycle life and timeline claims.',
      sourceDiversityAssessment: '3 distinct domains.',
      unansweredSubQuestions: [],
      criticalInconsistencies: [],
      reasoningGaps: ['Pilot volume vs GWh-scale yield unclear.'],
      missingInformation: ['2027 pilot line unit volume disclosure.'],
      needsAdditionalResearch: true,
      followUpQueries: [
        'solid state EV commercialization timeline 2027 2030', // exact duplicate of executed query -> must be filtered!
        'OEM solid-state 2027 pilot volume production capacity GWh',
      ],
      improvementSuggestions: [],
      finalQualityAssessment: 'Needs primary reconciliation on 2027 rollout scope.',
    })) as unknown as NonNullable<Parameters<typeof runCriticAgent>[0]['generateJsonFn']>,
  });

  // Critic refuses false "Sufficient" due to unresolved contradiction
  assert.equal(critic.completenessAssessment, 'Needs Refinement');
  assert.ok(
    critic.criticalInconsistencies?.some((item) => item.includes('#1') && item.includes('#2')),
    'Critic must preserve both conflicting source indices in criticalInconsistencies'
  );
  assert.ok(
    critic.improvementSuggestions.some((s) => s.includes('Reconcile conflicting claims')),
    'Critic must generate actionable contradiction reconciliation recommendation'
  );
  assert.deepEqual(critic.followUpQueries, [
    'OEM solid-state 2027 pilot volume production capacity GWh',
  ]);

  // Report preserves both positions' citations and surfaces non-verified claim caveats + URLs
  const report = await runReportAgent({
    question: 'When will solid-state EV batteries reach commercialization?',
    depth: 'standard',
    mode: 'balanced',
    cyclesExecuted: 1,
    plan,
    evidence,
    analysis,
    verification,
    critic,
    generateJsonFn: (async () => ({
      title: 'Solid-State EV Battery Readiness Audit',
      executiveSummary: 'Dry-room CapEx constrains sulfide commercialization while 2027 vs 2030 timelines conflict.',
      methodology: 'Multi-agent synthesis with verification.',
      keyFindings: [
        {
          heading: 'Timeline Divergence',
          summary: 'Pilot launch targets remain disputed between pilot disclosures and academic forecasts.',
          supportingEvidence: 'Sources #1 and #2 report conflicting commercialization horizons.',
          citationIndices: [1, 2, 999], // 999 invalid index must be stripped
        },
      ],
      technicalAnalysis: 'Stack pressure and dry-room assembly constrain scalability.',
      comparativeAnalysis: 'OEM announcements diverge from peer-reviewed forecasts.',
      supportingEvidenceOverview: 'Grounded in 3 distinct domains.',
      contradictoryFindings: [], // intentionally empty from LLM -> Report post-processor must inject Verification contradiction!
      uncertainties: [],
      analysisAndInsights: ['Pilot vs mass-production timelines must be separated.'],
      verificationResultsSummary: '',
      limitations: [],
      researchGaps: [],
      criticalAssessment: '',
      conclusion: 'Commercial timelines remain uncertain pending verified pilot yield disclosures.',
      recommendations: [],
    })) as unknown as NonNullable<Parameters<typeof runReportAgent>[0]['generateJsonFn']>,
  });

  assert.deepEqual(report.keyFindings[0].citationIndices, [1, 2]);
  assert.ok(
    report.contradictoryFindings.some(
      (c) => c.includes('#1') && c.includes('#2') && c.includes('Commercialization timeline')
    ),
    'Report must include both conflicting source indices in contradictoryFindings'
  );
  assert.ok(
    report.uncertainties?.some((u) => u.includes('[Needs Review]')),
    'Report must carry Needs Review caveat in uncertainties'
  );
  assert.equal(report.references.length, 3);
  assert.equal(report.references[0].url, evidence.sources[0].url);
  assert.equal(report.references[1].url, evidence.sources[1].url);
  assert.ok(report.markdownReport.includes(evidence.sources[0].url));
  assert.ok(report.markdownReport.includes(evidence.sources[1].url));
});

test('Insufficient evidence: 0-source -> Unverifiable, single-source -> Partially Verified, unreachable URL -> Needs Review', async () => {
  const evidence = makeEvidence('retrieved');
  const analysis = makeAnalysis();

  const urlChecksMock: UrlCheckResult[] = [
    {
      sourceIndex: 1,
      url: evidence.sources[0].url,
      validSyntax: true,
      accessible: true,
      httpStatus: 200,
      checkedAt: new Date().toISOString(),
      note: 'URL responded cleanly.',
    },
    {
      sourceIndex: 2,
      url: evidence.sources[1].url,
      validSyntax: true,
      accessible: false,
      httpStatus: 404,
      checkedAt: new Date().toISOString(),
      note: 'HTTP 404 returned during check.',
    },
    {
      sourceIndex: 3,
      url: evidence.sources[2].url,
      validSyntax: true,
      accessible: true,
      httpStatus: 200,
      checkedAt: new Date().toISOString(),
      note: 'URL responded cleanly.',
    },
  ];

  const verification = await runVerificationAgent({
    question: 'Verify solid-state battery metrics',
    evidence,
    analysis,
    urlCheckFn: async () => urlChecksMock,
    generateJsonFn: (async () => ({
      claimChecks: [
        {
          claim: 'Claim with fabricated or missing source index',
          verdict: 'Verified',
          rationale: 'Claimed without real evidence.',
          supportingSourceIndices: [42], // non-existent index!
          verificationProcess: 'Checked against retrieved source snippet, publication metadata, and HTTP reachability check',
        },
        {
          claim: 'Single-source sulfide stack pressure claim',
          verdict: 'Verified',
          rationale: 'Backed by Source #1 only.',
          supportingSourceIndices: [1],
          verificationProcess: 'Checked against retrieved source snippet, publication metadata, and HTTP reachability check',
        },
        {
          claim: 'Claim relying on unreachable OEM URL',
          verdict: 'Verified',
          rationale: 'Cited Source #2 and #3.',
          supportingSourceIndices: [2, 3], // #2 is HTTP 404!
          verificationProcess: 'Checked against retrieved source snippet, publication metadata, and HTTP reachability check',
        },
      ],
      contradictoryFindings: [],
      flaggedUnreliableClaims: [],
      traceabilitySummary: 'Audited 3 claims with insufficient/unreachable backing.',
    })) as unknown as NonNullable<Parameters<typeof runVerificationAgent>[0]['generateJsonFn']>,
  });

  assert.equal(verification.claimChecks[0].verdict, 'Unverifiable');
  assert.deepEqual(verification.claimChecks[0].supportingSourceIndices, []);

  assert.equal(verification.claimChecks[1].verdict, 'Partially Verified');
  assert.match(verification.claimChecks[1].rationale, /fewer than two/i);

  assert.equal(verification.claimChecks[2].verdict, 'Needs Review');
  assert.match(verification.claimChecks[2].rationale, /HTTP validation/i);
  assert.ok(
    verification.flaggedUnreliableClaims.some((msg) => msg.includes('Source #2')),
    'Unreachable URL #2 must be flagged'
  );
});

test('Snippet-only sources: multi-source Verified verdict is downgraded to Partially Verified and Critic/Report preserve snippet caveats', async () => {
  const snippetEvidence = makeEvidence('snippet_only');
  const analysis = makeAnalysis();
  const plan = makePlan();

  const verification = await runVerificationAgent({
    question: 'Verify solid-state dry room costs from snippets',
    evidence: snippetEvidence,
    analysis,
    skipLiveUrlChecks: true,
    generateJsonFn: (async () => ({
      claimChecks: [
        {
          claim: 'Dry-room assembly increases manufacturing CapEx',
          verdict: 'Verified',
          rationale: 'Mentioned in two search snippets.',
          supportingSourceIndices: [1, 3],
          verificationProcess: 'Checked against retrieved source snippet, publication metadata, and HTTP reachability check',
        },
      ],
      contradictoryFindings: [],
      flaggedUnreliableClaims: [],
      traceabilitySummary: 'Snippet-only audit.',
    })) as unknown as NonNullable<Parameters<typeof runVerificationAgent>[0]['generateJsonFn']>,
  });

  // Even with 2 accessible URLs, snippet_only retrieval cannot earn "Verified"
  assert.equal(verification.claimChecks[0].verdict, 'Partially Verified');
  assert.match(verification.claimChecks[0].rationale, /snippet-only/i);
  assert.ok(
    verification.flaggedUnreliableClaims.some((f) => /snippet-only/i.test(f)),
    'Flagged notices must warn about all-snippet retrieval'
  );

  // Critic flags all-snippet retrieval as Needs Refinement with primary-source suggestion and forces needsAdditionalResearch=false at maxCycles
  const critic = await runCriticAgent({
    question: 'Verify solid-state dry room costs from snippets',
    depth: 'quick',
    currentCycle: 2,
    maxCycles: 2,
    plan,
    evidence: snippetEvidence,
    analysis,
    verification,
    generateJsonFn: (async () => ({
      completenessAssessment: 'Sufficient',
      evidenceQualitySummary: 'Covers dry-room cost points.',
      sourceDiversityAssessment: '3 domains.',
      unansweredSubQuestions: [],
      criticalInconsistencies: [],
      reasoningGaps: [],
      missingInformation: [],
      needsAdditionalResearch: true, // at maxCycles=2, must be forced false
      followUpQueries: ['new follow up query'],
      improvementSuggestions: [],
      finalQualityAssessment: 'Snippet-level findings.',
    })) as unknown as NonNullable<Parameters<typeof runCriticAgent>[0]['generateJsonFn']>,
  });

  assert.equal(critic.completenessAssessment, 'Needs Refinement');
  assert.equal(critic.needsAdditionalResearch, false);
  assert.ok(
    critic.improvementSuggestions.some((s) => /full primary documents/i.test(s)),
    'Critic must recommend retrieving full primary documents'
  );
});

test('Incomplete verification: runVerificationAgent throws and orchestrator halts without running Critic/Report while preserving checkpoints', async () => {
  const evidence = makeEvidence('retrieved');
  const analysis = makeAnalysis();

  // Direct unit check on runVerificationAgent
  await assert.rejects(
    () =>
      runVerificationAgent({
        question: 'Incomplete verification test',
        evidence,
        analysis,
        skipLiveUrlChecks: true,
        generateJsonFn: (async () => ({
          claimChecks: [],
          contradictoryFindings: [],
          flaggedUnreliableClaims: [],
          traceabilitySummary: '',
        })) as unknown as NonNullable<Parameters<typeof runVerificationAgent>[0]['generateJsonFn']>,
      }),
    /incomplete audit without claim checks/i
  );

  // Orchestrator integration check: upstream checkpoints remain COMPLETED, Critic & Report stay QUEUED
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexusai-verif-test-'));
  const dbPath = path.join(tmpDir, 'test.db');
  const store = createSessionStore({ dbPath });
  let criticCalled = 0;
  let reportCalled = 0;

  try {
    const orch = createOrchestrator({
      store,
      agents: {
        runPlannerAgent: async () => makePlan(),
        runResearchAgent: async () => ({
          evidence,
          providersUsed: new Set(['tavily']),
        }),
        runAnalysisAgent: async () => analysis,
        runVerificationAgent: async () => ({
          claimChecks: [],
          contradictoryFindings: [],
          flaggedUnreliableClaims: [],
          traceabilitySummary: '',
        }),
        runCriticAgent: async () => {
          criticCalled += 1;
          return {} as CriticOutput;
        },
        runReportAgent: async () => {
          reportCalled += 1;
          throw new Error('Should not run report');
        },
      },
    });

    const session = await store.createSession({
      question: 'Orchestrator incomplete verification guard test',
      depth: 'quick',
      mode: 'balanced',
      maxCycles: 1,
    });

    await orch.startSession(session.id);
    const failed = await store.getById(session.id);

    assert.equal(failed?.status, 'FAILED');
    assert.equal(failed?.agents.planner.status, 'COMPLETED');
    assert.equal(failed?.agents.research.status, 'COMPLETED');
    assert.equal(failed?.agents.analysis.status, 'COMPLETED');
    assert.equal(failed?.agents.verification.status, 'FAILED');
    assert.match(failed?.agents.verification.error || '', /incomplete audit/i);
    assert.equal(failed?.agents.critic.status, 'QUEUED');
    assert.equal(failed?.agents.report.status, 'QUEUED');
    assert.equal(criticCalled, 0);
    assert.equal(reportCalled, 0);
    assert.ok(failed?.plan);
    assert.ok(failed?.evidence);
    assert.ok(failed?.analysis);
  } finally {
    await store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Critic Agent uses ThinkingLevel.LOW, bounds oversized prompts cleanly, and scales stage timeout above 55s', async () => {
  const prevAgent = process.env.AGENT_TIMEOUT_MS;
  const prevCritic = process.env.GEMINI_CRITIC_TIMEOUT_MS;
  try {
    process.env.AGENT_TIMEOUT_MS = '120000';
    delete process.env.GEMINI_CRITIC_TIMEOUT_MS;
    const cfg = getServerConfig();
    assert.equal(cfg.stageTimeouts.critic, 70000);
  } finally {
    if (prevAgent === undefined) delete process.env.AGENT_TIMEOUT_MS;
    else process.env.AGENT_TIMEOUT_MS = prevAgent;
    if (prevCritic === undefined) delete process.env.GEMINI_CRITIC_TIMEOUT_MS;
    else process.env.GEMINI_CRITIC_TIMEOUT_MS = prevCritic;
  }

  let capturedThinking: ThinkingLevel | undefined;
  let capturedPromptLen = 0;
  let capturedCompactLen = 0;

  const largePlan: ResearchPlan = {
    ...makePlan(),
    subQuestions: Array.from({ length: 14 }, (_, i) => `Sub-question ${i + 1}: ` + 'x'.repeat(240)),
  };
  const baseEvidence = makeEvidence('retrieved');
  const largeEvidence: CollectedEvidence = {
    ...baseEvidence,
    queriesExecuted: Array.from({ length: 14 }, (_, i) => `executed query ${i + 1} ` + 'q'.repeat(160)),
  };

  await runCriticAgent({
    question: 'Long deep-dive question ' + 'z'.repeat(800),
    depth: 'deep',
    currentCycle: 1,
    maxCycles: 2,
    plan: largePlan,
    evidence: largeEvidence,
    analysis: makeAnalysis(),
    verification: {
      claimChecks: Array.from({ length: 12 }, (_, i) => ({
        claim: `Claim ${i + 1}: ` + 'c'.repeat(220),
        verdict: 'Verified' as const,
        rationale: 'r'.repeat(240),
        supportingSourceIndices: [1, 3],
        supportingSourceUrls: [baseEvidence.sources[0].url, baseEvidence.sources[2].url],
        verificationProcess: 'Checked',
      })),
      contradictoryFindings: [],
      flaggedUnreliableClaims: Array.from({ length: 12 }, (_, i) => `Flag ${i + 1}: ` + 'f'.repeat(200)),
      traceabilitySummary: 'Audited 12 claims.',
    },
    generateJsonFn: (async (req: Parameters<NonNullable<Parameters<typeof runCriticAgent>[0]['generateJsonFn']>>[0]) => {
      capturedThinking = req.thinkingLevel;
      capturedPromptLen = req.prompt.length;
      capturedCompactLen = (req.compactPrompt || '').length;
      return {
        completenessAssessment: 'Sufficient',
        evidenceQualitySummary: 'Bounded test summary.',
        sourceDiversityAssessment: '3 domains.',
        unansweredSubQuestions: [],
        criticalInconsistencies: [],
        reasoningGaps: [],
        missingInformation: [],
        needsAdditionalResearch: false,
        followUpQueries: [],
        improvementSuggestions: ['Track verified pilot metrics.'],
        finalQualityAssessment: 'Sufficient.',
      };
    }) as unknown as NonNullable<Parameters<typeof runCriticAgent>[0]['generateJsonFn']>,
  });

  assert.equal(capturedThinking, ThinkingLevel.LOW);
  assert.ok(capturedPromptLen < 5500, `Expected bounded prompt (<5500 chars), got ${capturedPromptLen}`);
  assert.ok(capturedCompactLen > 0 && capturedCompactLen < capturedPromptLen, 'compactPrompt must be shorter than full prompt');
});

