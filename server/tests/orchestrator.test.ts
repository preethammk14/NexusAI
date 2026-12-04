import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSessionStore, type DurableSessionStore } from '../services/sessionStore.ts';
import { createOrchestrator, type OrchestratorAgents } from '../orchestration/orchestrator.ts';
import { withRetry, parseRetryAfterMs } from '../services/geminiClient.ts';
import {
  getDefaultSqliteDbPath,
  validatePostgresUrl,
  validateSqliteDbPath,
} from '../config/env.ts';
import {
  checkSourceUrlsAccessibility,
  isSafePublicHttpUrl,
  searchWithTavily,
} from '../research/webSearch.ts';
import {
  canTransitionSession,
  ORDERED_AGENT_IDS,
} from '../orchestration/stateMachine.ts';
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexusai-test-'));
  return {
    dir,
    dbPath: path.join(dir, 'nexusai-test.db'),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

function makePlan(): ResearchPlan {
  return {
    objective: 'Evaluate solid-state battery commercialization readiness.',
    scopeAndConstraints: '2024-2026 primary engineering announcements and empirical benchmarks.',
    searchStrategy: 'Combine peer-reviewed solid electrolyte literature and OEM pilot line filings.',
    requiredEvidence: ['Cycle life metrics', 'Pilot line timelines'],
    completionCriteria: ['Sub-questions addressed with verified URLs'],
    subQuestions: [
      'What are current energy density and cycle-life benchmarks?',
      'What manufacturing bottlenecks delay automotive scale-up?',
    ],
    searchQueries: ['solid state EV battery commercialization 2025 2026', 'sulfide solid electrolyte pilot line bottlenecks'],
    targetSourceTypes: ['Technical papers', 'OEM technical disclosures'],
    subtasks: [
      { id: 't1', title: 'Retrieve battery benchmarks', assignedAgent: 'Research Agent', rationale: 'Establish baseline' },
      { id: 't2', title: 'Audit timeline claims', assignedAgent: 'Verification Agent', rationale: 'Avoid hype' },
    ],
  };
}

function makeEvidence(cycle = 1): CollectedEvidence {
  return {
    queriesExecuted: cycle === 1 ? ['query 1', 'query 2'] : ['query 1', 'query 2', 'follow up query'],
    sources: [
      {
        id: 'src-1',
        index: 1,
        title: 'Solid-State Electrolyte Manufacturing Review',
        url: 'https://example.org/solid-state-review',
        domain: 'example.org',
        publisher: 'Example Journal',
        publishedDate: '2025-11-01',
        snippet: 'Sulfide electrolytes achieve high ionic conductivity but remain moisture-sensitive.',
        queryUsed: 'query 1',
        associatedSubQuestion: 'What manufacturing bottlenecks delay automotive scale-up?',
        relevance: 'high',
        retrievalStatus: 'retrieved',
        provider: 'tavily',
      },
      {
        id: 'src-2',
        index: 2,
        title: 'Automotive OEM Solid-State Pilot Update',
        url: 'https://example.com/oem-pilot-update',
        domain: 'example.com',
        publisher: 'Example Automotive',
        publishedDate: '2026-01-15',
        snippet: 'Pilot lines target limited production runs in 2027-2028.',
        queryUsed: 'query 2',
        associatedSubQuestion: 'What are current energy density and cycle-life benchmarks?',
        relevance: 'high',
        retrievalStatus: 'retrieved',
        provider: 'tavily',
      },
    ],
    extractedFacts: [
      {
        fact: 'Sulfide solid electrolytes require ultra-dry room processing.',
        category: 'finding',
        sourceIndex: 1,
        sourceUrl: 'https://example.org/solid-state-review',
        sourceTitle: 'Solid-State Electrolyte Manufacturing Review',
      },
      {
        fact: 'OEM pilot lines target 2027-2028 low-volume runs.',
        category: 'date',
        sourceIndex: 2,
        sourceUrl: 'https://example.com/oem-pilot-update',
        sourceTitle: 'Automotive OEM Solid-State Pilot Update',
      },
    ],
    retrievalNotes: 'Retrieved 2 public sources.',
    partialExtractionUsed: false,
  };
}

function makeAnalysis(): AnalysisOutput {
  return {
    crossSourceComparisons: [
      {
        topic: 'Commercialization timeline',
        consensus: 'Pilot production begins late decade.',
        divergences: 'Mass-market cost parity estimates vary.',
        sourceIndices: [1, 2],
      },
    ],
    keyTrendsAndPatterns: ['Shift toward dry-room sulfide processing'],
    importantInsights: ['Dry-room CapEx remains a central bottleneck.'],
    technicalImplications: ['Moisture sensitivity increases cell assembly complexity.'],
    economicImplications: ['Higher initial cell cost compared to LFP.'],
    uncertainties: ['Long-term stack pressure degradation under automotive vibration.'],
    evidenceVsInterpretation: [
      {
        claim: 'Pilot production targeted for 2027-2028',
        observedEvidence: 'OEM technical update cites 2027-2028 pilot timelines.',
        analyticalInterpretation: 'Mass volume adoption likely follows after 2028.',
        sourceIndices: [2],
      },
    ],
  };
}

function makeVerification(opts?: { withWarnings?: boolean }): VerificationOutput {
  if (opts?.withWarnings) {
    return {
      claimChecks: [
        {
          claim: 'Dry-room assembly increases manufacturing cost',
          verdict: 'Verified',
          rationale: 'Supported by peer-reviewed manufacturing analysis.',
          supportingSourceIndices: [1],
          supportingSourceUrls: ['https://example.org/solid-state-review'],
          verificationProcess: 'Checked against retrieved source snippet and metadata',
        },
        {
          claim: 'Mass market cost parity achieved by 2027',
          verdict: 'Contradicted',
          rationale: 'Source #2 specifies limited pilot runs rather than mass cost parity.',
          supportingSourceIndices: [2],
          supportingSourceUrls: ['https://example.com/oem-pilot-update'],
          verificationProcess: 'Cross-checked against retrieved OEM update',
        },
        {
          claim: 'Exact stack pressure warranty duration',
          verdict: 'Needs Review',
          rationale: 'Primary durability datasets are not disclosed in retrieved snippets.',
          supportingSourceIndices: [1],
          supportingSourceUrls: ['https://example.org/solid-state-review'],
          verificationProcess: 'Flagged for full-text primary inspection',
        },
      ],
      contradictoryFindings: [
        {
          topic: 'Commercial timeline',
          positionA: '2027 limited pilot launch',
          positionB: 'Post-2028 mass adoption',
          sourceIndices: [1, 2],
          assessment: 'Pilot availability differs from mass-market pricing parity.',
        },
      ],
      flaggedUnreliableClaims: ['2027 mass-market cost parity claim contradicted by pilot announcements.'],
      urlChecks: [
        {
          sourceIndex: 1,
          url: 'https://example.org/solid-state-review',
          validSyntax: true,
          accessible: true,
          httpStatus: 200,
          checkedAt: new Date().toISOString(),
        },
      ],
      traceabilitySummary: '3 claims audited; 1 contradicted, 1 marked Needs Review.',
    };
  }

  return {
    claimChecks: [
      {
        claim: 'Dry-room assembly required for sulfide solid electrolytes',
        verdict: 'Verified',
        rationale: 'Supported by retrieved manufacturing literature.',
        supportingSourceIndices: [1, 2],
        supportingSourceUrls: [
          'https://example.org/solid-state-review',
          'https://example.com/oem-pilot-update',
        ],
        verificationProcess: 'Checked against retrieved source snippets and metadata',
      },
    ],
    contradictoryFindings: [],
    flaggedUnreliableClaims: [],
    traceabilitySummary: 'All audited claims verified against retrieved sources.',
  };
}

function makeCritic(opts?: { needsMore?: boolean }): CriticOutput {
  return {
    completenessAssessment: opts?.needsMore ? 'Needs Refinement' : 'Sufficient',
    evidenceQualitySummary: opts?.needsMore
      ? 'Additional data needed on stack pressure durability.'
      : 'Adequate coverage across planned sub-questions.',
    sourceDiversityAssessment: '2 independent domains sampled.',
    unansweredSubQuestions: opts?.needsMore ? ['Stack pressure lifecycle'] : [],
    criticalInconsistencies: [],
    reasoningGaps: opts?.needsMore ? ['Missing stack pressure cycle data'] : [],
    missingInformation: opts?.needsMore ? ['Longitudinal cycle data'] : [],
    needsAdditionalResearch: Boolean(opts?.needsMore),
    followUpQueries: opts?.needsMore ? ['solid state battery stack pressure cycle life'] : [],
    improvementSuggestions: ['Track 2027 pilot line yield disclosures.'],
    finalQualityAssessment: opts?.needsMore ? 'Requires second cycle.' : 'Ready for final report.',
  };
}

function makeReport(): ResearchReport {
  return {
    title: 'Solid-State EV Battery Commercialization Report',
    executiveSummary: 'Dry-room manufacturing and pilot scale-up govern 2027-2028 readiness.',
    methodology: 'Six-agent verification pipeline across primary technical and OEM sources.',
    keyFindings: [
      {
        heading: 'Dry-Room Requirements',
        summary: 'Sulfide electrolytes require stringent humidity control.',
        supportingEvidence: 'Manufacturing review highlights dry-room overhead.',
        citationIndices: [1],
      },
    ],
    technicalAnalysis: 'Sulfide interfacial stability and stack pressure remain key parameters.',
    comparativeAnalysis: 'Sources align on pilot timelines while diverging on cost parity dates.',
    supportingEvidenceOverview: 'Grounded in retrieved manufacturing and OEM disclosures.',
    contradictoryFindings: [],
    uncertainties: ['Field durability past 1,000 fast-charge cycles.'],
    analysisAndInsights: ['Pilot timelines center on 2027-2028.'],
    verificationResultsSummary: 'Claims audited against retrieved URLs.',
    limitations: ['Snippet-based retrieval without paywalled datasets.'],
    researchGaps: ['Verified pilot yield figures at GWh scale.'],
    criticalAssessment: 'Sound core evidence with transparent scope boundaries.',
    conclusion: 'Commercialization proceeds via limited pilot lines before mass deployment.',
    recommendations: ['Monitor 2027 pilot line yield disclosures before procurement commitments.'],
    references: [
      {
        index: 1,
        title: 'Solid-State Electrolyte Manufacturing Review',
        url: 'https://example.org/solid-state-review',
        domain: 'example.org',
        publishedDate: '2025-11-01',
      },
    ],
    markdownReport: '# Report\n\n## Research Gaps\n- Yield\n\n## Recommendations\n- Monitor\n',
    generatedAt: new Date().toISOString(),
  };
}

function createTrackingMockAgents(options?: {
  failOnceOn?: AgentId;
  hangAndThrowOn?: AgentId;
  onBeforeAgent?: (agentId: AgentId, cycle: number) => Promise<void> | void;
  verificationWarnings?: boolean;
  criticNeedsMoreCycle1?: boolean;
}): { agents: OrchestratorAgents; counts: Record<AgentId, number> } {
  const counts: Record<AgentId, number> = {
    planner: 0,
    research: 0,
    analysis: 0,
    verification: 0,
    critic: 0,
    report: 0,
  };
  let failedAlready = false;

  const maybeFail = async (id: AgentId, cycle: number) => {
    await options?.onBeforeAgent?.(id, cycle);
    if (options?.failOnceOn === id && !failedAlready) {
      failedAlready = true;
      throw new Error(`Simulated transient failure on ${id}`);
    }
    if (options?.hangAndThrowOn === id) {
      throw new Error(`Simulated crash at ${id}`);
    }
  };

  const agents: OrchestratorAgents = {
    runPlannerAgent: async () => {
      await maybeFail('planner', 1);
      counts.planner += 1;
      return makePlan();
    },
    runResearchAgent: async () => {
      await maybeFail('research', counts.research + 1);
      counts.research += 1;
      return {
        evidence: makeEvidence(counts.research),
        providersUsed: new Set(['tavily']),
      };
    },
    runAnalysisAgent: async () => {
      await maybeFail('analysis', counts.analysis + 1);
      counts.analysis += 1;
      return makeAnalysis();
    },
    runVerificationAgent: async () => {
      await maybeFail('verification', counts.verification + 1);
      counts.verification += 1;
      return makeVerification({ withWarnings: options?.verificationWarnings });
    },
    runCriticAgent: async (p) => {
      await maybeFail('critic', p.currentCycle);
      counts.critic += 1;
      return makeCritic({
        needsMore: Boolean(options?.criticNeedsMoreCycle1 && p.currentCycle === 1),
      });
    },
    runReportAgent: async () => {
      await maybeFail('report', 1);
      counts.report += 1;
      return makeReport();
    },
  };

  return { agents, counts };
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
    await new Promise((r) => setTimeout(r, 20));
  }
  const latest = await store.getById(sessionId);
  throw new Error(`Timed out waiting for ${targets.join('/')}; got ${latest?.status}`);
}

test('Scenario 1: All six agents complete cleanly and persist checkpoints', async () => {
  const tmp = makeTempDbPaths();
  const store = createSessionStore({ dbPath: tmp.dbPath });
  try {
    const { agents, counts } = createTrackingMockAgents();
    const orch = createOrchestrator({ store, agents, leaseTtlMs: 10000, heartbeatIntervalMs: 2000 });
    const session = await store.createSession({
      question: 'Test all six agents executing cleanly',
      depth: 'quick',
      mode: 'balanced',
      maxCycles: 1,
    });

    await orch.startSession(session.id);
    const done = await store.getById(session.id);

    assert.equal(done?.status, 'COMPLETED');
    assert.equal(done?.currentStage, 'completed');
    assert.ok(done?.report);
    for (const id of ORDERED_AGENT_IDS) {
      assert.equal(counts[id], 1, `Expected ${id} to run exactly once`);
      assert.equal(done?.agents[id].status, 'COMPLETED');
    }
  } finally {
    await store.close();
    tmp.cleanup();
  }
});

test('Scenarios 2-7 & 16: Simulated server restarts at every stage resume without rerunning completed agents and History restores state', async () => {
  const interruptBeforeAgents: AgentId[] = ['research', 'analysis', 'verification', 'critic', 'report'];

  for (const crashBefore of interruptBeforeAgents) {
    const tmp = makeTempDbPaths();
    let store1: DurableSessionStore | null = createSessionStore({ dbPath: tmp.dbPath });
    let store2: DurableSessionStore | null = null;
    try {
      // Server Instance 1 crashes right before `crashBefore` executes
      const firstRun = createTrackingMockAgents({ hangAndThrowOn: crashBefore });
      const orch1 = createOrchestrator({ store: store1, agents: firstRun.agents });
      const session = await store1.createSession({
        question: `Restart recovery test crashing before ${crashBefore}`,
        depth: 'quick',
        mode: 'balanced',
        maxCycles: 1,
      });

      await orch1.startSession(session.id);
      const crashedState = await store1.getById(session.id);
      assert.equal(crashedState?.status, 'FAILED');
      await store1.close();
      store1 = null;

      // Server Instance 2 boots against the SAME durable SQLite database
      store2 = createSessionStore({ dbPath: tmp.dbPath });
      await store2.init();
      const historyBeforeResume = await store2.listAll();
      assert.equal(historyBeforeResume.length, 1);
      assert.equal(historyBeforeResume[0].id, session.id);

      const secondRun = createTrackingMockAgents();
      const orch2 = createOrchestrator({ store: store2, agents: secondRun.agents });
      await orch2.resumeSession(session.id);
      const completed = await waitForStatus(store2, session.id, ['COMPLETED']);

      assert.equal(completed.status, 'COMPLETED');
      const crashIdx = ORDERED_AGENT_IDS.indexOf(crashBefore);
      for (let i = 0; i < ORDERED_AGENT_IDS.length; i++) {
        const id = ORDERED_AGENT_IDS[i];
        if (i < crashIdx) {
          assert.equal(
            secondRun.counts[id],
            0,
            `Completed agent ${id} must NOT rerun on recovery before ${crashBefore}`
          );
        } else {
          assert.equal(
            secondRun.counts[id],
            1,
            `Pending/failed agent ${id} must run once on recovery`
          );
        }
      }
    } finally {
      await store1?.close();
      await store2?.close();
      tmp.cleanup();
    }
  }
});

test('Scenario 6 (in-flight crash): Server restarts while Critic Agent is RUNNING with active/expired lease and auto-recovers', async () => {
  const tmp = makeTempDbPaths();
  const store1 = createSessionStore({ dbPath: tmp.dbPath });
  const store2 = createSessionStore({ dbPath: tmp.dbPath });
  try {
    await store1.init();
    const session = await store1.createSession({
      question: 'Crash while Critic Agent is mid-flight RUNNING',
      depth: 'quick',
      mode: 'balanced',
      maxCycles: 1,
    });

    // Simulate stages 1-4 completed & Critic stuck in RUNNING when node process died
    await store1.updateSession(session.id, (s) => {
      s.status = 'RUNNING';
      s.currentStage = 'critic';
      s.currentAgent = 'critic';
      s.leaseOwner = 'dead-worker-pid-999';
      s.leaseExpiresAt = new Date(Date.now() + 60000).toISOString();
      s.plan = makePlan();
      s.evidence = makeEvidence();
      s.analysis = makeAnalysis();
      s.verification = makeVerification();
      for (const id of ['planner', 'research', 'analysis', 'verification'] as const) {
        s.agents[id].status = 'COMPLETED';
        s.agents[id].cycle = 1;
        s.agents[id].progress = 100;
      }
      s.agents.critic.status = 'RUNNING';
      s.agents.critic.cycle = 1;
      s.agents.critic.progress = 50;
    });
    await store1.close();

    // New server process initializes & recovers automatically via initializeAndRecover()
    const { agents, counts } = createTrackingMockAgents();
    const orch2 = createOrchestrator({ store: store2, agents });
    const recoveredList = await orch2.initializeAndRecover();

    assert.equal(recoveredList.length, 1);
    const finished = await waitForStatus(store2, session.id, ['COMPLETED']);
    assert.equal(finished.status, 'COMPLETED');
    assert.equal(counts.planner, 0);
    assert.equal(counts.research, 0);
    assert.equal(counts.analysis, 0);
    assert.equal(counts.verification, 0);
    assert.equal(counts.critic, 1);
    assert.equal(counts.report, 1);
  } finally {
    await store2.close();
    tmp.cleanup();
  }
});

test('Scenarios 8 & 10: Gemini/API retry handles HTTP 429 (with Retry-After) and network disconnect cleanly', async () => {
  assert.equal(parseRetryAfterMs('2', 10000), 2000);
  assert.equal(parseRetryAfterMs('45', 10000), 10000);

  let attempts = 0;
  const result = await withRetry(
    async () => {
      attempts += 1;
      if (attempts === 1) {
        const err = Object.assign(new Error('429 RESOURCE_EXHAUSTED'), { retryAfterMs: 10 });
        throw err;
      }
      if (attempts === 2) {
        throw new Error('fetch failed ECONNRESET');
      }
      return 'ok-after-recovery';
    },
    4,
    10
  );

  assert.equal(result, 'ok-after-recovery');
  assert.equal(attempts, 3);
});

test('Scenario 9: Tavily 429 with Retry-After and 500 upstream errors retry cleanly and respect caps', async () => {
  let calls = 0;
  const fakeFetch: typeof fetch = async () => {
    calls += 1;
    if (calls === 1) {
      return new Response('Rate limited', {
        status: 429,
        headers: { 'Retry-After': '0' },
      });
    }
    if (calls === 2) {
      return new Response('Server error', { status: 500 });
    }
    return new Response(
      JSON.stringify({
        answer: 'Recovered',
        results: [
          {
            title: 'Recovered Result',
            url: 'https://example.org/recovered',
            content: 'Recovered evidence snippet.',
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  const res = await searchWithTavily('test query', 2, 'tavily-key', 2000, fakeFetch, {
    maxAttempts: 3,
    retryBaseDelayMs: 10,
  });
  assert.equal(calls, 3);
  assert.equal(res.hits.length, 1);
});

test('Scenario 11: Invalid/unsafe URLs are blocked and unreachable URLs are recorded without crashing', async () => {
  assert.equal(isSafePublicHttpUrl('javascript:alert(1)'), false);
  assert.equal(isSafePublicHttpUrl('http://127.0.0.1:3000/api'), false);

  const fakeFetch: typeof fetch = async (url) => {
    if (String(url).includes('good')) {
      return new Response(null, { status: 200 });
    }
    return new Response(null, { status: 404 });
  };

  const checks = await checkSourceUrlsAccessibility(
    [
      {
        id: 'src-1',
        index: 1,
        title: 'Good',
        url: 'https://example.org/good',
        domain: 'example.org',
        publishedDate: null,
        snippet: 'ok',
        queryUsed: 'q',
        provider: 'tavily',
      },
      {
        id: 'src-2',
        index: 2,
        title: 'Broken',
        url: 'https://example.org/missing',
        domain: 'example.org',
        publishedDate: null,
        snippet: 'broken',
        queryUsed: 'q',
        provider: 'tavily',
      },
    ],
    1000,
    fakeFetch
  );

  assert.equal(checks[0].accessible, true);
  assert.equal(checks[0].httpStatus, 200);
  assert.equal(checks[1].accessible, false);
  assert.equal(checks[1].httpStatus, 404);
});

test('Scenarios 12 & 15: Verification contradictions and Needs Review produce COMPLETED_WITH_WARNINGS without halting Report', async () => {
  const tmp = makeTempDbPaths();
  const store = createSessionStore({ dbPath: tmp.dbPath });
  try {
    const { agents, counts } = createTrackingMockAgents({ verificationWarnings: true });
    const orch = createOrchestrator({ store, agents });
    const session = await store.createSession({
      question: 'Contradictory claim warning test',
      depth: 'quick',
      mode: 'balanced',
      maxCycles: 1,
    });

    await orch.startSession(session.id);
    const done = await store.getById(session.id);

    assert.equal(done?.status, 'COMPLETED_WITH_WARNINGS');
    assert.equal(done?.agents.verification.status, 'NEEDS_REVIEW');
    assert.equal(done?.agents.report.status, 'COMPLETED');
    assert.equal(counts.report, 1);
    assert.ok(done?.report);
  } finally {
    await store.close();
    tmp.cleanup();
  }
});

test('Scenario 13: Critic missing-evidence triggers bounded refinement cycle up to maxCycles', async () => {
  const tmp = makeTempDbPaths();
  const store = createSessionStore({ dbPath: tmp.dbPath });
  try {
    const { agents, counts } = createTrackingMockAgents({ criticNeedsMoreCycle1: true });
    const orch = createOrchestrator({ store, agents });
    const session = await store.createSession({
      question: 'Bounded critic refinement test',
      depth: 'standard',
      mode: 'balanced',
      maxCycles: 2,
    });

    await orch.startSession(session.id);
    const done = await store.getById(session.id);

    assert.equal(done?.currentCycle, 2);
    assert.equal(counts.planner, 1);
    assert.equal(counts.research, 2);
    assert.equal(counts.analysis, 2);
    assert.equal(counts.verification, 2);
    assert.equal(counts.critic, 2);
    assert.equal(counts.report, 1);
    assert.equal(done?.status, 'COMPLETED');
  } finally {
    await store.close();
    tmp.cleanup();
  }
});

test('Scenario 14: Concurrent double resume is idempotent and never duplicates agent execution', async () => {
  const tmp = makeTempDbPaths();
  const store = createSessionStore({ dbPath: tmp.dbPath });
  try {
    const { agents, counts } = createTrackingMockAgents({
      onBeforeAgent: async (id) => {
        if (id === 'research') {
          await new Promise((r) => setTimeout(r, 80));
        }
      },
    });
    const orch = createOrchestrator({ store, agents });
    const session = await store.createSession({
      question: 'Double resume idempotency test',
      depth: 'quick',
      mode: 'balanced',
      maxCycles: 1,
    });

    await store.updateSession(session.id, (s) => {
      s.status = 'PAUSED';
    });

    // Trigger two concurrent resume calls
    await Promise.all([orch.resumeSession(session.id), orch.resumeSession(session.id)]);
    const done = await waitForStatus(store, session.id, ['COMPLETED']);

    assert.equal(done.status, 'COMPLETED');
    for (const id of ORDERED_AGENT_IDS) {
      assert.equal(counts[id], 1, `Concurrent resume must run ${id} strictly once`);
    }
  } finally {
    await store.close();
    tmp.cleanup();
  }
});

test('State machine rejects invalid backward transitions from terminal COMPLETED state directly to FAILED', () => {
  assert.equal(canTransitionSession('COMPLETED', 'FAILED'), false);
  assert.equal(canTransitionSession('RUNNING', 'COMPLETED_WITH_WARNINGS'), true);
  assert.equal(canTransitionSession('PAUSED', 'RETRYING'), true);
});

test('Database health check passes on local store and selects postgres backend when DATABASE_URL is supplied', async () => {
  const tmp = makeTempDbPaths();
  const localStore = createSessionStore({ dbPath: tmp.dbPath });
  const pgStore = createSessionStore({
    databaseUrl: 'postgres://user:pass@ep-example-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require',
    databaseUrlUnpooled: 'postgres://user:pass@ep-example.us-east-2.aws.neon.tech/neondb?sslmode=require',
  });
  try {
    const health = await localStore.checkHealth();
    assert.equal(health.ok, true);
    assert.equal(health.backend, 'sqlite');
    assert.equal(typeof health.latencyMs, 'number');
    assert.equal(pgStore.backend, 'postgres');
  } finally {
    await localStore.close();
    await pgStore.close();
    tmp.cleanup();
  }
});

test('Environment validation rejects Neon URLs in NEXUS_DB_PATH and preserves default SQLite path', () => {
  const rejected = validateSqliteDbPath('postgresql://user:pass@ep-demo.neon.tech/neondb');
  assert.equal(rejected.path, '');
  assert.ok(rejected.warning);

  const empty = validateSqliteDbPath('');
  assert.equal(empty.path, '');
  assert.equal(empty.warning, undefined);

  assert.equal(
    getDefaultSqliteDbPath(),
    path.resolve(process.cwd(), 'data', 'nexusai.db')
  );

  assert.equal(
    validatePostgresUrl('postgres://user:pass@ep-demo.neon.tech/neondb').url,
    'postgres://user:pass@ep-demo.neon.tech/neondb'
  );
  assert.ok(validatePostgresUrl('/tmp/local.db').warning);
});
