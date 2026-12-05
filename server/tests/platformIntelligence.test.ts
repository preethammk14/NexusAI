import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getServerConfig } from '../config/env.ts';
import { generateStructuredJson } from '../services/geminiClient.ts';
import {
  auditCrossAgentConsistency,
  classifyResearchQuestion,
  deduplicateSearchQueries,
  evaluateSafeArithmeticExpression,
  extractQuestionDimensions,
  extractVerifiableCalculations,
} from '../orchestration/researchContext.ts';
import { runPlannerAgent } from '../agents/plannerAgent.ts';
import { runResearchAgent } from '../agents/researchAgent.ts';
import { runAnalysisAgent } from '../agents/analysisAgent.ts';
import { runVerificationAgent } from '../agents/verificationAgent.ts';
import { runCriticAgent } from '../agents/criticAgent.ts';
import { runReportAgent } from '../agents/reportAgent.ts';
import { createSessionStore } from '../services/sessionStore.ts';
import { createOrchestrator, type OrchestratorAgents } from '../orchestration/orchestrator.ts';
import type {
  AgentId,
  AnalysisOutput,
  CollectedEvidence,
  CriticOutput,
  ResearchPlan,
  ResearchReport,
  SourceDocument,
  UrlCheckResult,
} from '../../src/types/research.ts';

function makeTempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexusai-platform-intel-'));
  return {
    dbPath: path.join(dir, 'test.db'),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

test('Question classification, multi-part dimension extraction, deterministic arithmetic, and query deduplication work across domains', () => {
  const simpleProfile = classifyResearchQuestion(
    'What is the boiling point of ethanol?',
    'quick',
    'balanced'
  );
  assert.equal(simpleProfile.category, 'factual');
  assert.equal(simpleProfile.complexity, 'simple');
  assert.equal(simpleProfile.recommendedDepth, 'quick');

  const multiPartQuestion =
    '1. How do PostgreSQL B-tree vs GIN indexes impact write throughput?; 2. Compare TypeScript async iterator memory overhead against event emitters; 3. What are the cloud TCO margins across 10k req/s deployments?';
  const multiProfile = classifyResearchQuestion(multiPartQuestion, 'standard', 'balanced');
  assert.equal(multiProfile.complexity, 'multi_part');
  assert.equal(multiProfile.dimensions.length, 3);
  assert.equal(multiProfile.recommendedDepth, 'deep');

  const mathProfile = classifyResearchQuestion(
    'Calculate (125 * 4) + (60 / 3) and explain derivative convergence complexity.',
    'quick',
    'balanced'
  );
  assert.equal(mathProfile.category, 'mathematical');
  assert.equal(mathProfile.requiresFormalReasoning, true);

  assert.equal(evaluateSafeArithmeticExpression('(125 * 4) + (60 / 3)'), 520);
  assert.equal(evaluateSafeArithmeticExpression('2^10 - 24'), 1000);
  assert.equal(evaluateSafeArithmeticExpression('10 / 0'), null);
  assert.equal(evaluateSafeArithmeticExpression('process.exit(1)'), null);

  const calcs = extractVerifiableCalculations(
    'Calculate (125 * 4) + (60 / 3) vs 3 * 100 baseline.'
  );
  assert.ok(calcs.some((c) => c.result === 520));
  assert.ok(calcs.some((c) => c.result === 300));

  const deduped = deduplicateSearchQueries(
    [
      'solid state battery electrolyte yield 2026',
      'solid state battery electrolyte yield 2026', // exact duplicate
      'yield 2026 electrolyte battery solid state', // near-duplicate permutation
      'sulfide solid electrolyte manufacturing pilot cost', // distinct
    ],
    ['electrolyte solid state battery yield 2026 benchmark'] // high overlap with executed
  );
  assert.deepEqual(deduped, ['sulfide solid electrolyte manufacturing pilot cost']);

  const dims = extractQuestionDimensions(
    'How does RLHF differ from DPO? Why does DPO save GPU memory? Constraints: focus on 2025 papers.'
  );
  assert.equal(dims.length, 2);
});

test('Same-domain sources, Unverified normalization, and WAF 403 vs hard 404 distinction enforce strict verification without false warnings', async () => {
  const sources: SourceDocument[] = [
    {
      id: 'src-1',
      index: 1,
      title: 'Tech Blog Part 1',
      url: 'https://blog.example.com/post-1',
      domain: 'blog.example.com',
      publishedDate: '2026-01-10',
      snippet: 'Method A reduces latency by 25% in synthetic tests.',
      queryUsed: 'method A latency benchmark',
      retrievalStatus: 'retrieved',
      provider: 'tavily',
    },
    {
      id: 'src-2',
      index: 2,
      title: 'Tech Blog Part 2',
      url: 'https://blog.example.com/post-2',
      domain: 'blog.example.com', // same domain as #1!
      publishedDate: '2026-01-12',
      snippet: 'Method A throughput improved in internal follow-up test.',
      queryUsed: 'method A latency benchmark',
      retrievalStatus: 'retrieved',
      provider: 'tavily',
    },
    {
      id: 'src-3',
      index: 3,
      title: 'Independent Publisher Behind WAF',
      url: 'https://publisher.example.org/benchmark',
      domain: 'publisher.example.org',
      publishedDate: '2026-02-01',
      snippet: 'Independent lab confirmed Method A p99 latency drop across production nodes.',
      queryUsed: 'method A independent production latency',
      retrievalStatus: 'retrieved',
      provider: 'tavily',
    },
  ];

  const evidence: CollectedEvidence = {
    queriesExecuted: ['method A latency benchmark', 'method A independent production latency'],
    sources,
    extractedFacts: [
      {
        fact: 'Method A reduces latency by 25%.',
        category: 'statistic',
        sourceIndex: 1,
        sourceUrl: sources[0].url,
        sourceTitle: sources[0].title,
      },
    ],
    retrievalNotes: 'Retrieved 3 sources.',
    partialExtractionUsed: false,
  };

  const analysis: AnalysisOutput = {
    crossSourceComparisons: [],
    keyTrendsAndPatterns: ['Synthetic vs production latency alignment.'],
    importantInsights: ['Method A improves latency across synthetic and production workloads.'],
    technicalImplications: [],
    economicImplications: [],
    uncertainties: [],
    evidenceVsInterpretation: [],
  };

  // Source #3 is WAF-gated HTTP 403 on headless HEAD/Range probe, while Sources #1 & #2 share same domain
  const wafUrlChecks: UrlCheckResult[] = [
    {
      sourceIndex: 1,
      url: sources[0].url,
      validSyntax: true,
      accessible: true,
      httpStatus: 200,
      checkedAt: new Date().toISOString(),
      note: 'URL responded cleanly.',
    },
    {
      sourceIndex: 2,
      url: sources[1].url,
      validSyntax: true,
      accessible: true,
      httpStatus: 200,
      checkedAt: new Date().toISOString(),
      note: 'URL responded cleanly.',
    },
    {
      sourceIndex: 3,
      url: sources[2].url,
      validSyntax: true,
      accessible: false,
      httpStatus: 403, // WAF block on retrieved Tavily source
      checkedAt: new Date().toISOString(),
      note: 'HTTP 403 returned during check.',
    },
  ];

  const verification = await runVerificationAgent({
    question: 'Does Method A reduce tail latency?',
    evidence,
    analysis,
    urlCheckFn: async () => wafUrlChecks,
    generateJsonFn: (async () => ({
      claimChecks: [
        {
          claim: 'Same-domain claim falsely labeled Verified',
          verdict: 'Verified',
          rationale: 'Both #1 and #2 come from blog.example.com.',
          supportingSourceIndices: [1, 2],
          verificationProcess: 'Checked retrieved metadata',
        },
        {
          claim: 'Unverified alias normalization claim',
          verdict: 'Unverified',
          rationale: 'No source backs this statement.',
          supportingSourceIndices: [],
          verificationProcess: 'Checked retrieved metadata',
        },
        {
          claim: 'Claim backed by #1 and WAF-gated #3',
          verdict: 'Verified',
          rationale: 'Supported by #1 and #3.',
          supportingSourceIndices: [1, 3],
          verificationProcess: 'Checked retrieved metadata',
        },
      ],
      contradictoryFindings: [],
      flaggedUnreliableClaims: [],
      traceabilitySummary: 'Audited 3 claims.',
    })) as unknown as NonNullable<Parameters<typeof runVerificationAgent>[0]['generateJsonFn']>,
  });

  // Same-domain Sources #1 + #2 CANNOT yield "Verified" -> must downgrade to "Partially Verified"
  assert.equal(verification.claimChecks[0].verdict, 'Partially Verified');
  assert.match(verification.claimChecks[0].rationale, /independent retrieved source domains/i);

  // "Unverified" alias normalizes cleanly to "Unverifiable"
  assert.equal(verification.claimChecks[1].verdict, 'Unverifiable');

  // Healthy WAF-gated 403 on retrieved #3 does not trigger false broken-link warning, yet prevents blind "Verified" upgrade without >=2 live HTTP 200 independent domains
  assert.equal(verification.claimChecks[2].verdict, 'Partially Verified');
  assert.equal(
    verification.flaggedUnreliableClaims.some((msg) => msg.includes('Source #3')),
    false,
    'WAF 403 on already-retrieved Tavily source must not produce spurious broken-link warnings'
  );
});

test('Bounded controlled auto-retries default to 2 (opt-out with 0) and manual resume preserves upstream checkpoints', async () => {
  const prevAutoRetry = process.env.GEMINI_AUTO_RETRY_ATTEMPTS;
  delete process.env.GEMINI_AUTO_RETRY_ATTEMPTS;
  try {
    const defaultCfg = getServerConfig();
    assert.equal(defaultCfg.autoRetryAttempts, 2);

    process.env.GEMINI_AUTO_RETRY_ATTEMPTS = '0';
    const zeroRetryCfg = getServerConfig();
    assert.equal(zeroRetryCfg.autoRetryAttempts, 0);

    let modelCalls = 0;
    await assert.rejects(
      () =>
        generateStructuredJson({
          label: 'Analysis Agent',
          stage: 'analysis',
          timeoutMs: 45,
          systemInstruction: 'Return JSON',
          prompt: 'Analyze',
          responseSchema: { type: 'OBJECT', properties: { ok: { type: 'BOOLEAN' } } },
          generateContentFn: async () => {
            modelCalls += 1;
            await new Promise((resolve) => setTimeout(resolve, 140));
            return { text: '{"ok":true}' };
          },
        }),
      /timed out/i
    );
    assert.equal(modelCalls, 1, 'With autoRetryAttempts=0, timed out model calls must not automatically retry');
  } finally {
    if (prevAutoRetry === undefined) delete process.env.GEMINI_AUTO_RETRY_ATTEMPTS;
    else process.env.GEMINI_AUTO_RETRY_ATTEMPTS = prevAutoRetry;
  }

  // Orchestrator checkpoint recovery test: failure stops cleanly, manual retry resumes exact failed stage
  const tmp = makeTempDb();
  const store = createSessionStore({ dbPath: tmp.dbPath });
  const stageCalls: Record<AgentId, number> = {
    planner: 0,
    research: 0,
    analysis: 0,
    verification: 0,
    critic: 0,
    report: 0,
  };
  let failAnalysisOnce = true;

  const samplePlan: ResearchPlan = {
    objective: 'Measure ethanol boiling point.',
    scopeAndConstraints: 'Standard atmospheric pressure (1 atm).',
    subQuestions: ['What is ethanol boiling point at 1 atm?'],
    searchQueries: ['ethanol boiling point standard pressure'],
    targetSourceTypes: ['Chemistry handbooks'],
    subtasks: [{ id: 'st-1', title: 'Lookup constant', assignedAgent: 'Research Agent', rationale: 'Physical constant' }],
    questionProfile: classifyResearchQuestion('What is the boiling point of ethanol?', 'quick', 'balanced'),
  };

  const sampleEvidence: CollectedEvidence = {
    queriesExecuted: ['ethanol boiling point standard pressure'],
    sources: [
      {
        id: 'src-1',
        index: 1,
        title: 'NIST Chemistry WebBook: Ethanol',
        url: 'https://webbook.nist.gov/ethanol',
        domain: 'webbook.nist.gov',
        publishedDate: '2025-01-01',
        snippet: 'Normal boiling point of ethanol is 78.37 C (351.5 K).',
        queryUsed: 'ethanol boiling point standard pressure',
        retrievalStatus: 'retrieved',
        provider: 'tavily',
      },
      {
        id: 'src-2',
        index: 2,
        title: 'PubChem Ethanol Compound Summary',
        url: 'https://pubchem.ncbi.nlm.nih.gov/ethanol',
        domain: 'pubchem.ncbi.nlm.nih.gov',
        publishedDate: '2025-05-01',
        snippet: 'Boiling point: 78.24 to 78.37 deg C at 760 mmHg.',
        queryUsed: 'ethanol boiling point standard pressure',
        retrievalStatus: 'retrieved',
        provider: 'tavily',
      },
    ],
    extractedFacts: [
      {
        fact: 'Ethanol boils at 78.37 C (351.5 K) at 1 atm.',
        category: 'statistic',
        sourceIndex: 1,
        sourceUrl: 'https://webbook.nist.gov/ethanol',
        sourceTitle: 'NIST Chemistry WebBook: Ethanol',
        associatedSubQuestion: 'What is ethanol boiling point at 1 atm?',
      },
    ],
    retrievalNotes: 'Retrieved 2 independent authoritative sources.',
    partialExtractionUsed: false,
  };

  try {
    const agents: OrchestratorAgents = {
      runPlannerAgent: async () => {
        stageCalls.planner += 1;
        return samplePlan;
      },
      runResearchAgent: async () => {
        stageCalls.research += 1;
        return { evidence: sampleEvidence, providersUsed: new Set(['tavily']) };
      },
      runAnalysisAgent: async () => {
        stageCalls.analysis += 1;
        if (failAnalysisOnce) {
          failAnalysisOnce = false;
          throw new Error('Gemini model request timed out before returning a response.');
        }
        return {
          crossSourceComparisons: [
            {
              topic: 'Boiling point at 1 atm',
              consensus: '78.2-78.4 C across NIST and PubChem.',
              divergences: 'None.',
              sourceIndices: [1, 2],
            },
          ],
          keyTrendsAndPatterns: ['Consistent standard-pressure reference values.'],
          importantInsights: ['Ethanol boils at ~78.37 C at 1 atm across authoritative datasets.'],
          technicalImplications: [],
          economicImplications: [],
          uncertainties: [],
          evidenceVsInterpretation: [
            {
              claim: 'Ethanol boils at ~78.37 C at 1 atm',
              observedEvidence: 'Confirmed by NIST and PubChem.',
              analyticalInterpretation: 'Standard textbook reference.',
              sourceIndices: [1, 2],
            },
          ],
        };
      },
      runVerificationAgent: async () => {
        stageCalls.verification += 1;
        return {
          claimChecks: [
            {
              claim: 'Ethanol boils at ~78.37 C at 1 atm',
              verdict: 'Verified',
              rationale: 'Corroborated by NIST and PubChem across two accessible independent domains.',
              supportingSourceIndices: [1, 2],
              supportingSourceUrls: [sampleEvidence.sources[0].url, sampleEvidence.sources[1].url],
              verificationProcess: 'Checked against retrieved source evidence and HTTP reachability',
            },
          ],
          contradictoryFindings: [
            {
              topic: 'Rounding precision (78.24 vs 78.37 C)',
              positionA: 'PubChem lists 78.24 C lower bound.',
              positionB: 'NIST lists 78.37 C standard value.',
              sourceIndices: [1, 2],
              positionASourceIndices: [2],
              positionBSourceIndices: [1],
              resolutionStatus: 'scope_dependent',
              assessment: 'Resolved minor measurement precision band within standard uncertainty.',
            },
          ],
          flaggedUnreliableClaims: [],
          traceabilitySummary: 'Audited 1 verified claim; 0 unresolved issues.',
        };
      },
      runCriticAgent: async () => {
        stageCalls.critic += 1;
        return {
          completenessAssessment: 'Sufficient',
          evidenceQualitySummary: 'Directly answered with 2 authoritative independent datasets.',
          sourceDiversityAssessment: '2 independent authoritative domains.',
          unansweredSubQuestions: [],
          criticalInconsistencies: [],
          reasoningGaps: [],
          missingInformation: [],
          needsAdditionalResearch: false,
          followUpQueries: [],
          improvementSuggestions: ['Preserve 1 atm standard pressure condition when citing boiling point.'],
          finalQualityAssessment: 'Sufficient: verified and complete.',
        };
      },
      runReportAgent: async (p) => {
        stageCalls.report += 1;
        return {
          title: 'Ethanol Boiling Point Reference',
          executiveSummary: 'Ethanol boils at approximately 78.37 C at 1 atm.',
          methodology: 'Verified two independent chemical databases.',
          keyFindings: [
            {
              heading: 'Standard Boiling Point',
              summary: '78.37 C at 1 atm.',
              supportingEvidence: 'NIST and PubChem agree within 0.13 C.',
              citationIndices: [1, 2],
            },
          ],
          technicalAnalysis: 'Measured at standard atmospheric pressure (760 mmHg).',
          comparativeAnalysis: 'NIST and PubChem match closely.',
          supportingEvidenceOverview: '2 independent retrieved references.',
          contradictoryFindings: [],
          uncertainties: [],
          analysisAndInsights: p.analysis.importantInsights,
          verificationResultsSummary: p.verification.traceabilitySummary,
          limitations: [],
          researchGaps: [],
          criticalAssessment: p.critic.finalQualityAssessment || '',
          conclusion: 'Standard ethanol boiling point is 78.37 C at 1 atm.',
          recommendations: [],
          references: p.evidence.sources.map((s) => ({
            index: s.index,
            title: s.title,
            url: s.url,
            domain: s.domain,
            publishedDate: s.publishedDate,
          })),
          markdownReport: '# Ethanol Boiling Point Reference',
          generatedAt: new Date().toISOString(),
        } satisfies ResearchReport;
      },
    };

    const orch = createOrchestrator({ store, agents });
    const session = await store.createSession({
      question: 'What is the boiling point of ethanol?',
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
    assert.equal(failed?.agents.analysis.retryCount, 0);

    // Manual resume recovers cleanly from Analysis and finishes with COMPLETED (zero spurious warnings!)
    await orch.retrySession(session.id, { restartFromScratch: false });
    const deadline = Date.now() + 3000;
    let recovered = await store.getById(session.id);
    while (
      Date.now() < deadline &&
      recovered &&
      recovered.status !== 'COMPLETED' &&
      recovered.status !== 'COMPLETED_WITH_WARNINGS' &&
      recovered.status !== 'FAILED'
    ) {
      await new Promise((r) => setTimeout(r, 20));
      recovered = await store.getById(session.id);
    }

    assert.equal(recovered?.status, 'COMPLETED', 'Clean session with resolved scope_dependent note and verified claims must finish without warnings');
    assert.equal(recovered?.agents.verification.status, 'COMPLETED');
    assert.equal(recovered?.agents.critic.status, 'COMPLETED');
    assert.equal(recovered?.agents.report.status, 'COMPLETED');
    assert.equal(stageCalls.planner, 1);
    assert.equal(stageCalls.research, 1);
    assert.equal(stageCalls.analysis, 2);
    assert.equal(stageCalls.verification, 1);
    assert.equal(stageCalls.critic, 1);
    assert.equal(stageCalls.report, 1);
  } finally {
    await store.close();
    tmp.cleanup();
  }
});

test('Full 6-agent pipeline coordinates shared context for multi-part question and Critic synthesizes non-duplicate follow-ups for Partially Verified gaps', async () => {
  const multiQuestion =
    '1. How do PostgreSQL B-tree indexes affect write throughput?; 2. What is the Big-O lookup complexity difference vs hash indexes?';

  const plan = await runPlannerAgent({
    question: multiQuestion,
    depth: 'deep',
    mode: 'balanced',
    generateJsonFn: (async () => ({
      objective: 'Compare PostgreSQL B-tree vs hash index write overhead and lookup complexity.',
      scopeAndConstraints: 'PostgreSQL 16-17 official architecture and academic analysis.',
      subQuestions: ['How do PostgreSQL B-tree indexes affect write throughput?'], // intentionally omits 2nd dimension so Planner must restore it!
      searchQueries: [
        'PostgreSQL B-tree index write amplification benchmark',
        'PostgreSQL B-tree index write amplification benchmark', // duplicate -> must be removed
        'PostgreSQL hash index O(1) vs B-tree O(log n) lookup complexity',
      ],
      targetSourceTypes: ['Official PostgreSQL docs', 'Systems engineering papers'],
      subtasks: [
        {
          id: 'st-1',
          title: 'Retrieve index internals',
          assignedAgent: 'Research Agent',
          rationale: 'Establish write overhead and complexity',
        },
      ],
    })) as unknown as NonNullable<Parameters<typeof runPlannerAgent>[0]['generateJsonFn']>,
  });

  // Planner preserved the 2nd dimension and deduplicated searchQueries!
  assert.ok(plan.questionProfile);
  assert.equal(plan.subQuestions.length, 2);
  assert.equal(plan.searchQueries.length, 2);

  const researchOut = await runResearchAgent({
    question: multiQuestion,
    queries: [...plan.searchQueries, plan.searchQueries[0]], // duplicate incoming query must be deduplicated
    subQuestions: plan.subQuestions,
    depth: 'deep',
    questionProfile: plan.questionProfile,
    searchBatchFn: async (qs) => {
      assert.equal(qs.length, 2, 'Duplicate incoming search query must be filtered before fetching');
      return {
        hits: [
          {
            title: 'PostgreSQL 17 Documentation: Index Types',
            url: 'https://www.postgresql.org/docs/current/indexes-types.html',
            domain: 'postgresql.org',
            publishedDate: '2025-11-01',
            snippet: 'B-tree supports balanced O(log N) search while hash indexes support equality lookups.',
            queryUsed: qs[0],
            provider: 'tavily',
          },
          {
            title: 'Cybertec Benchmark on B-tree Write Overhead',
            url: 'https://www.cybertec-postgresql.com/en/btree-write-overhead/',
            domain: 'cybertec-postgresql.com',
            publishedDate: '2026-01-15',
            snippet: 'Additional B-tree indexes increase WAL generation and page splits under heavy inserts.',
            queryUsed: qs[1],
            provider: 'tavily',
          },
        ],
        groundedSummaries: [],
        providersUsed: new Set(['tavily']),
        requestMetrics: [],
      };
    },
    generateJsonFn: (async () => ({
      extractedFacts: [
        {
          fact: 'Multiple B-tree indexes increase WAL volume and insert overhead.',
          category: 'finding',
          sourceIndex: 2,
          associatedSubQuestion: plan.subQuestions[0],
        },
        {
          fact: 'B-tree search is O(log N) while hash indexes perform constant-time bucket lookup.',
          category: 'technical',
          sourceIndex: 1,
          associatedSubQuestion: plan.subQuestions[1],
        },
      ],
      retrievalNotes: 'Retrieved official PostgreSQL docs and Cybertec benchmark.',
    })) as unknown as NonNullable<Parameters<typeof runResearchAgent>[0]['generateJsonFn']>,
  });

  assert.equal(researchOut.evidence.queriesExecuted.length, 2);
  assert.equal(researchOut.evidence.sources.length, 2);

  const analysis = await runAnalysisAgent({
    question: multiQuestion,
    mode: 'balanced',
    plan,
    evidence: researchOut.evidence,
    generateJsonFn: (async () => ({
      crossSourceComparisons: [
        {
          topic: 'Write overhead vs lookup speed',
          consensus: 'B-tree maintains sorted order at insert cost; hash optimizes equality.',
          divergences: 'WAL amplification varies strongly with key randomness.',
          sourceIndices: [1, 2],
        },
      ],
      keyTrendsAndPatterns: ['Random UUID keys increase B-tree page splits (#2).'],
      importantInsights: ['Index write cost trades directly against O(log N) range query versatility.'],
      technicalImplications: ['Minimize unused secondary B-tree indexes on insert-heavy tables.'],
      economicImplications: ['Lower IOPS consumption reduces storage spend.'],
      uncertainties: ['Exact WAL byte multiplier depends on fillfactor.'],
      evidenceVsInterpretation: [
        {
          claim: 'Hash indexes always outperform B-tree by 50% on writes',
          observedEvidence: 'No quantitative 50% write benchmark appears in retrieved sources.',
          analyticalInterpretation: 'Unsupported quantitative claim.',
          sourceIndices: [],
        },
      ],
    })) as unknown as NonNullable<Parameters<typeof runAnalysisAgent>[0]['generateJsonFn']>,
  });

  const verification = await runVerificationAgent({
    question: multiQuestion,
    evidence: researchOut.evidence,
    analysis,
    skipLiveUrlChecks: true,
    generateJsonFn: (async () => ({
      claimChecks: [
        {
          claim: 'B-tree write overhead grows with index count due to WAL generation',
          verdict: 'Verified', // Single source #2 -> MUST downgrade to Partially Verified!
          rationale: 'Supported by Cybertec systems benchmark.',
          supportingSourceIndices: [2],
          verificationProcess: 'Checked retrieved evidence',
        },
        {
          claim: 'Hash indexes always outperform B-tree by 50% on writes',
          verdict: 'Unverified',
          rationale: 'No source provides this 50% write speedup figure.',
          supportingSourceIndices: [],
          verificationProcess: 'Checked retrieved evidence',
        },
      ],
      contradictoryFindings: [],
      flaggedUnreliableClaims: [],
      traceabilitySummary: 'Audited 2 claims.',
    })) as unknown as NonNullable<Parameters<typeof runVerificationAgent>[0]['generateJsonFn']>,
  });

  assert.equal(verification.claimChecks[0].verdict, 'Partially Verified');
  assert.equal(verification.claimChecks[1].verdict, 'Unverifiable');

  const consistency = auditCrossAgentConsistency({
    question: multiQuestion,
    plan,
    evidence: researchOut.evidence,
    analysis,
    verification,
  });
  assert.equal(consistency.coveredSubQuestions.length, 2);
  assert.equal(consistency.partiallyVerifiedClaimCount, 1);

  const critic = await runCriticAgent({
    question: multiQuestion,
    depth: 'deep',
    currentCycle: 1,
    maxCycles: 2,
    plan,
    evidence: researchOut.evidence,
    analysis,
    verification,
    generateJsonFn: (async () => ({
      completenessAssessment: 'Sufficient', // Must override to Needs Refinement due to Unverifiable claim!
      evidenceQualitySummary: 'Covers core tradeoffs but lacks quantitative write benchmark.',
      sourceDiversityAssessment: '2 independent domains.',
      unansweredSubQuestions: [],
      criticalInconsistencies: [],
      reasoningGaps: ['Quantitative 50% hash write claim has no source backing.'],
      missingInformation: [],
      needsAdditionalResearch: false,
      followUpQueries: [], // Empty from LLM -> Critic must synthesize non-duplicate targeted query for missing evidence!
      improvementSuggestions: [],
      finalQualityAssessment: 'Needs quantitative benchmark.',
    })) as unknown as NonNullable<Parameters<typeof runCriticAgent>[0]['generateJsonFn']>,
  });

  assert.equal(critic.completenessAssessment, 'Needs Refinement');
  assert.ok(
    critic.missingInformation.some((m) => /partially verified/i.test(m)),
    'Critic must explicitly evaluate Partially Verified claims'
  );
  assert.ok(critic.followUpQueries.length > 0, 'Critic must generate follow-up query for missing evidence');
  assert.equal(critic.needsAdditionalResearch, true);

  const report = await runReportAgent({
    question: multiQuestion,
    depth: 'deep',
    mode: 'balanced',
    cyclesExecuted: 1,
    plan,
    evidence: researchOut.evidence,
    analysis,
    verification,
    critic,
    generateJsonFn: (async () => ({
      title: 'PostgreSQL B-tree vs Hash Index Trade-Offs',
      executiveSummary: 'B-tree supports range scans with WAL insert cost while quantitative write ratios remain unverified.',
      methodology: 'Six-agent verification flow.',
      keyFindings: [
        {
          heading: 'WAL Write Overhead',
          summary: 'Secondary B-tree indexes add WAL writes per insert (Partially Verified).',
          supportingEvidence: 'Reported by Cybertec benchmark [#2].',
          citationIndices: [1, 2],
        },
      ],
      technicalAnalysis: 'O(log N) vs constant-time hash bucket lookup.',
      comparativeAnalysis: 'Trade-offs between range scans and equality lookups.',
      supportingEvidenceOverview: '2 independent retrieved sources.',
      contradictoryFindings: [],
      uncertainties: [],
      analysisAndInsights: analysis.importantInsights,
      verificationResultsSummary: verification.traceabilitySummary,
      limitations: [],
      researchGaps: [],
      criticalAssessment: '',
      conclusion: 'Minimize unused B-tree indexes; quantitative 50% claim remains unverified.',
      recommendations: [],
    })) as unknown as NonNullable<Parameters<typeof runReportAgent>[0]['generateJsonFn']>,
  });

  assert.ok(report.uncertainties?.some((u) => u.includes('[Partially Verified]')));
  assert.ok(report.uncertainties?.some((u) => u.includes('[Unverifiable]')));
  assert.equal(report.references.length, 2);
});

test('Gemini error classification, secret redaction, HTTP 504 DEADLINE_EXCEEDED, and X-Server-Timeout headroom work reliably', async () => {
  const {
    classifyErrorCategory,
    formatGeminiError,
    redactSensitiveText,
  } = await import('../services/geminiClient.ts');

  // Timeout / 504 DEADLINE_EXCEEDED classification
  const err504 = new Error(
    'ApiError: {"error":{"code":504,"message":"Deadline expired before operation could complete.","status":"DEADLINE_EXCEEDED"}}'
  );
  assert.equal(classifyErrorCategory(err504), 'timeout');
  const formatted504 = formatGeminiError(err504);
  assert.match(formatted504.message, /timed out before returning a response/i);
  assert.match(formatted504.message, /504 DEADLINE_EXCEEDED/i);

  // Separate classification & formatting for 429, 500, 502, 503, network, empty, malformed JSON
  const err429 = new Error('429 RESOURCE_EXHAUSTED Quota limit hit');
  assert.equal(classifyErrorCategory(err429), 'rate_limit');
  assert.match(formatGeminiError(err429).message, /rate limit or quota exceeded \(HTTP 429\)/i);

  const err503 = new Error('503 UNAVAILABLE Model overloaded');
  assert.equal(classifyErrorCategory(err503), 'upstream');
  assert.match(formatGeminiError(err503).message, /temporarily overloaded \(HTTP 503\)/i);

  const err502 = new Error('502 Bad Gateway from proxy');
  assert.equal(classifyErrorCategory(err502), 'upstream');
  assert.match(formatGeminiError(err502).message, /gateway error \(HTTP 502\)/i);

  const err500 = new Error('500 INTERNAL server error');
  assert.equal(classifyErrorCategory(err500), 'upstream');
  assert.match(formatGeminiError(err500).message, /internal server error \(HTTP 500\)/i);

  const errNet = new Error('TypeError: fetch failed ECONNRESET');
  assert.equal(classifyErrorCategory(errNet), 'network');
  assert.match(formatGeminiError(errNet).message, /network error communicating with gemini api/i);

  // Secret redaction removes Google & Tavily keys and Bearer tokens cleanly
  const leaked = 'Request failed with AIzaSyDemoFakeKey1234567890abcd and tvly-dev-secret999 and Bearer tok_abc_123';
  const scrubbed = redactSensitiveText(leaked);
  assert.equal(scrubbed.includes('AIzaSyDemoFakeKey'), false);
  assert.equal(scrubbed.includes('tvly-dev-secret999'), false);
  assert.equal(scrubbed.includes('tok_abc_123'), false);
  assert.equal(formatGeminiError(new Error(`403 API_KEY_INVALID for AIzaSySecretKey1234567890`)).message.includes('AIzaSySecretKey'), false);

  // Empty & malformed JSON rejection inside generateStructuredJson
  await assert.rejects(
    () =>
      generateStructuredJson({
        label: 'Planner Agent',
        stage: 'planner',
        maxAttempts: 1,
        systemInstruction: 'Return JSON',
        prompt: 'Plan',
        responseSchema: { type: 'OBJECT', properties: { ok: { type: 'BOOLEAN' } } },
        generateContentFn: async () => ({ text: '   ' }),
      }),
    /empty response/i
  );

  await assert.rejects(
    () =>
      generateStructuredJson({
        label: 'Planner Agent',
        stage: 'planner',
        maxAttempts: 1,
        systemInstruction: 'Return JSON',
        prompt: 'Plan',
        responseSchema: { type: 'OBJECT', properties: { ok: { type: 'BOOLEAN' } } },
        generateContentFn: async () => ({ text: '{"objective": "broken' }),
      }),
    /malformed structured json/i
  );

  await assert.rejects(
    () =>
      generateStructuredJson({
        label: 'Planner Agent',
        stage: 'planner',
        maxAttempts: 1,
        systemInstruction: 'Return JSON',
        prompt: 'Plan',
        responseSchema: { type: 'OBJECT', properties: { ok: { type: 'BOOLEAN' } } },
        generateContentFn: async () => ({ text: '"just-a-string"' }),
      }),
    /malformed structured json payload/i
  );

  // Verify X-Server-Timeout buffer (> client timeoutMs) and stageTimeouts.planner >= 60000ms
  let capturedHttpTimeout = 0;
  let capturedAttempts = 0;
  await generateStructuredJson({
    label: 'Planner Agent',
    stage: 'planner',
    timeoutMs: 25000,
    maxAttempts: 1,
    systemInstruction: 'Return JSON',
    prompt: 'Plan',
    responseSchema: { type: 'OBJECT', properties: { ok: { type: 'BOOLEAN' } } },
    generateContentFn: async (req) => {
      capturedHttpTimeout = req.config?.httpOptions?.timeout ?? 0;
      capturedAttempts = req.config?.httpOptions?.retryOptions?.attempts ?? 0;
      return { text: '{"ok":true}' };
    },
  });
  assert.equal(capturedAttempts, 1);
  assert.ok(capturedHttpTimeout >= 75000, 'httpOptions.timeout should give X-Server-Timeout ample headroom beyond local abort timeout');

  const cfg = getServerConfig();
  assert.ok(cfg.stageTimeouts.planner >= 60000, 'Default Planner timeout should be >= 60000ms to prevent 504 DEADLINE_EXCEEDED');
});

test('Planner adapts between lean simple queries and complex multi-part queries, and Research fails cleanly when all providers fail', async () => {
  let simpleSchemaRequiredCount = 0;
  const simplePlan = await runPlannerAgent({
    question: 'What is the speed of light in vacuum?',
    depth: 'quick',
    mode: 'balanced',
    generateJsonFn: (async (params: Parameters<typeof generateStructuredJson>[0]) => {
      const reqFields = (params.responseSchema as { required?: string[] }).required || [];
      simpleSchemaRequiredCount = reqFields.length;
      return {
        objective: 'State the exact physical constant for the speed of light in vacuum.',
        scopeAndConstraints: 'SI definition (exact).',
        subQuestions: ['What is the exact speed of light in m/s?'],
        searchQueries: ['speed of light in vacuum SI exact m/s NIST'],
        subtasks: [
          {
            id: 'st-1',
            title: 'Retrieve CODATA/NIST speed of light constant',
            assignedAgent: 'Research Agent',
            rationale: 'Verify exact SI value.',
          },
        ],
      };
    }) as unknown as NonNullable<Parameters<typeof runPlannerAgent>[0]['generateJsonFn']>,
  });

  // Simple quick query uses compact 5-field schema and deterministically fills missing ResearchPlan arrays
  assert.equal(simpleSchemaRequiredCount, 5);
  assert.ok(simplePlan.requiredEvidence && simplePlan.requiredEvidence.length > 0);
  assert.ok(simplePlan.completionCriteria && simplePlan.completionCriteria.length > 0);

  // Research Agent must propagate provider exhaustion error instead of masking with fake data
  await assert.rejects(
    () =>
      runResearchAgent({
        question: 'Speed of light',
        queries: ['speed of light'],
        subQuestions: ['What is c?'],
        depth: 'quick',
        searchBatchFn: async () => {
          throw new Error('All configured web search providers failed to retrieve public sources.');
        },
      }),
    /failed to retrieve public sources/i
  );
});

test('Concurrent startSession/resumeSession calls and Planner 504 failure prevent duplicate work and fabricated plans', async () => {
  const tmp = makeTempDb();
  const store = createSessionStore({ dbPath: tmp.dbPath });
  const stageCalls: Record<AgentId, number> = {
    planner: 0,
    research: 0,
    analysis: 0,
    verification: 0,
    critic: 0,
    report: 0,
  };

  try {
    // 1) Planner HTTP 504 failure halts pipeline cleanly without running Research..Report
    const failingAgents: OrchestratorAgents = {
      runPlannerAgent: async () => {
        stageCalls.planner += 1;
        throw new Error(
          'Gemini model request timed out before returning a response (HTTP 504 DEADLINE_EXCEEDED: Deadline expired before operation could complete).'
        );
      },
      runResearchAgent: async () => {
        stageCalls.research += 1;
        throw new Error('Should not execute after Planner failure');
      },
      runAnalysisAgent: async () => {
        stageCalls.analysis += 1;
        throw new Error('Should not execute');
      },
      runVerificationAgent: async () => {
        stageCalls.verification += 1;
        throw new Error('Should not execute');
      },
      runCriticAgent: async () => {
        stageCalls.critic += 1;
        throw new Error('Should not execute');
      },
      runReportAgent: async () => {
        stageCalls.report += 1;
        throw new Error('Should not execute');
      },
    };

    const failOrch = createOrchestrator({ store, agents: failingAgents });
    const failedTarget = await store.createSession({
      question: 'Trigger planner 504 cleanly',
      depth: 'quick',
      mode: 'balanced',
      maxCycles: 1,
    });
    await failOrch.startSession(failedTarget.id);

    const failedSnap = await store.getById(failedTarget.id);
    assert.equal(failedSnap?.status, 'FAILED');
    assert.equal(failedSnap?.errorCategory, 'timeout');
    assert.equal(failedSnap?.plan, null);
    assert.equal(stageCalls.planner, 1);
    assert.equal(stageCalls.research, 0);
    assert.equal(stageCalls.report, 0);

    // 2) Concurrent startSession calls on same session execute Planner only once
    let concurrentPlannerCount = 0;
    const lockOrch = createOrchestrator({
      store,
      agents: {
        runPlannerAgent: async () => {
          concurrentPlannerCount += 1;
          await new Promise((r) => setTimeout(r, 80));
          throw new Error('Intentional stop after Planner concurrency check');
        },
      },
    });
    const concurrentSession = await store.createSession({
      question: 'Concurrent launch lock test',
      depth: 'quick',
      mode: 'balanced',
      maxCycles: 1,
    });
    await Promise.all([
      lockOrch.startSession(concurrentSession.id),
      lockOrch.startSession(concurrentSession.id),
    ]);
    assert.equal(concurrentPlannerCount, 1, 'Duplicate concurrent executions on the same session must be coalesced');
  } finally {
    await store.close();
    tmp.cleanup();
  }
});

test('High-impact domains, Analysis-vs-Verification disagreements, AbortSignal cancellation, and adaptive Report caveats work reliably', async () => {
  // 1) Standard-depth simple factual & high-impact domain classification
  const stdSimple = classifyResearchQuestion(
    'What is the melting point of gold?',
    'standard',
    'balanced'
  );
  assert.equal(stdSimple.category, 'factual');
  assert.equal(stdSimple.complexity, 'simple');
  assert.equal(stdSimple.highImpactDomain, null);

  const medicalProfile = classifyResearchQuestion(
    'What is the recommended dosage and side effects for metformin treatment?',
    'standard',
    'academic'
  );
  assert.equal(medicalProfile.highImpactDomain, 'medical');
  assert.notEqual(medicalProfile.complexity, 'simple');

  const legalProfile = classifyResearchQuestion(
    'What are GDPR compliance obligations for EU user telemetry?',
    'quick',
    'balanced'
  );
  assert.equal(legalProfile.highImpactDomain, 'legal');

  // 2) Cross-agent Analysis vs Verification disagreement & out-of-range citation detection
  const sampleSources: SourceDocument[] = [
    {
      id: 'src-1',
      index: 1,
      title: 'Official Grid Report',
      url: 'https://example.org/grid-report',
      domain: 'example.org',
      publishedDate: '2026-01-10',
      snippet: 'Grid battery cost dropped 15% year over year.',
      queryUsed: 'grid battery cost 2026',
      retrievalStatus: 'retrieved',
      provider: 'tavily',
    },
    {
      id: 'src-2',
      index: 2,
      title: 'Independent Utility Audit',
      url: 'https://utility.example.net/audit',
      domain: 'utility.example.net',
      publishedDate: '2026-02-05',
      snippet: 'Interconnection queue delays averaged 48 months.',
      queryUsed: 'interconnection queue delays',
      retrievalStatus: 'retrieved',
      provider: 'tavily',
    },
  ];
  const sampleEvidence: CollectedEvidence = {
    queriesExecuted: ['grid battery cost 2026', 'interconnection queue delays'],
    sources: sampleSources,
    extractedFacts: [
      {
        fact: 'Grid battery cost dropped 15% YoY.',
        category: 'statistic',
        sourceIndex: 1,
        sourceUrl: sampleSources[0].url,
        sourceTitle: sampleSources[0].title,
      },
    ],
    retrievalNotes: '2 sources.',
    partialExtractionUsed: false,
  };
  const disagreeingAnalysis: AnalysisOutput = {
    crossSourceComparisons: [
      {
        topic: 'Interconnection speed',
        consensus: 'Queues cleared in 6 months.',
        divergences: 'None.',
        sourceIndices: [1, 99], // out-of-range index #99!
      },
    ],
    keyTrendsAndPatterns: ['Faster interconnections worldwide'],
    importantInsights: ['Grid interconnection queues cleared in 6 months across all utilities.'],
    technicalImplications: [],
    economicImplications: [],
    uncertainties: [],
    evidenceVsInterpretation: [],
  };
  const samplePlan: ResearchPlan = {
    objective: 'Evaluate battery storage medical/safety deployment.',
    scopeAndConstraints: '2026 data.',
    searchStrategy: 'Multi-domain retrieval.',
    requiredEvidence: ['Cost metrics'],
    completionCriteria: ['All sub-questions verified.'],
    subQuestions: ['How long are utility interconnection queues?'],
    searchQueries: ['interconnection queue delays'],
    targetSourceTypes: ['Audit reports'],
    subtasks: [
      { id: 't1', title: 'Audit grid delays', assignedAgent: 'Research Agent', rationale: 'Check delays' },
    ],
    questionProfile: medicalProfile,
  };
  const verificationWithConflict = {
    claimChecks: [
      {
        claim: 'Grid interconnection queues cleared in 6 months across all utilities',
        verdict: 'Contradicted' as const,
        rationale: 'Source #2 shows 48-month delays.',
        supportingSourceIndices: [2],
        supportingSourceUrls: [sampleSources[1].url],
        conflictingSourceIndices: [1],
        verificationProcess: 'Checked against retrieved sources.',
      },
    ],
    contradictoryFindings: [],
    flaggedUnreliableClaims: ['6-month queue claim contradicted by Source #2.'],
    traceabilitySummary: '1 claim contradicted.',
  };

  const crossAudit = auditCrossAgentConsistency({
    question: samplePlan.objective,
    plan: samplePlan,
    evidence: sampleEvidence,
    analysis: disagreeingAnalysis,
    verification: verificationWithConflict,
  });
  assert.ok(
    crossAudit.consistencyIssues.some((i) => /out-of-range/i.test(i)),
    'Must flag out-of-range citation indices in Analysis'
  );
  assert.ok(
    crossAudit.consistencyIssues.some((i) => /Analysis\/Verification disagreement/i.test(i)),
    'Must flag Analysis vs Verification disagreement'
  );

  // Critic Agent must surface those cross-agent disagreements & high-impact domain caveats
  const criticResult = await runCriticAgent({
    question: 'What is the recommended dosage and side effects for metformin treatment?',
    depth: 'standard',
    currentCycle: 1,
    maxCycles: 2,
    plan: samplePlan,
    evidence: sampleEvidence,
    analysis: disagreeingAnalysis,
    verification: verificationWithConflict,
    questionProfile: medicalProfile,
    generateJsonFn: (async () => ({
      completenessAssessment: 'Needs Refinement',
      evidenceQualitySummary: 'Contradicted interconnection queue claim requires resolution.',
      unansweredSubQuestions: [],
      criticalInconsistencies: [],
      reasoningGaps: [],
      missingInformation: [],
      needsAdditionalResearch: false,
      followUpQueries: [],
      improvementSuggestions: ['Reconcile utility queue duration figures.'],
    })) as unknown as NonNullable<Parameters<typeof runCriticAgent>[0]['generateJsonFn']>,
  });
  assert.ok(
    (criticResult.criticalInconsistencies || []).some((c) => /disagreement|out-of-range/i.test(c))
  );
  assert.ok(
    criticResult.improvementSuggestions.some((s) => /medical disclaimer/i.test(s))
  );

  // 3) Adaptive lean report generation + deterministic medical disclaimer injection
  let capturedReportSchemaFields = 0;
  const leanReport = await runReportAgent({
    question: 'What is the melting point of gold?',
    depth: 'standard',
    mode: 'balanced',
    cyclesExecuted: 1,
    plan: {
      ...samplePlan,
      questionProfile: stdSimple,
    },
    evidence: sampleEvidence,
    analysis: disagreeingAnalysis,
    verification: verificationWithConflict,
    critic: criticResult,
    generateJsonFn: (async (req: Parameters<typeof generateStructuredJson>[0]) => {
      capturedReportSchemaFields = ((req.responseSchema as { required?: string[] }).required || []).length;
      return {
        title: 'Melting Point of Gold',
        executiveSummary: 'Gold melts at 1,064.18 °C (1,337.33 K) under standard atmospheric pressure.',
        methodology: 'Checked reference constants.',
        keyFindings: [
          {
            heading: 'Standard Melting Point',
            summary: '1,064.18 °C at 1 atm.',
            supportingEvidence: 'NIST/IUPAC reference data [#1].',
            citationIndices: [1, 999], // #999 invalid index stripped safely!
          },
        ],
        supportingEvidenceOverview: 'Grounded in retrieved reference data.',
        analysisAndInsights: ['Single well-established physical constant.'],
        verificationResultsSummary: 'Audited against retrieved sources.',
        limitations: [],
        conclusion: 'The melting point of pure gold is 1,064.18 °C.',
        recommendations: ['Cite standard atmospheric pressure when quoting melting points.'],
      };
    }) as unknown as NonNullable<Parameters<typeof runReportAgent>[0]['generateJsonFn']>,
  });
  assert.equal(capturedReportSchemaFields, 10, 'Simple factual query on standard depth should use compact 10-field report schema');
  assert.deepEqual(leanReport.keyFindings[0].citationIndices, [1], 'Invalid citation indices must be stripped');
  assert.ok(leanReport.technicalAnalysis && leanReport.technicalAnalysis.length > 0);

  // High-impact domain injects responsible medical disclaimer into limitations even if LLM omitted it
  const medicalReport = await runReportAgent({
    question: 'What is the recommended dosage and side effects for metformin treatment?',
    depth: 'standard',
    mode: 'academic',
    cyclesExecuted: 1,
    plan: samplePlan,
    evidence: sampleEvidence,
    analysis: disagreeingAnalysis,
    verification: verificationWithConflict,
    critic: criticResult,
    generateJsonFn: (async () => ({
      title: 'Metformin Treatment Overview',
      executiveSummary: 'Evidence review of clinical literature.',
      methodology: 'Multi-agent verification.',
      keyFindings: [
        {
          heading: 'Clinical Overview',
          summary: 'Summarizes retrieved references.',
          supportingEvidence: 'See [#1].',
          citationIndices: [1],
        },
      ],
      technicalAnalysis: 'Pharmacokinetic notes.',
      comparativeAnalysis: 'Cross-source review.',
      supportingEvidenceOverview: 'Grounded in retrieved citations.',
      contradictoryFindings: [],
      uncertainties: [],
      analysisAndInsights: ['Dosage varies by clinical indication.'],
      verificationResultsSummary: 'Reviewed.',
      limitations: [],
      researchGaps: [],
      criticalAssessment: 'Requires clinician review.',
      conclusion: 'Consult a clinician.',
      recommendations: [],
    })) as unknown as NonNullable<Parameters<typeof runReportAgent>[0]['generateJsonFn']>,
  });
  assert.ok(
    medicalReport.limitations.some((l) => /not medical advice/i.test(l)),
    'High-impact medical reports must enforce non-medical-advice disclaimer'
  );

  // 4) AbortSignal cancellation propagation across Research Web Search & URL Probes
  const { executeWebSearchBatch, checkSourceUrlsAccessibility } = await import('../research/webSearch.ts');
  const abortedController = new AbortController();
  abortedController.abort();

  await assert.rejects(
    () =>
      runResearchAgent({
        question: 'Test immediate cancel',
        queries: ['test query cancellation'],
        subQuestions: ['Test cancel?'],
        depth: 'quick',
        signal: abortedController.signal,
        searchBatchFn: executeWebSearchBatch,
      }),
    /cancelled by user/i
  );

  await assert.rejects(
    () =>
      checkSourceUrlsAccessibility(sampleSources, 3000, fetch, {
        signal: abortedController.signal,
      }),
    /cancelled by user/i
  );

  // 5) Orchestrator mandatory Verification gate blocks Report when Verification fails
  const tmp = makeTempDb();
  const store = createSessionStore({ dbPath: tmp.dbPath });
  let reportCalledAfterVerificationFail = false;
  try {
    const gatedOrch = createOrchestrator({
      store,
      agents: {
        runPlannerAgent: async () => samplePlan,
        runResearchAgent: async () => ({
          evidence: sampleEvidence,
          providersUsed: new Set(['tavily']),
        }),
        runAnalysisAgent: async () => disagreeingAnalysis,
        runVerificationAgent: async () => {
          throw new Error('Verification Agent failed upstream schema check');
        },
        runCriticAgent: async () => criticResult,
        runReportAgent: async () => {
          reportCalledAfterVerificationFail = true;
          return leanReport;
        },
      },
    });
    const gatedSession = await store.createSession({
      question: 'Verify mandatory verification gate',
      depth: 'quick',
      mode: 'balanced',
      maxCycles: 1,
    });
    await gatedOrch.startSession(gatedSession.id);
    const snap = await store.getById(gatedSession.id);
    assert.equal(snap?.status, 'FAILED');
    assert.equal(reportCalledAfterVerificationFail, false);
    assert.equal(snap?.report, null);
  } finally {
    await store.close();
    tmp.cleanup();
  }
});

test('Regression: Analysis uses compact schema on simple queries, Orchestrator resets retryCount for Cycle 2, and Gemini falls back on upstream 504 / malformed JSON', async () => {
  // 1) Analysis Agent simple query uses compact 5-field schema + compact prompt/systemInstruction
  let capturedRequired: string[] = [];
  let hasCompactPrompt = false;
  let hasCompactSystem = false;

  const simpleProfile = classifyResearchQuestion('What is the boiling point of ethanol?', 'quick', 'balanced');
  const simplePlan: ResearchPlan = {
    objective: 'Determine ethanol boiling point at 1 atm.',
    scopeAndConstraints: 'Standard pressure.',
    subQuestions: ['What is ethanol boiling point?'],
    searchQueries: ['ethanol boiling point standard pressure'],
    targetSourceTypes: ['NIST'],
    subtasks: [{ id: 'st-1', title: 'Lookup constant', assignedAgent: 'Research Agent', rationale: 'Reference' }],
    questionProfile: simpleProfile,
  };
  const simpleEvidence: CollectedEvidence = {
    queriesExecuted: ['ethanol boiling point standard pressure'],
    sources: [
      {
        id: 's1',
        index: 1,
        title: 'NIST Ethanol',
        url: 'https://webbook.nist.gov/ethanol',
        domain: 'webbook.nist.gov',
        publishedDate: '2025-01-01',
        snippet: 'Boiling point is 78.37 C at 1 atm.',
        queryUsed: 'ethanol boiling point standard pressure',
        retrievalStatus: 'retrieved',
        provider: 'tavily',
      },
    ],
    extractedFacts: [
      {
        fact: 'Ethanol boils at 78.37 C at 1 atm.',
        category: 'statistic',
        sourceIndex: 1,
        sourceUrl: 'https://webbook.nist.gov/ethanol',
        sourceTitle: 'NIST Ethanol',
      },
    ],
    retrievalNotes: '1 source.',
    partialExtractionUsed: false,
  };

  const compactAnalysis = await runAnalysisAgent({
    question: 'What is the boiling point of ethanol?',
    mode: 'balanced',
    plan: simplePlan,
    evidence: simpleEvidence,
    generateJsonFn: (async (req: Parameters<typeof generateStructuredJson>[0]) => {
      capturedRequired = ((req.responseSchema as { required?: string[] }).required || []).slice();
      hasCompactPrompt = Boolean(req.compactPrompt && req.compactPrompt.length > 0);
      hasCompactSystem = Boolean(req.compactSystemInstruction && req.compactSystemInstruction.length > 0);
      return {
        crossSourceComparisons: [
          {
            topic: 'Boiling point',
            consensus: '78.37 C at 1 atm.',
            divergences: 'None.',
            sourceIndices: [1],
          },
        ],
        keyTrendsAndPatterns: ['Standard physical constant.'],
        importantInsights: ['Ethanol boils at 78.37 C at standard pressure.'],
        uncertainties: [],
        evidenceVsInterpretation: [
          {
            claim: 'Ethanol boils at 78.37 C',
            observedEvidence: 'NIST measurement [#1].',
            analyticalInterpretation: 'Direct physical constant.',
            sourceIndices: [1],
          },
        ],
      };
    }) as unknown as NonNullable<Parameters<typeof runAnalysisAgent>[0]['generateJsonFn']>,
  });

  assert.equal(capturedRequired.length, 5);
  assert.equal(capturedRequired.includes('technicalImplications'), false);
  assert.equal(hasCompactPrompt, true);
  assert.equal(hasCompactSystem, true);
  assert.equal(compactAnalysis.importantInsights.length, 1);

  // 2) Gemini cross-model fallback on upstream 504 DEADLINE_EXCEEDED and malformed JSON even with GEMINI_AUTO_RETRY_ATTEMPTS=0
  const prevAutoRetry = process.env.GEMINI_AUTO_RETRY_ATTEMPTS;
  const prevFallback = process.env.GEMINI_FALLBACK_MODEL;
  process.env.GEMINI_AUTO_RETRY_ATTEMPTS = '0';
  delete process.env.GEMINI_FALLBACK_MODEL;
  try {
    const modelsSeen504: string[] = [];
    const recovered504 = await generateStructuredJson<{ ok: boolean }>({
      label: 'Test 504 Fallback',
      stage: 'planner',
      baseDelayMs: 1,
      systemInstruction: 'Return JSON',
      prompt: 'Plan',
      responseSchema: { type: 'OBJECT', properties: { ok: { type: 'BOOLEAN' } }, required: ['ok'] },
      generateContentFn: async (req) => {
        modelsSeen504.push(req.model);
        if (modelsSeen504.length === 1) {
          throw new Error('504 DEADLINE_EXCEEDED: Deadline expired before operation could complete.');
        }
        return { text: '{"ok":true}' };
      },
    });
    assert.deepEqual(recovered504, { ok: true });
    assert.equal(modelsSeen504.length, 2);
    assert.notEqual(modelsSeen504[0], modelsSeen504[1]);

    const modelsSeenMalformed: string[] = [];
    const recoveredMalformed = await generateStructuredJson<{ ok: boolean }>({
      label: 'Test Malformed JSON Fallback',
      stage: 'analysis',
      baseDelayMs: 1,
      systemInstruction: 'Return JSON',
      prompt: 'Analyze',
      responseSchema: { type: 'OBJECT', properties: { ok: { type: 'BOOLEAN' } }, required: ['ok'] },
      generateContentFn: async (req) => {
        modelsSeenMalformed.push(req.model);
        if (modelsSeenMalformed.length === 1) {
          return { text: '{"broken": ' };
        }
        return { text: '{"ok":true}' };
      },
    });
    assert.deepEqual(recoveredMalformed, { ok: true });
    assert.equal(modelsSeenMalformed.length, 2);
    assert.notEqual(modelsSeenMalformed[0], modelsSeenMalformed[1]);
  } finally {
    if (prevAutoRetry === undefined) delete process.env.GEMINI_AUTO_RETRY_ATTEMPTS;
    else process.env.GEMINI_AUTO_RETRY_ATTEMPTS = prevAutoRetry;
    if (prevFallback === undefined) delete process.env.GEMINI_FALLBACK_MODEL;
    else process.env.GEMINI_FALLBACK_MODEL = prevFallback;
  }

  // 3) Orchestrator resets retryCount=0 at start of Cycle 2 so Cycle 2 stages start RUNNING cleanly
  const tmp = makeTempDb();
  const store = createSessionStore({ dbPath: tmp.dbPath });
  const observedCycle2AnalysisStartStatus: string[] = [];
  const observedCycle2AnalysisStartRetries: number[] = [];
  let analysisRunIndex = 0;

  try {
    const orch = createOrchestrator({
      store,
      agents: {
        runPlannerAgent: async () => simplePlan,
        runResearchAgent: async () => ({
          evidence: {
            ...simpleEvidence,
            sources: [
              ...simpleEvidence.sources,
              {
                id: 's2',
                index: 2,
                title: 'PubChem Ethanol',
                url: 'https://pubchem.ncbi.nlm.nih.gov/ethanol',
                domain: 'pubchem.ncbi.nlm.nih.gov',
                publishedDate: '2025-02-01',
                snippet: 'Boiling point: 78.37 C.',
                queryUsed: 'ethanol boiling point',
                retrievalStatus: 'retrieved',
                provider: 'tavily',
              },
            ],
          },
          providersUsed: new Set(['tavily']),
        }),
        runAnalysisAgent: async (p) => {
          analysisRunIndex += 1;
          if (analysisRunIndex === 1) {
            p.onRetry?.(1, new Error('503 overloaded'), 5);
          }
          return compactAnalysis;
        },
        runVerificationAgent: async () => ({
          claimChecks: [
            {
              claim: 'Ethanol boils at 78.37 C at 1 atm',
              verdict: 'Verified',
              rationale: 'Two independent domains confirm.',
              supportingSourceIndices: [1, 2],
              supportingSourceUrls: [
                'https://webbook.nist.gov/ethanol',
                'https://pubchem.ncbi.nlm.nih.gov/ethanol',
              ],
              verificationProcess: 'Checked retrieved evidence',
            },
          ],
          contradictoryFindings: [],
          flaggedUnreliableClaims: [],
          traceabilitySummary: '1 verified claim.',
        }),
        runCriticAgent: async (p) => ({
          completenessAssessment: p.currentCycle === 1 ? 'Needs Refinement' : 'Sufficient',
          evidenceQualitySummary: 'Good coverage.',
          sourceDiversityAssessment: '2 independent domains.',
          unansweredSubQuestions: [],
          criticalInconsistencies: [],
          reasoningGaps: p.currentCycle === 1 ? ['Check IUPAC enthalpy reference'] : [],
          missingInformation: [],
          needsAdditionalResearch: p.currentCycle === 1,
          followUpQueries: p.currentCycle === 1 ? ['ethanol boiling point IUPAC gold book 78.37 C'] : [],
          improvementSuggestions: [],
          finalQualityAssessment: 'Ready.',
        }),
        runReportAgent: async (p) => ({
          title: 'Ethanol Boiling Point',
          executiveSummary: '78.37 C at 1 atm.',
          methodology: 'Multi-agent check.',
          keyFindings: [
            {
              heading: 'Boiling Point',
              summary: '78.37 C.',
              supportingEvidence: 'NIST & PubChem.',
              citationIndices: [1, 2],
            },
          ],
          technicalAnalysis: 'Standard atmosphere.',
          comparativeAnalysis: 'Aligned.',
          supportingEvidenceOverview: '2 sources.',
          contradictoryFindings: [],
          uncertainties: [],
          analysisAndInsights: p.analysis.importantInsights,
          verificationResultsSummary: p.verification.traceabilitySummary,
          limitations: [],
          researchGaps: [],
          criticalAssessment: 'Ready.',
          conclusion: '78.37 C.',
          recommendations: [],
          references: p.evidence.sources.map((s) => ({
            index: s.index,
            title: s.title,
            url: s.url,
            domain: s.domain,
            publishedDate: s.publishedDate,
          })),
          markdownReport: '# Ethanol Boiling Point',
          generatedAt: new Date().toISOString(),
        }),
      },
    });

    const s = await store.createSession({
      question: 'What is the boiling point of ethanol?',
      depth: 'standard',
      mode: 'balanced',
      maxCycles: 2,
    });

    const unsub = orch.subscribe(s.id, (ev) => {
      if (
        ev.type === 'agent_update' &&
        ev.agentId === 'analysis' &&
        ev.currentCycle === 2 &&
        ev.state.status !== 'COMPLETED'
      ) {
        observedCycle2AnalysisStartStatus.push(ev.state.status);
        observedCycle2AnalysisStartRetries.push(ev.state.retryCount);
      }
    });

    try {
      await orch.startSession(s.id);
    } finally {
      unsub();
    }

    const done = await store.getById(s.id);
    assert.equal(done?.status, 'COMPLETED');
    assert.equal(done?.currentCycle, 2);
    assert.ok(observedCycle2AnalysisStartStatus.length > 0);
    assert.equal(observedCycle2AnalysisStartStatus[0], 'RUNNING', 'Cycle 2 Analysis must start cleanly as RUNNING rather than inheriting Cycle 1 RETRYING');
    assert.equal(observedCycle2AnalysisStartRetries[0], 0, 'Cycle 2 Analysis retryCount must reset to 0');
  } finally {
    await store.close();
    tmp.cleanup();
  }
});

test('Regression: Non-user AbortError ("This operation was aborted") triggers fallback recovery cleanly on stage calls and never leaks raw DOMException warnings', async () => {
  const prevAutoRetry = process.env.GEMINI_AUTO_RETRY_ATTEMPTS;
  const prevFallback = process.env.GEMINI_FALLBACK_MODEL;
  process.env.GEMINI_AUTO_RETRY_ATTEMPTS = '0';
  delete process.env.GEMINI_FALLBACK_MODEL;

  const origWarn = console.warn;
  const warnMessages: string[] = [];
  console.warn = (...args: unknown[]) => {
    warnMessages.push(args.map((a) => String(a)).join(' '));
  };

  try {
    const modelsSeen: string[] = [];
    const recovered = await generateStructuredJson<{ ok: boolean }>({
      label: 'Planner Agent',
      stage: 'planner',
      baseDelayMs: 1,
      systemInstruction: 'Return JSON',
      prompt: 'Plan',
      responseSchema: { type: 'OBJECT', properties: { ok: { type: 'BOOLEAN' } }, required: ['ok'] },
      generateContentFn: async (req) => {
        modelsSeen.push(req.model);
        if (modelsSeen.length === 1) {
          throw new DOMException('This operation was aborted', 'AbortError');
        }
        return { text: '{"ok":true}' };
      },
    });

    assert.deepEqual(recovered, { ok: true });
    assert.equal(modelsSeen.length, 2);
    assert.notEqual(modelsSeen[0], modelsSeen[1]);
    assert.equal(
      warnMessages.some((m) => /This operation was aborted/i.test(m)),
      false,
      'Raw DOMException AbortError message must never be logged to console.warn'
    );
    assert.equal(
      warnMessages.some((m) => /Gemini attempt 1\/1 failed/i.test(m)),
      false,
      'Recoverable Attempt 1/1 fallback must not emit false failure console.warn'
    );

    // User-triggered abort signal converts cleanly to CancellationError without retries
    const userController = new AbortController();
    let userAbortCalls = 0;
    await assert.rejects(
      () =>
        generateStructuredJson<{ ok: boolean }>({
          label: 'Planner Agent',
          stage: 'planner',
          signal: userController.signal,
          systemInstruction: 'Return JSON',
          prompt: 'Plan',
          responseSchema: { type: 'OBJECT', properties: { ok: { type: 'BOOLEAN' } }, required: ['ok'] },
          generateContentFn: async () => {
            userAbortCalls += 1;
            userController.abort();
            throw new DOMException('This operation was aborted', 'AbortError');
          },
        }),
      /cancelled by user/i
    );
    assert.equal(userAbortCalls, 1);
  } finally {
    console.warn = origWarn;
    if (prevAutoRetry === undefined) delete process.env.GEMINI_AUTO_RETRY_ATTEMPTS;
    else process.env.GEMINI_AUTO_RETRY_ATTEMPTS = prevAutoRetry;
    if (prevFallback === undefined) delete process.env.GEMINI_FALLBACK_MODEL;
    else process.env.GEMINI_FALLBACK_MODEL = prevFallback;
  }
});


