import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import http from 'node:http';
import vercelHandler from '../../api/index.ts';
import {
  getDefaultSqliteDbPath,
  getServerConfig,
  isVercelRuntime,
  validateSqliteDbPath,
} from '../config/env.ts';
import { createServerApp, isAllowedCorsOrigin } from '../../server.ts';
import { createSessionStore } from '../services/sessionStore.ts';
import { createOrchestrator } from '../orchestration/orchestrator.ts';
import { runReportAgent } from '../agents/reportAgent.ts';

function makeTempDir(prefix: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return {
    dir,
    dbPath: path.join(dir, 'nexusai-vercel.db'),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

test('vercel.json is valid and configures Vite build, API function maxDuration, and SPA/API rewrites', () => {
  const raw = fs.readFileSync(path.resolve(process.cwd(), 'vercel.json'), 'utf-8');
  const parsed = JSON.parse(raw) as {
    framework?: string;
    buildCommand?: string;
    outputDirectory?: string;
    functions?: Record<string, { maxDuration?: number }>;
    rewrites?: Array<{ source: string; destination: string }>;
  };

  assert.equal(parsed.framework, 'vite');
  assert.equal(parsed.buildCommand, 'npm run build');
  assert.equal(parsed.outputDirectory, 'dist');
  assert.ok(parsed.functions?.['api/index.ts']);
  assert.ok((parsed.functions?.['api/index.ts']?.maxDuration ?? 0) >= 60);
  assert.ok(
    parsed.rewrites?.some(
      (r) => r.source === '/api/(.*)' && r.destination === '/api/index'
    )
  );
  assert.ok(
    parsed.rewrites?.some(
      (r) => r.source.includes('api') && r.destination === '/index.html'
    )
  );
});

test('Vercel runtime resolves SQLite paths under writable os.tmpdir() and surfaces advisory without DATABASE_URL', () => {
  const prevVercel = process.env.VERCEL;
  const prevVercelEnv = process.env.VERCEL_ENV;
  const prevDbUrl = process.env.DATABASE_URL;
  const prevPgUrl = process.env.POSTGRES_URL;
  const prevNexusDb = process.env.NEXUS_DB_PATH;

  try {
    process.env.VERCEL = '1';
    delete process.env.DATABASE_URL;
    delete process.env.POSTGRES_URL;
    delete process.env.NEXUS_DB_PATH;

    assert.equal(isVercelRuntime(), true);
    const defaultPath = getDefaultSqliteDbPath();
    assert.ok(
      defaultPath.startsWith(path.resolve(os.tmpdir())),
      `Expected writable tmp path on Vercel, got ${defaultPath}`
    );

    const relValidated = validateSqliteDbPath('relative/nexus.db');
    assert.ok(
      relValidated.path.startsWith(path.resolve(os.tmpdir())),
      `Expected relative path to resolve inside tmpdir on Vercel, got ${relValidated.path}`
    );

    const cfg = getServerConfig();
    assert.ok(
      cfg.environmentWarnings.some((w) => /Running on Vercel without DATABASE_URL/i.test(w))
    );
  } finally {
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
    if (prevVercelEnv === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = prevVercelEnv;
    if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDbUrl;
    if (prevPgUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = prevPgUrl;
    if (prevNexusDb === undefined) delete process.env.NEXUS_DB_PATH;
    else process.env.NEXUS_DB_PATH = prevNexusDb;
  }
});

test('Vercel CORS policy allows VERCEL_URL / preview / production URLs and blocks untrusted origins', () => {
  const prevUrl = process.env.VERCEL_URL;
  const prevBranch = process.env.VERCEL_BRANCH_URL;
  const prevProd = process.env.VERCEL_PROJECT_PRODUCTION_URL;

  try {
    process.env.VERCEL_URL = 'nexusai-git-main-team.vercel.app';
    process.env.VERCEL_BRANCH_URL = 'nexusai-preview.vercel.app';
    process.env.VERCEL_PROJECT_PRODUCTION_URL = 'nexusai.vercel.app';

    const mockReq = {
      protocol: 'https',
      get: () => undefined,
    };

    assert.equal(
      isAllowedCorsOrigin('https://nexusai-git-main-team.vercel.app', mockReq),
      true
    );
    assert.equal(
      isAllowedCorsOrigin('https://nexusai-preview.vercel.app', mockReq),
      true
    );
    assert.equal(
      isAllowedCorsOrigin('https://nexusai.vercel.app', mockReq),
      true
    );
    assert.equal(
      isAllowedCorsOrigin('https://untrusted-site.example.com', mockReq),
      false
    );
  } finally {
    if (prevUrl === undefined) delete process.env.VERCEL_URL;
    else process.env.VERCEL_URL = prevUrl;
    if (prevBranch === undefined) delete process.env.VERCEL_BRANCH_URL;
    else process.env.VERCEL_BRANCH_URL = prevBranch;
    if (prevProd === undefined) delete process.env.VERCEL_PROJECT_PRODUCTION_URL;
    else process.env.VERCEL_PROJECT_PRODUCTION_URL = prevProd;
  }
});

test('api/index.ts serverless Express handler serves /api/health and /api/sessions with lazy cold-start DB init', async () => {
  const server = http.createServer((req, res) => {
    void vercelHandler(req as never, res as never);
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });

  try {
    const port = (server.address() as AddressInfo).port;
    const healthRes = await fetch(`http://127.0.0.1:${port}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthBody = (await healthRes.json()) as Record<string, unknown>;
    assert.equal(typeof healthBody.persistenceBackend, 'string');
    assert.equal(typeof healthBody.databaseConnected, 'boolean');

    const sessionsRes = await fetch(`http://127.0.0.1:${port}/api/sessions`);
    assert.equal(sessionsRes.status, 200);
    const sessionsBody = (await sessionsRes.json()) as { sessions: unknown[] };
    assert.equal(Array.isArray(sessionsBody.sessions), true);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Concurrent cold-start store.init() calls serialize cleanly without racing', async () => {
  const tmp = makeTempDir('nexusai-coldstart-');
  const store = createSessionStore({ dbPath: tmp.dbPath });
  try {
    await Promise.all([store.init(), store.init(), store.init(), store.init()]);
    const health = await store.checkHealth();
    assert.equal(health.ok, true);
  } finally {
    await store.close();
    tmp.cleanup();
  }
});

test('Stale serverless lease (RUNNING with expired leaseExpiresAt) resumes cleanly from saved checkpoint without re-running completed agents', async () => {
  const tmp = makeTempDir('nexusai-stale-lease-');
  const store = createSessionStore({ dbPath: tmp.dbPath });

  try {
    const session = await store.createSession({
      question: 'Recover stalled serverless pipeline from saved checkpoint',
      depth: 'quick',
      mode: 'balanced',
      maxCycles: 1,
    });

    await store.updateSession(session.id, (s) => {
      s.status = 'RUNNING';
      s.currentStage = 'verification';
      s.currentAgent = 'verification';
      s.leaseOwner = 'expired-vercel-lambda-1';
      s.leaseExpiresAt = new Date(Date.now() - 30_000).toISOString();
      s.plan = {
        objective: 'Objective',
        scopeAndConstraints: 'Scope',
        subQuestions: ['Q1'],
        searchQueries: ['query 1'],
        targetSourceTypes: ['Docs'],
        subtasks: [],
      };
      s.evidence = {
        queriesExecuted: ['query 1'],
        sources: [
          {
            id: 's1',
            index: 1,
            title: 'Source 1',
            url: 'https://example.org/1',
            domain: 'example.org',
            publishedDate: '2026-01-01',
            snippet: 'Fact snippet',
            queryUsed: 'query 1',
            retrievalStatus: 'retrieved',
            provider: 'tavily',
          },
        ],
        extractedFacts: [
          {
            fact: 'Fact 1',
            category: 'finding',
            sourceIndex: 1,
            sourceUrl: 'https://example.org/1',
            sourceTitle: 'Source 1',
          },
        ],
        retrievalNotes: 'Retrieved 1 source.',
      };
      s.analysis = {
        crossSourceComparisons: [
          { topic: 'Topic', consensus: 'Yes', divergences: 'None', sourceIndices: [1] },
        ],
        keyTrendsAndPatterns: ['Trend'],
        importantInsights: ['Insight 1'],
        evidenceVsInterpretation: [],
      };
      for (const id of ['planner', 'research', 'analysis'] as const) {
        s.agents[id].status = 'COMPLETED';
        s.agents[id].cycle = 1;
        s.agents[id].progress = 100;
      }
      s.agents.verification.status = 'RUNNING';
      s.agents.verification.cycle = 1;
      s.agents.verification.progress = 35;
    });

    const calls: string[] = [];
    const orch = createOrchestrator({
      store,
      agents: {
        runPlannerAgent: async () => {
          calls.push('planner');
          throw new Error('Should not rerun planner');
        },
        runResearchAgent: async () => {
          calls.push('research');
          throw new Error('Should not rerun research');
        },
        runAnalysisAgent: async () => {
          calls.push('analysis');
          throw new Error('Should not rerun analysis');
        },
        runVerificationAgent: async () => {
          calls.push('verification');
          return {
            claimChecks: [
              {
                claim: 'Fact 1',
                verdict: 'Verified',
                rationale: 'Verified',
                supportingSourceIndices: [1],
                supportingSourceUrls: ['https://example.org/1'],
                verificationProcess: 'Checked source 1',
              },
            ],
            contradictoryFindings: [],
            flaggedUnreliableClaims: [],
            urlChecks: [],
            traceabilitySummary: '1 Verified.',
          };
        },
        runCriticAgent: async () => {
          calls.push('critic');
          return {
            completenessAssessment: 'Sufficient',
            evidenceQualitySummary: 'Complete',
            reasoningGaps: [],
            missingInformation: [],
            needsAdditionalResearch: false,
            followUpQueries: [],
            improvementSuggestions: ['Keep citations updated.'],
          };
        },
        runReportAgent: async (p) => {
          calls.push('report');
          return runReportAgent({
            ...p,
            generateJsonFn: async () =>
              ({
                title: 'Recovered Report',
                executiveSummary: 'Executive summary.',
                methodology: 'Six-agent pipeline.',
                keyFindings: [
                  {
                    heading: 'Finding 1',
                    summary: 'Summary.',
                    supportingEvidence: 'Evidence [#1].',
                    citationIndices: [1],
                  },
                ],
                technicalAnalysis: 'Technical notes.',
                comparativeAnalysis: 'Comparative notes.',
                supportingEvidenceOverview: 'Overview.',
                contradictoryFindings: [],
                uncertainties: [],
                analysisAndInsights: ['Insight 1'],
                verificationResultsSummary: '1 claim verified.',
                limitations: ['Demo scope.'],
                researchGaps: [],
                criticalAssessment: 'Sound.',
                conclusion: 'Done.',
                recommendations: ['Monitor updates.'],
              }) as never,
          });
        },
      },
    });

    await orch.resumeSession(session.id);

    const start = Date.now();
    let finalSession = await store.getById(session.id);
    while (
      Date.now() - start < 4000 &&
      finalSession?.status !== 'COMPLETED' &&
      finalSession?.status !== 'COMPLETED_WITH_WARNINGS'
    ) {
      await new Promise((r) => setTimeout(r, 25));
      finalSession = await store.getById(session.id);
    }

    assert.equal(finalSession?.status, 'COMPLETED');
    assert.deepEqual(calls, ['verification', 'critic', 'report']);
    assert.ok(finalSession?.report?.markdownReport.includes('## Individual Agent Contributions'));
  } finally {
    await store.close();
    tmp.cleanup();
  }
});

test('Quoted DATABASE_URL, POSTGRES_PRISMA_URL, and unsafe /var/task NEXUS_DB_PATH are sanitized cleanly on Vercel', () => {
  const prevVercel = process.env.VERCEL;
  const prevDbUrl = process.env.DATABASE_URL;
  const prevPgUrl = process.env.POSTGRES_URL;
  const prevPrismaUrl = process.env.POSTGRES_PRISMA_URL;
  const prevNexusDb = process.env.NEXUS_DB_PATH;

  try {
    process.env.VERCEL = '1';
    delete process.env.DATABASE_URL;
    delete process.env.POSTGRES_URL;
    process.env.POSTGRES_PRISMA_URL = '"postgres://user:pass@ep-cool.us-east-2.aws.neon.tech/neondb?sslmode=require"';
    process.env.NEXUS_DB_PATH = '/var/task/data/nexusai.db';

    const cfg = getServerConfig();
    assert.equal(cfg.persistenceBackend, 'postgres');
    assert.equal(cfg.durableExternalDatabaseConfigured, true);
    assert.equal(
      cfg.databaseUrl,
      'postgres://user:pass@ep-cool.us-east-2.aws.neon.tech/neondb?sslmode=require'
    );
    assert.ok(
      cfg.effectiveSqliteDbPath.startsWith(path.resolve(os.tmpdir())),
      `Expected /var/task NEXUS_DB_PATH remapped into tmpdir, got ${cfg.effectiveSqliteDbPath}`
    );
    assert.ok(
      cfg.environmentWarnings.some((w) => /Remapped NEXUS_DB_PATH/i.test(w))
    );
  } finally {
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
    if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDbUrl;
    if (prevPgUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = prevPgUrl;
    if (prevPrismaUrl === undefined) delete process.env.POSTGRES_PRISMA_URL;
    else process.env.POSTGRES_PRISMA_URL = prevPrismaUrl;
    if (prevNexusDb === undefined) delete process.env.NEXUS_DB_PATH;
    else process.env.NEXUS_DB_PATH = prevNexusDb;
  }
});

test('createSessionStore under VERCEL=1 without DATABASE_URL uses /tmp storage and never throws /var/task ENOENT', async () => {
  const prevVercel = process.env.VERCEL;
  const prevDbUrl = process.env.DATABASE_URL;
  const prevPgUrl = process.env.POSTGRES_URL;
  const prevPrismaUrl = process.env.POSTGRES_PRISMA_URL;
  const prevNeonUrl = process.env.NEON_DATABASE_URL;
  const prevNexusDb = process.env.NEXUS_DB_PATH;

  process.env.VERCEL = '1';
  delete process.env.DATABASE_URL;
  delete process.env.POSTGRES_URL;
  delete process.env.POSTGRES_PRISMA_URL;
  delete process.env.NEON_DATABASE_URL;
  delete process.env.NEXUS_DB_PATH;

  const store = createSessionStore();
  let createdId: string | null = null;
  try {
    const created = await store.createSession({
      question: 'Verify Vercel tmpdir session creation without DATABASE_URL',
      depth: 'quick',
      mode: 'balanced',
      maxCycles: 1,
    });
    createdId = created.id;
    assert.equal(store.backend, 'sqlite');
    const fetched = await store.getById(created.id);
    assert.equal(fetched?.id, created.id);
  } finally {
    if (createdId) {
      await store.deleteById(createdId).catch(() => undefined);
    }
    await store.close();
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
    if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDbUrl;
    if (prevPgUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = prevPgUrl;
    if (prevPrismaUrl === undefined) delete process.env.POSTGRES_PRISMA_URL;
    else process.env.POSTGRES_PRISMA_URL = prevPrismaUrl;
    if (prevNeonUrl === undefined) delete process.env.NEON_DATABASE_URL;
    else process.env.NEON_DATABASE_URL = prevNeonUrl;
    if (prevNexusDb === undefined) delete process.env.NEXUS_DB_PATH;
    else process.env.NEXUS_DB_PATH = prevNexusDb;
  }
});

test('api/index.ts normalizes rewritten non-/api paths and returns structured JSON 404 for unknown API routes', async () => {
  const server = http.createServer((req, res) => {
    void vercelHandler(req as never, res as never);
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });

  try {
    const port = (server.address() as AddressInfo).port;
    const rewrittenRes = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(rewrittenRes.status, 200);
    const rewrittenBody = (await rewrittenRes.json()) as Record<string, unknown>;
    assert.equal(typeof rewrittenBody.persistenceBackend, 'string');

    const notFoundRes = await fetch(`http://127.0.0.1:${port}/api/does-not-exist`);
    assert.equal(notFoundRes.status, 404);
    const notFoundBody = (await notFoundRes.json()) as { error?: string };
    assert.equal(notFoundBody.error, 'API endpoint not found.');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Time-budgeted serverless handoff checkpoints completed stages and seamlessly continues remaining agents across workers', async () => {
  const tmp = makeTempDir('nexusai-handoff-');
  const store = createSessionStore({ dbPath: tmp.dbPath });
  const executed: string[] = [];
  let handoffCount = 0;

  try {
    const session = await store.createSession({
      question: 'Multi-worker serverless checkpoint handoff integration check',
      depth: 'quick',
      mode: 'balanced',
      maxCycles: 1,
    });

    const mockAgents = {
      runPlannerAgent: async () => {
        executed.push('planner');
        await new Promise((r) => setTimeout(r, 15));
        return {
          objective: 'Objective',
          scopeAndConstraints: 'Scope',
          subQuestions: ['Q1'],
          searchQueries: ['handoff test query'],
          targetSourceTypes: ['Docs'],
          subtasks: [{ id: 's1', title: 'Plan', assignedAgent: 'Planner Agent', rationale: 'Plan' }],
        };
      },
      runResearchAgent: async () => {
        executed.push('research');
        return {
          evidence: {
            queriesExecuted: ['handoff test query'],
            sources: [
              {
                id: 'src-1',
                index: 1,
                title: 'Source 1',
                url: 'https://example.org/handoff',
                domain: 'example.org',
                publishedDate: '2026-01-01',
                snippet: 'Verified snippet.',
                queryUsed: 'handoff test query',
                retrievalStatus: 'retrieved' as const,
                provider: 'tavily' as const,
              },
            ],
            extractedFacts: [
              {
                fact: 'Fact 1',
                category: 'finding' as const,
                sourceIndex: 1,
                sourceUrl: 'https://example.org/handoff',
                sourceTitle: 'Source 1',
              },
            ],
            retrievalNotes: '1 source',
          },
          providersUsed: new Set(['tavily' as const]),
        };
      },
      runAnalysisAgent: async () => {
        executed.push('analysis');
        return {
          crossSourceComparisons: [
            { topic: 'Topic', consensus: 'Aligned', divergences: 'None', sourceIndices: [1] },
          ],
          keyTrendsAndPatterns: ['Pattern'],
          importantInsights: ['Insight 1'],
          evidenceVsInterpretation: [],
        };
      },
      runVerificationAgent: async () => {
        executed.push('verification');
        return {
          claimChecks: [
            {
              claim: 'Fact 1',
              verdict: 'Verified' as const,
              rationale: 'Verified',
              supportingSourceIndices: [1],
              supportingSourceUrls: ['https://example.org/handoff'],
              verificationProcess: 'Checked',
            },
          ],
          contradictoryFindings: [],
          flaggedUnreliableClaims: [],
          urlChecks: [],
          traceabilitySummary: 'Verified.',
        };
      },
      runCriticAgent: async () => {
        executed.push('critic');
        return {
          completenessAssessment: 'Sufficient' as const,
          evidenceQualitySummary: 'Complete',
          reasoningGaps: [],
          missingInformation: [],
          needsAdditionalResearch: false,
          followUpQueries: [],
          improvementSuggestions: [],
        };
      },
      runReportAgent: async (p: Parameters<typeof runReportAgent>[0]) => {
        executed.push('report');
        return runReportAgent({
          ...p,
          generateJsonFn: async () =>
            ({
              title: 'Handoff Verified Report',
              executiveSummary: 'Completed cleanly across serverless workers.',
              methodology: 'Six-agent pipeline.',
              keyFindings: [
                {
                  heading: 'Finding 1',
                  summary: 'Verified fact.',
                  supportingEvidence: 'Evidence [#1].',
                  citationIndices: [1],
                },
              ],
              technicalAnalysis: 'Technical notes.',
              comparativeAnalysis: 'Comparative notes.',
              supportingEvidenceOverview: 'Overview.',
              contradictoryFindings: [],
              uncertainties: [],
              analysisAndInsights: ['Insight 1'],
              verificationResultsSummary: '1 claim verified.',
              limitations: ['Synthetic test fixture.'],
              researchGaps: [],
              criticalAssessment: 'Sound.',
              conclusion: 'Done.',
              recommendations: ['Continue monitoring.'],
            }) as never,
        });
      },
    };

    // Worker 2 finishes any remaining stages without budget limit
    const worker2 = createOrchestrator({
      store,
      agents: mockAgents,
    });

    // Worker 1 has a tiny 5ms budget so after Planner (~15ms), it cleanly checkpoints & hands off to Worker 2
    const worker1 = createOrchestrator({
      store,
      agents: mockAgents,
      invocationBudgetMs: 5,
      onContinuationNeeded: async (sid) => {
        handoffCount += 1;
        await worker2.resumeSession(sid);
      },
    });

    await worker1.startSession(session.id);

    const start = Date.now();
    let finalSession = await store.getById(session.id);
    while (
      Date.now() - start < 4000 &&
      finalSession?.status !== 'COMPLETED' &&
      finalSession?.status !== 'COMPLETED_WITH_WARNINGS'
    ) {
      await new Promise((r) => setTimeout(r, 25));
      finalSession = await store.getById(session.id);
    }

    assert.equal(handoffCount, 1);
    assert.equal(finalSession?.status, 'COMPLETED');
    assert.deepEqual(executed, [
      'planner',
      'research',
      'analysis',
      'verification',
      'critic',
      'report',
    ]);
    assert.ok(finalSession?.report?.markdownReport.includes('Handoff Verified Report'));
  } finally {
    await store.close();
    tmp.cleanup();
  }
});
