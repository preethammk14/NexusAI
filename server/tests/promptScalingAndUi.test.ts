import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createServerApp } from '../../server.ts';
import { createRateLimiter } from '../api/researchRoutes.ts';
import { runPlannerAgent } from '../agents/plannerAgent.ts';
import { runResearchAgent } from '../agents/researchAgent.ts';
import { runAnalysisAgent } from '../agents/analysisAgent.ts';
import { runVerificationAgent } from '../agents/verificationAgent.ts';
import { runCriticAgent } from '../agents/criticAgent.ts';
import { runReportAgent } from '../agents/reportAgent.ts';
import { createOrchestrator } from '../orchestration/orchestrator.ts';
import {
  buildQuestionDigest,
  deduplicateSearchQueries,
  sanitizeSearchQuery,
} from '../orchestration/researchContext.ts';
import { createSessionStore } from '../services/sessionStore.ts';
import type { RawWebSearchHit } from '../research/webSearch.ts';

function makeTempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexusai-prompt-scale-'));
  const dbPath = path.join(dir, 'test.db');
  return {
    dbPath,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

function buildMockSources(queryCount: number): RawWebSearchHit[] {
  return [
    {
      title: 'Primary Empirical Technical Benchmark',
      url: 'https://ieee.org/papers/benchmark-2026',
      domain: 'ieee.org',
      publisher: 'IEEE',
      publishedDate: '2026-02-12',
      snippet: `Empirical evaluation across ${queryCount} queries confirmed measured throughput gains and thermal stability limits.`,
      queryUsed: 'benchmark 2026',
      provider: 'tavily',
    },
    {
      title: 'Independent Industry Adoption Filing',
      url: 'https://reuters.com/technology/adoption-2026',
      domain: 'reuters.com',
      publisher: 'Reuters',
      publishedDate: '2026-03-04',
      snippet: 'Commercial rollout analysis shows manufacturing yield remains the central cost driver in 2026.',
      queryUsed: 'commercial rollout 2026',
      provider: 'tavily',
    },
  ];
}

test('Prompt scaling helpers bound search queries <=160 chars and digest oversized prompts cleanly', () => {
  const verboseQuery = `1. ${'solid-state battery manufacturing electrolyte cost scalability thermal runaway '.repeat(4)}`;
  const sanitized = sanitizeSearchQuery(verboseQuery, 160);
  assert.equal(sanitized.length <= 160, true);
  assert.equal(sanitized.startsWith('1.'), false);

  const deduped = deduplicateSearchQueries([verboseQuery, 'short battery benchmark'], [], 3);
  assert.equal(deduped.length, 2);
  assert.equal(deduped.every((q) => q.length <= 160), true);

  const bigPrompt = `Intro objective: evaluate AI infrastructure economics. ${'Detailed constraint context block. '.repeat(90)} Final critical question: what are 2026 TCO limits?`;
  const digest = buildQuestionDigest(bigPrompt, 500);
  assert.equal(digest.length <= 510, true);
  assert.match(digest, /Intro objective/);
  assert.match(digest, /Final critical question/);
});

test('Full 6-agent pipeline completes cleanly for Small, Medium, and Big multi-part prompts', async () => {
  const smallPrompt = 'Compare Rust vs Go memory safety';
  const mediumPrompt =
    'How do open-weight reasoning LLMs compare with proprietary frontier models on enterprise coding benchmarks, tail latency, and total cost of ownership across 2025-2026 deployments?';
  const bigPrompt = [
    'Evaluate the multi-year architectural, economic, regulatory, and operational trade-offs of transitioning enterprise data platforms to lakehouse architectures in 2026:',
    '1) Compare Apache Iceberg vs Delta Lake on metadata scalability, multi-engine ACID isolation, and cloud egress costs?',
    '2) Analyze compute-storage separation latency overhead for interactive BI dashboards vs streaming ML feature pipelines?',
    '3) Assess EU AI Act and GDPR lineage compliance requirements when training models over federated lakehouse tables?',
    '4) Quantify migration risks, staffing bottlenecks, and break-even timelines for mid-market engineering teams?',
    `Additional operational context: ${'Maintain strict source citation traceability without extrapolating vendor marketing benchmarks. '.repeat(35)}`,
  ].join('\n');

  assert.ok(smallPrompt.length < 40);
  assert.ok(mediumPrompt.length > 120 && mediumPrompt.length < 300);
  assert.ok(bigPrompt.length > 2500);

  const cases = [
    { name: 'small', question: smallPrompt, depth: 'quick' as const },
    { name: 'medium', question: mediumPrompt, depth: 'standard' as const },
    { name: 'big', question: bigPrompt, depth: 'deep' as const },
  ];

  for (const testCase of cases) {
    const tmp = makeTempDb();
    const store = createSessionStore({ dbPath: tmp.dbPath });
    const stageOrder: string[] = [];

    const orchestrator = createOrchestrator({
      store,
      agents: {
        runPlannerAgent: async (p) => {
          stageOrder.push('planner');
          return runPlannerAgent({
            ...p,
            generateJsonFn: async (opts) => {
              // Verify even a >3,000-char prompt gets safely digested cleanly
              assert.equal(opts.prompt.length < 4800, true, `${testCase.name} planner prompt exceeded bound (${opts.prompt.length})`);
              return {
                objective: `Structured investigation for ${testCase.name} prompt`,
                scopeAndConstraints: 'Empirical sources required',
                searchStrategy: 'Multi-domain independent retrieval',
                requiredEvidence: ['benchmarks', 'industry analysis'],
                completionCriteria: ['All sub-questions addressed'],
                subQuestions: ['Technical trade-offs?', 'Economic & compliance constraints?'],
                searchQueries: [
                  `${testCase.name} empirical technical benchmark 2026`,
                  `${testCase.name} enterprise cost adoption filing 2026 ${'extra '.repeat(35)}`,
                ],
                targetSourceTypes: ['academic', 'industry'],
                subtasks: [
                  {
                    id: 'st-1',
                    title: 'Retrieve primary sources',
                    assignedAgent: 'Research Agent',
                    rationale: 'Gather authoritative domains',
                  },
                ],
              } as never;
            },
          });
        },
        runResearchAgent: async (p) => {
          stageOrder.push('research');
          assert.equal(p.queries.every((q) => q.length <= 160), true);
          return runResearchAgent({
            ...p,
            searchBatchFn: async (qs) => ({
              hits: buildMockSources(qs.length),
              groundedSummaries: [{ query: qs[0], summary: 'Independent sources retrieved.' }],
              providersUsed: new Set(['tavily']),
              requestMetrics: [
                {
                  query: qs[0],
                  provider: 'tavily',
                  durationMs: 120,
                  status: 'ok',
                  sourceCount: 2,
                },
              ],
            }),
            generateJsonFn: async () =>
              ({
                extractedFacts: [
                  {
                    fact: 'Measured benchmark performance showed lower overhead under bounded workloads.',
                    category: 'finding',
                    sourceIndex: 1,
                    associatedSubQuestion: p.subQuestions?.[0] || 'Technical trade-offs?',
                    relevance: 'high',
                  },
                  {
                    fact: 'Independent adoption data indicates cost savings plateau until migration completes.',
                    category: 'statistic',
                    sourceIndex: 2,
                    associatedSubQuestion: p.subQuestions?.[1] || 'Economic & compliance constraints?',
                    relevance: 'high',
                  },
                ],
                retrievalNotes: 'Retrieved 2 independent public sources.',
              }) as never,
          });
        },
        runAnalysisAgent: async (p) => {
          stageOrder.push('analysis');
          return runAnalysisAgent({
            ...p,
            generateJsonFn: async (opts) => {
              assert.equal(
                typeof opts.compactPrompt === 'string' && opts.compactPrompt.length < 4800,
                true,
                `${testCase.name} analysis compactPrompt exceeded bound (${opts.compactPrompt?.length ?? -1})`
              );
              return {
                crossSourceComparisons: [
                  {
                    topic: 'Performance vs Cost',
                    consensus: 'Both sources align on throughput and migration cost drivers.',
                    divergences: 'Scope differs by deployment scale.',
                    sourceIndices: [1, 2],
                  },
                ],
                keyTrendsAndPatterns: ['Cross-domain corroboration aligns technical and cost trajectories.'],
                importantInsights: [
                  'Empirical throughput gains depend on disciplined workload partitioning.',
                  'Economic break-even timelines scale with engineering readiness.',
                ],
                technicalImplications: ['Partitioning reduces tail latency.'],
                economicImplications: ['Initial migration overhead precedes net savings.'],
                uncertainties: ['Multi-year regulatory interpretations remain in flux.'],
                evidenceVsInterpretation: [
                  {
                    claim: 'Empirical throughput and cost drivers correlate across benchmarks',
                    observedEvidence: 'Both retrieved studies track measured overhead and rollout costs.',
                    analyticalInterpretation: 'Net value requires matching architecture to team maturity.',
                    sourceIndices: [1, 2],
                  },
                ],
              } as never;
            },
          });
        },
        runVerificationAgent: async (p) => {
          stageOrder.push('verification');
          return runVerificationAgent({
            ...p,
            skipLiveUrlChecks: true,
            generateJsonFn: async () =>
              ({
                claimChecks: [
                  {
                    claim: 'Measured benchmark performance improves with disciplined partitioning.',
                    verdict: 'Verified',
                    rationale: 'Corroborated across two independent domains.',
                    supportingSourceIndices: [1, 2],
                    conflictingSourceIndices: [],
                    verificationProcess:
                      'Checked against retrieved source evidence, publication metadata, domain independence, and HTTP reachability check.',
                  },
                ],
                contradictoryFindings: [],
                flaggedUnreliableClaims: [],
                traceabilitySummary: '1 claim verified across 2 independent retrieved domains.',
              }) as never,
          });
        },
        runCriticAgent: async (p) => {
          stageOrder.push('critic');
          return runCriticAgent({
            ...p,
            generateJsonFn: async () =>
              ({
                completenessAssessment: 'Sufficient',
                evidenceQualitySummary: 'All sub-questions addressed with multi-domain evidence.',
                unansweredSubQuestions: [],
                criticalInconsistencies: [],
                reasoningGaps: [],
                needsAdditionalResearch: false,
                followUpQueries: [],
                improvementSuggestions: ['Track 2026 quarterly cost disclosures over time.'],
              }) as never,
          });
        },
        runReportAgent: async (p) => {
          stageOrder.push('report');
          return runReportAgent({
            ...p,
            generateJsonFn: async (opts) => {
              assert.equal(
                typeof opts.compactPrompt === 'string' && opts.compactPrompt.length < 4800,
                true,
                `${testCase.name} report compactPrompt exceeded bound (${opts.compactPrompt?.length ?? -1})`
              );
              return {
                title: `Synthesis Report (${testCase.name})`,
                executiveSummary: 'Direct evidence-backed answer across all research dimensions.',
                methodology: 'Six-agent verification pipeline.',
                keyFindings: [
                  {
                    heading: 'Primary Synthesis',
                    summary: 'Corroborated across primary engineering and market reports.',
                    supportingEvidence: 'Verified across IEEE and Reuters sources.',
                    citationIndices: [1, 2],
                  },
                ],
                technicalAnalysis: 'Detailed technical breakdown.',
                comparativeAnalysis: 'Cross-source comparison.',
                supportingEvidenceOverview: 'Two independent sources corroborated.',
                contradictoryFindings: [],
                uncertainties: [],
                analysisAndInsights: ['Throughput and cost scale jointly.'],
                verificationResultsSummary: '1 Verified claim.',
                limitations: ['2-source test corpus scope.'],
                researchGaps: [],
                criticalAssessment: 'Completeness Sufficient.',
                conclusion: 'Evidence supports staged adoption.',
                recommendations: ['Validate workload profile before migration.'],
              } as never;
            },
          });
        },
      },
    });

    try {
      const session = await store.createSession({
        question: testCase.question,
        depth: testCase.depth,
        mode: 'balanced',
        maxCycles: testCase.depth === 'quick' ? 1 : 2,
      });

      await orchestrator.startSession(session.id);
      const completed = await store.getById(session.id);
      assert.ok(completed, `${testCase.name} session should persist`);
      assert.equal(
        completed.status === 'COMPLETED' || completed.status === 'COMPLETED_WITH_WARNINGS',
        true,
        `${testCase.name} pipeline ended with ${completed.status}: ${completed.errorMessage ?? ''}`
      );
      assert.deepEqual(stageOrder, [
        'planner',
        'research',
        'analysis',
        'verification',
        'critic',
        'report',
      ]);
      assert.ok(completed.report);
      assert.equal(completed.report.references.length, 2);
      assert.equal(completed.report.markdownReport.includes(testCase.question), true);
    } finally {
      tmp.cleanup();
    }
  }
});

test('POST /api/sessions accepts big prompts up to 8000 chars and rejects >8000 chars with HTTP 400', async () => {
  const prevGeminiKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'test-gemini-placeholder-key';

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexusai-api-scale-'));
  const store = createSessionStore({ dbPath: path.join(dir, 'api.db') });
  const apiRateLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 100 });
  const mutationRateLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 100 });

  const { app } = createServerApp({
    apiRateLimiter,
    routerDeps: {
      store,
      orch: {
        startSession: async () => {},
        resumeSession: async (id) => store.getById(id),
        retrySession: async (id) => store.getById(id),
        cancelSession: async (id) => store.getById(id),
        runApprovedFollowUpCycle: async () => {},
        subscribe: () => () => {},
      },
      mutationRateLimiter,
    },
  });

  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const validBigPrompt = 'Analyze quantum error correction milestones. '.repeat(120).trim();
    assert.ok(validBigPrompt.length > 4000 && validBigPrompt.length <= 8000);

    const bigOkRes = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: validBigPrompt, depth: 'deep', mode: 'academic' }),
    });
    assert.equal(bigOkRes.status, 201);

    const oversizedPrompt = 'X'.repeat(8001);
    const oversizedRes = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: oversizedPrompt, depth: 'standard', mode: 'balanced' }),
    });
    assert.equal(oversizedRes.status, 400);
  } finally {
    apiRateLimiter.stop();
    mutationRateLimiter.stop();
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    fs.rmSync(dir, { recursive: true, force: true });
    if (prevGeminiKey === undefined) {
      delete process.env.GEMINI_API_KEY;
    } else {
      process.env.GEMINI_API_KEY = prevGeminiKey;
    }
  }
});
