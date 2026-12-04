import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { GenerateContentParameters } from '@google/genai';
import { getServerConfig } from '../config/env.ts';
import {
  classifyErrorCategory,
  generateStructuredJson,
  redactSensitiveText,
} from '../services/geminiClient.ts';
import {
  ResilientSessionStore,
  createSessionStore,
  type DurableSessionStore,
} from '../services/sessionStore.ts';
import {
  canTransitionAgent,
  canTransitionSession,
  normalizeLegacyAgentStatus,
  normalizeLegacySessionStatus,
} from '../orchestration/stateMachine.ts';
import { createServerApp } from '../../server.ts';
import { runReportAgent } from '../agents/reportAgent.ts';

function makeTempDir(prefix: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return {
    dir,
    dbPath: path.join(dir, 'nexusai.db'),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

test('Configurable GEMINI_PRIMARY_MODEL and GEMINI_FALLBACK_MODEL govern retry model switching and can disable fallback', async () => {
  const prevPrimary = process.env.GEMINI_PRIMARY_MODEL;
  const prevFallback = process.env.GEMINI_FALLBACK_MODEL;

  try {
    process.env.GEMINI_PRIMARY_MODEL = 'gemini-custom-primary';
    process.env.GEMINI_FALLBACK_MODEL = 'gemini-custom-fallback';

    const cfg = getServerConfig();
    assert.equal(cfg.geminiPrimaryModel, 'gemini-custom-primary');
    assert.equal(cfg.geminiFallbackModel, 'gemini-custom-fallback');

    const modelsTried: string[] = [];
    const recovered = await generateStructuredJson<{ ok: boolean }>({
      label: 'Planner Agent',
      stage: 'planner',
      timeoutMs: 200,
      totalDeadlineMs: 1200,
      maxAttempts: 2,
      baseDelayMs: 10,
      systemInstruction: 'Return JSON',
      prompt: 'Plan',
      responseSchema: { type: 'OBJECT', properties: { ok: { type: 'BOOLEAN' } } },
      generateContentFn: async (req: GenerateContentParameters) => {
        modelsTried.push(String(req.model));
        if (modelsTried.length === 1) {
          throw new Error('503 UNAVAILABLE');
        }
        return { text: '{"ok":true}' };
      },
    });

    assert.equal(recovered.ok, true);
    assert.deepEqual(modelsTried, ['gemini-custom-primary', 'gemini-custom-fallback']);

    // When GEMINI_FALLBACK_MODEL="none", retries remain cleanly on primary without crashing
    process.env.GEMINI_FALLBACK_MODEL = 'none';
    const modelsNoFallback: string[] = [];
    const recoveredPrimary = await generateStructuredJson<{ ok: boolean }>({
      label: 'Planner Agent',
      stage: 'planner',
      timeoutMs: 200,
      totalDeadlineMs: 1200,
      maxAttempts: 2,
      baseDelayMs: 10,
      systemInstruction: 'Return JSON',
      prompt: 'Plan',
      responseSchema: { type: 'OBJECT', properties: { ok: { type: 'BOOLEAN' } } },
      generateContentFn: async (req: GenerateContentParameters) => {
        modelsNoFallback.push(String(req.model));
        if (modelsNoFallback.length === 1) {
          throw new Error('503 UNAVAILABLE');
        }
        return { text: '{"ok":true}' };
      },
    });

    assert.equal(recoveredPrimary.ok, true);
    assert.deepEqual(modelsNoFallback, ['gemini-custom-primary', 'gemini-custom-primary']);
  } finally {
    if (prevPrimary === undefined) delete process.env.GEMINI_PRIMARY_MODEL;
    else process.env.GEMINI_PRIMARY_MODEL = prevPrimary;
    if (prevFallback === undefined) delete process.env.GEMINI_FALLBACK_MODEL;
    else process.env.GEMINI_FALLBACK_MODEL = prevFallback;
  }
});

test('Scenario #4: HTTP 429 rate-limit triggers exponential/Retry-After jittered backoff and bounded failure after max 3 retries', async () => {
  const retryDelays: number[] = [];
  const models: string[] = [];

  // 1) Transient 429 recovers on fallback model with Retry-After respected
  const recovered = await generateStructuredJson<{ status: string }>({
    label: 'Analysis Agent',
    stage: 'analysis',
    timeoutMs: 500,
    totalDeadlineMs: 2000,
    maxAttempts: 3,
    baseDelayMs: 20,
    systemInstruction: 'Return JSON',
    prompt: 'Analyze rate limits',
    responseSchema: { type: 'OBJECT', properties: { status: { type: 'STRING' } } },
    onRetry: (_attempt, _err, delayMs) => retryDelays.push(delayMs),
    generateContentFn: async (req) => {
      models.push(String(req.model));
      if (models.length === 1) {
        const err = new Error('HTTP 429 RESOURCE_EXHAUSTED: rate limit reached');
        (err as { retryAfterMs?: number }).retryAfterMs = 25;
        throw err;
      }
      return { text: '{"status":"recovered"}' };
    },
  });

  assert.equal(recovered.status, 'recovered');
  assert.equal(models.length, 2);
  assert.equal(retryDelays.length, 1);
  assert.ok(retryDelays[0] >= 25);

  // 2) Persistent 429 fails cleanly with rate_limit category without exceeding 4 total attempts (1 + 3 retries)
  let totalCalls = 0;
  await assert.rejects(
    () =>
      generateStructuredJson<{ status: string }>({
        label: 'Verification Agent',
        stage: 'verification',
        timeoutMs: 400,
        totalDeadlineMs: 2500,
        maxAttempts: 5, // Must be clamped to 4 (initial + max 3 controlled retries)
        baseDelayMs: 10,
        systemInstruction: 'Return JSON',
        prompt: 'Verify claims',
        responseSchema: { type: 'OBJECT', properties: { status: { type: 'STRING' } } },
        generateContentFn: async () => {
          totalCalls += 1;
          const err = new Error('HTTP 429 RESOURCE_EXHAUSTED: quota exceeded');
          (err as { retryAfterMs?: number }).retryAfterMs = 5;
          throw err;
        },
      }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.equal(classifyErrorCategory(err), 'rate_limit');
      assert.match(err.message, /429|quota|rate limit/i);
      return true;
    }
  );
  assert.equal(totalCalls, 4, 'Controlled retries must never exceed max 3 retries (4 total attempts)');
});

test('Scenario #7a: ResilientSessionStore fails over gracefully from unreachable PostgreSQL to SQLite without leaking DB credentials', async () => {
  const tmp = makeTempDir('nexusai-pg-failover-');
  const fakePgUrl = 'postgresql://secret_user:super_secret_pw@127.0.0.1:1/nexusai_unreachable';
  const store = new ResilientSessionStore(fakePgUrl, undefined, tmp.dbPath);

  try {
    await store.init();
    assert.equal(store.isUsingFallback(), true);
    assert.equal(store.backend, 'sqlite');

    const created = await store.createSession({
      question: 'How does PostgreSQL failover behave under outage?',
      depth: 'quick',
      mode: 'balanced',
      maxCycles: 1,
    });
    assert.ok(created.id);

    const fetched = await store.getById(created.id);
    assert.equal(fetched?.question, created.question);

    const health = await store.checkHealth();
    assert.equal(health.ok, true);
    assert.equal(health.backend, 'sqlite');
    assert.match(health.error || '', /SQLite fallback/i);
    assert.equal((health.error || '').includes('super_secret_pw'), false);
    assert.equal(
      redactSensitiveText(`Connection failed for ${fakePgUrl}`).includes('super_secret_pw'),
      false
    );
  } finally {
    await store.close();
    tmp.cleanup();
  }
});

test('Scenario #7b: API routes return sanitized HTTP 503 when database is hard-unavailable', async () => {
  const brokenStore: DurableSessionStore = {
    backend: 'postgres',
    async init() {},
    async close() {},
    async createSession() {
      throw new Error('ECONNREFUSED postgresql://dbuser:topsecret@db.internal:5432/prod');
    },
    async getById() {
      throw new Error('ECONNREFUSED postgresql://dbuser:topsecret@db.internal:5432/prod');
    },
    async getByRunId() {
      throw new Error('ECONNREFUSED postgresql://dbuser:topsecret@db.internal:5432/prod');
    },
    async listAll() {
      throw new Error('ECONNREFUSED postgresql://dbuser:topsecret@db.internal:5432/prod');
    },
    async updateSession() {
      throw new Error('ECONNREFUSED');
    },
    async acquireLease() {
      return false;
    },
    async renewLease() {
      return false;
    },
    async releaseLease() {},
    async saveStageCheckpoint() {
      return { applied: false, session: undefined };
    },
    async recoverInterruptedSessions() {
      return [];
    },
    async deleteById() {
      return false;
    },
    async checkHealth() {
      return { ok: false, backend: 'postgres', latencyMs: 12, error: 'Connection refused' };
    },
  };

  const { app } = createServerApp({
    routerDeps: { store: brokenStore },
  });

  const server = await new Promise<import('node:http').Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  try {
    const port = (server.address() as AddressInfo).port;
    const res = await fetch(`http://127.0.0.1:${port}/api/sessions`);
    assert.equal(res.status, 503);
    const body = (await res.json()) as { error: string };
    assert.match(body.error, /database is temporarily unavailable/i);
    assert.equal(body.error.includes('topsecret'), false);
    assert.equal(body.error.includes('db.internal'), false);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Scenario #8: Browser refresh / SSE reconnect streams persisted mid-run session snapshot and preserves checkpoints', async () => {
  const tmp = makeTempDir('nexusai-sse-reconnect-');
  const store1 = createSessionStore({ dbPath: tmp.dbPath });

  try {
    const created = await store1.createSession({
      question: 'Evaluate global grid-scale LFP battery cost curves 2026',
      depth: 'standard',
      mode: 'market',
      maxCycles: 2,
    });

    await store1.saveStageCheckpoint({
      sessionId: created.id,
      researchRunId: created.researchRunId,
      executionId: 'exec-plan-1',
      agentId: 'planner',
      cycle: 1,
      status: 'COMPLETED',
      progress: 100,
      currentTask: 'Plan completed',
      startedAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
      durationMs: 120,
      retryCount: 0,
      nextStage: 'research',
      nextAgent: 'research',
      checkpointLabel: 'planner:cycle-1',
      output: {
        objective: 'Analyze LFP cost curves.',
        scopeAndConstraints: '2024-2026 utility storage.',
        subQuestions: ['What is $/kWh capex?'],
        searchQueries: ['LFP BESS cost $/kWh 2026'],
        targetSourceTypes: ['Energy reports'],
        subtasks: [
          {
            id: 'st-1',
            title: 'Collect LFP benchmarks',
            assignedAgent: 'Research Agent',
            rationale: 'Benchmark capex',
          },
        ],
      },
      applySessionArtifact: (s) => {
        s.status = 'RUNNING';
        s.plan = s.agents.planner.output;
      },
    });
    await store1.close();

    // Simulate page refresh / new server instance reading persisted SQLite state
    const store2 = createSessionStore({ dbPath: tmp.dbPath });
    const { app } = createServerApp({
      routerDeps: { store: store2 },
    });

    const server = await new Promise<import('node:http').Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const port = (server.address() as AddressInfo).port;
      const getRes = await fetch(`http://127.0.0.1:${port}/api/sessions/${created.id}`);
      assert.equal(getRes.status, 200);
      const getPayload = (await getRes.json()) as { session: typeof created };
      assert.equal(getPayload.session.agents.planner.status, 'COMPLETED');
      assert.equal(getPayload.session.currentStage, 'research');

      // Connect SSE stream as a refreshed browser client would and read initial snapshot frame
      const controller = new AbortController();
      const streamRes = await fetch(`http://127.0.0.1:${port}/api/sessions/${created.id}/stream`, {
        signal: controller.signal,
      });
      assert.equal(streamRes.status, 200);
      const reader = streamRes.body!.getReader();
      const { value } = await reader.read();
      const chunk = Buffer.from(value || []).toString('utf-8');
      controller.abort();

      assert.match(chunk, /"type":"session_snapshot"/);
      assert.match(chunk, /"planner":\{"agentId":"planner"/);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await store2.close();
    }
  } finally {
    tmp.cleanup();
  }
});

test('State machine explicitly supports PENDING and SKIPPED statuses alongside QUEUED', () => {
  assert.equal(normalizeLegacyAgentStatus('PENDING'), 'PENDING');
  assert.equal(normalizeLegacyAgentStatus('SKIPPED'), 'SKIPPED');
  assert.equal(normalizeLegacyAgentStatus('Skipped'), 'SKIPPED');
  assert.equal(normalizeLegacySessionStatus('PENDING'), 'PENDING');
  assert.equal(normalizeLegacySessionStatus('SKIPPED'), 'SKIPPED');

  assert.equal(canTransitionAgent('PENDING', 'RUNNING'), true);
  assert.equal(canTransitionAgent('QUEUED', 'SKIPPED'), true);
  assert.equal(canTransitionAgent('SKIPPED', 'QUEUED'), true);
  assert.equal(canTransitionSession('PENDING', 'RUNNING'), true);
  assert.equal(canTransitionSession('QUEUED', 'SKIPPED'), true);
});

test('Deprecated Gemini model identifiers are blocked with environment warnings and safe defaults', () => {
  const prevPrimary = process.env.GEMINI_PRIMARY_MODEL;
  const prevFallback = process.env.GEMINI_FALLBACK_MODEL;
  try {
    process.env.GEMINI_PRIMARY_MODEL = 'gemini-2.5-flash';
    process.env.GEMINI_FALLBACK_MODEL = 'gemini-1.5-flash';
    const cfg = getServerConfig();
    assert.equal(cfg.geminiPrimaryModel, 'gemini-4-hydrogen');
    assert.equal(cfg.geminiFallbackModel, 'gemini-3.1-flash-lite');
    assert.ok(cfg.environmentWarnings.some((w) => w.includes('GEMINI_PRIMARY_MODEL')));
    assert.ok(cfg.environmentWarnings.some((w) => w.includes('GEMINI_FALLBACK_MODEL')));

    process.env.GEMINI_PRIMARY_MODEL = 'gemini-2.0-flash';
    const cfg2 = getServerConfig();
    assert.equal(cfg2.geminiPrimaryModel, 'gemini-4-hydrogen');
  } finally {
    if (prevPrimary === undefined) delete process.env.GEMINI_PRIMARY_MODEL;
    else process.env.GEMINI_PRIMARY_MODEL = prevPrimary;
    if (prevFallback === undefined) delete process.env.GEMINI_FALLBACK_MODEL;
    else process.env.GEMINI_FALLBACK_MODEL = prevFallback;
  }
});

test('HTTP 500/502/503/504 errors trigger bounded exponential backoff with jitter and fallback model switching', async () => {
  const attempts: Array<{ model: string }> = [];
  const retryDelays: number[] = [];

  const res = await generateStructuredJson<{ status: string }>({
    label: 'Verification Agent',
    stage: 'verification',
    thinkingLevel: undefined,
    timeoutMs: 300,
    totalDeadlineMs: 3000,
    maxAttempts: 4,
    baseDelayMs: 20,
    systemInstruction: 'Return JSON',
    prompt: 'Verify',
    responseSchema: { type: 'OBJECT', properties: { status: { type: 'STRING' } } },
    onRetry: (_attempt, _err, delayMs) => retryDelays.push(delayMs),
    generateContentFn: async (req) => {
      attempts.push({ model: String(req.model) });
      if (attempts.length === 1) {
        throw new Error('HTTP 502 Bad Gateway');
      }
      if (attempts.length === 2) {
        throw new Error('HTTP 500 Internal Server Error');
      }
      if (attempts.length === 3) {
        throw new Error('HTTP 504 DEADLINE_EXCEEDED');
      }
      return { text: '{"status":"ok"}' };
    },
  });

  assert.equal(res.status, 'ok');
  assert.equal(attempts.length, 4);
  assert.equal(attempts[1].model, 'gemini-3.1-flash-lite');
  assert.equal(retryDelays.length, 3);
  assert.ok(retryDelays[0] >= 20, 'First retry delay uses baseDelay + jitter');
  assert.ok(retryDelays[1] >= 40, 'Second retry doubles exponentially + jitter');
  assert.ok(retryDelays[2] >= 80, 'Third retry quadruples exponentially + jitter');
});

test('Report Generator explicitly separates Verified facts, Uncertain claims, and Unsupported claims', async () => {
  const report = await runReportAgent({
    question: 'Compare Wi-Fi 7 channel width and regional 6 GHz approval',
    depth: 'quick',
    mode: 'balanced',
    cyclesExecuted: 1,
    plan: {
      objective: 'Audit Wi-Fi 7 channel specs and regional spectrum rules',
      scopeAndConstraints: 'IEEE 802.11be',
      subQuestions: ['What is max channel width?', 'Are all regions harmonized?'],
      searchQueries: ['IEEE 802.11be 320 MHz'],
      targetSourceTypes: ['Standards'],
      questionProfile: {
        category: 'technical',
        complexity: 'simple',
        dimensions: ['channel width', 'spectrum regulation'],
        requiresCurrentSources: false,
        requiresFormalReasoning: false,
        recommendedDepth: 'quick',
        expectedEvidenceTypes: ['IEEE standard', 'regulatory guidance'],
        highImpactDomain: null,
      },
      subtasks: [],
    },
    evidence: {
      queriesExecuted: ['IEEE 802.11be 320 MHz'],
      sources: [
        {
          id: 'src-1',
          index: 1,
          title: 'IEEE 802.11be Spec Overview',
          url: 'https://ieee.org/80211be',
          domain: 'ieee.org',
          publishedDate: '2024-05-01',
          snippet: '320 MHz channel bandwidth',
          queryUsed: 'IEEE 802.11be 320 MHz',
          retrievalStatus: 'retrieved',
          provider: 'tavily',
        },
        {
          id: 'src-2',
          index: 2,
          title: 'Wi-Fi Alliance Wi-Fi 7 Guide',
          url: 'https://wi-fi.org/wifi7',
          domain: 'wi-fi.org',
          publishedDate: '2024-01-15',
          snippet: 'Up to 320 MHz channels in 6 GHz band',
          queryUsed: 'IEEE 802.11be 320 MHz',
          retrievalStatus: 'retrieved',
          provider: 'tavily',
        },
      ],
      extractedFacts: [
        {
          sourceIndex: 1,
          sourceUrl: 'https://ieee.org/80211be',
          sourceTitle: 'IEEE 802.11be Spec Overview',
          category: 'finding',
          fact: 'IEEE 802.11be defines 320 MHz channel bandwidth.',
        },
      ],
      retrievalNotes: 'Retrieved 2 sources.',
    },
    analysis: {
      keyTrendsAndPatterns: ['320 MHz channel adoption across Wi-Fi 7 equipment'],
      importantInsights: ['Wi-Fi 7 supports 320 MHz channels across multiple sources.'],
      crossSourceComparisons: [
        { topic: 'Bandwidth', consensus: '320 MHz', divergences: 'None', sourceIndices: [1, 2] },
      ],
      evidenceVsInterpretation: [],
    },
    verification: {
      claimChecks: [
        {
          claim: 'Wi-Fi 7 supports 320 MHz channels.',
          verdict: 'Verified',
          rationale: 'Corroborated by IEEE and Wi-Fi Alliance.',
          supportingSourceIndices: [1, 2],
          supportingSourceUrls: ['https://ieee.org/80211be', 'https://wi-fi.org/wifi7'],
          verificationProcess: 'Checked against retrieved source evidence.',
        },
        {
          claim: 'Every country permits full 6 GHz upper band usage.',
          verdict: 'Partially Verified',
          rationale: 'Single-source regional note only.',
          supportingSourceIndices: [2],
          supportingSourceUrls: ['https://wi-fi.org/wifi7'],
          verificationProcess: 'Checked against retrieved source evidence.',
        },
        {
          claim: 'Mandatory 60 GHz fallback is part of IEEE 802.11be.',
          verdict: 'Unverifiable',
          rationale: 'No retrieved source supports this claim.',
          supportingSourceIndices: [],
          supportingSourceUrls: [],
          verificationProcess: 'Checked against retrieved source evidence.',
        },
      ],
      contradictoryFindings: [],
      flaggedUnreliableClaims: ['Unverified claim detected.'],
      urlChecks: [],
      traceabilitySummary: 'Audited 3 claims.',
    },
    critic: {
      completenessAssessment: 'Needs Refinement',
      evidenceQualitySummary: 'Core channel spec verified; regional scope incomplete.',
      reasoningGaps: ['Regional spectrum allocation variance'],
      missingInformation: ['Country-by-country 6 GHz upper band tables'],
      improvementSuggestions: ['Query national telecom regulators'],
      needsAdditionalResearch: false,
      followUpQueries: [],
    },
    generateJsonFn: async () =>
      ({
        title: 'Wi-Fi 7 Channel and Spectrum Report',
        executiveSummary: 'Wi-Fi 7 doubles maximum channel width to 320 MHz.',
        methodology: 'Multi-agent review.',
        keyFindings: [
          {
            heading: '320 MHz Channels',
            summary: 'Supported by IEEE 802.11be.',
            supportingEvidence: 'Verified in IEEE and Wi-Fi Alliance docs.',
            citationIndices: [1, 2],
          },
        ],
        supportingEvidenceOverview: 'Primary standards corroborate 320 MHz support.',
        analysisAndInsights: ['Wide channels increase peak PHY throughput.'],
        verificationResultsSummary: '1 Verified, 1 Partially Verified, 1 Unverifiable.',
        limitations: ['Regional allocations vary.'],
        conclusion: '320 MHz is verified; regional upper-band availability remains partial.',
        recommendations: ['Confirm local regulatory approval before deployment.'],
      }) as never,
  });

  assert.match(
    report.verificationResultsSummary,
    /Epistemic Status Breakdown: 1 Verified fact\(s\), 1 Uncertain \/ Partially Verified or Needs Review claim\(s\), 1 Unsupported \/ Unverifiable or Contradicted claim\(s\)\./
  );
  assert.ok((report.uncertainties || []).some((u) => u.includes('[Partially Verified]')));
  assert.ok((report.uncertainties || []).some((u) => u.includes('[Unverifiable]')));
  assert.match(report.markdownReport, /Epistemic Status Breakdown:/);
});

test('Overload (HTTP 503) automatically falls back to GEMINI_FALLBACK_MODEL even when GEMINI_AUTO_RETRY_ATTEMPTS=0', async () => {
  const prevAutoRetry = process.env.GEMINI_AUTO_RETRY_ATTEMPTS;
  try {
    process.env.GEMINI_AUTO_RETRY_ATTEMPTS = '0';
    const modelsTried: string[] = [];
    const res = await generateStructuredJson<{ ok: boolean }>({
      label: 'Planner Agent',
      stage: 'planner',
      timeoutMs: 300,
      totalDeadlineMs: 1500,
      baseDelayMs: 10,
      systemInstruction: 'Return JSON',
      prompt: 'Plan',
      responseSchema: { type: 'OBJECT', properties: { ok: { type: 'BOOLEAN' } } },
      generateContentFn: async (req) => {
        modelsTried.push(String(req.model));
        if (modelsTried.length === 1) {
          throw new Error('503 UNAVAILABLE high demand');
        }
        return { text: '{"ok":true}' };
      },
    });
    assert.equal(res.ok, true);
    assert.deepEqual(modelsTried, ['gemini-4-hydrogen', 'gemini-3.1-flash-lite']);
  } finally {
    if (prevAutoRetry === undefined) delete process.env.GEMINI_AUTO_RETRY_ATTEMPTS;
    else process.env.GEMINI_AUTO_RETRY_ATTEMPTS = prevAutoRetry;
  }
});

test('Report Generator assigns High/Moderate/Low confidence indicators, enforces legal/financial disclaimers, and Critic audits hallucinations', async () => {
  const { runCriticAgent } = await import('../agents/criticAgent.ts');
  const { classifyResearchQuestion } = await import('../orchestration/researchContext.ts');

  let capturedCriticSys = '';
  const basePlan = {
    objective: 'Assess tax compliance rules.',
    scopeAndConstraints: '2026 statutory tax rules.',
    subQuestions: ['What are quarterly estimated tax deadlines?'],
    searchQueries: ['quarterly estimated tax deadlines IRS'],
    targetSourceTypes: ['Official guidance'],
    questionProfile: classifyResearchQuestion(
      'What are my legal obligations and tax penalty exposure for late filings?',
      'standard',
      'balanced'
    ),
    subtasks: [],
  };

  const baseEvidence = {
    queriesExecuted: ['quarterly estimated tax deadlines IRS'],
    sources: [
      {
        id: 'src-1',
        index: 1,
        title: 'IRS Estimated Tax Guidance',
        url: 'https://irs.gov/estimated-tax',
        domain: 'irs.gov',
        publishedDate: '2026-01-10',
        snippet: 'Quarterly payment deadlines apply.',
        queryUsed: 'quarterly estimated tax deadlines IRS',
        retrievalStatus: 'retrieved' as const,
        provider: 'tavily' as const,
      },
      {
        id: 'src-2',
        index: 2,
        title: 'Treasury Circular Overview',
        url: 'https://treasury.gov/circular',
        domain: 'treasury.gov',
        publishedDate: '2026-01-12',
        snippet: 'Confirms statutory penalty safe harbors.',
        queryUsed: 'quarterly estimated tax deadlines IRS',
        retrievalStatus: 'retrieved' as const,
        provider: 'tavily' as const,
      },
    ],
    extractedFacts: [
      {
        sourceIndex: 1,
        sourceUrl: 'https://irs.gov/estimated-tax',
        sourceTitle: 'IRS Estimated Tax Guidance',
        category: 'policy' as const,
        fact: 'Quarterly payment deadlines apply.',
      },
    ],
    retrievalNotes: 'Retrieved 2 official sources.',
  };

  const baseAnalysis = {
    keyTrendsAndPatterns: ['Statutory deadlines enforced quarterly.'],
    importantInsights: ['IRS and Treasury confirm quarterly safe-harbor thresholds.'],
    crossSourceComparisons: [
      { topic: 'Deadlines', consensus: 'Quarterly', divergences: 'None', sourceIndices: [1, 2] },
    ],
    evidenceVsInterpretation: [],
  };

  const verifiedOnly = {
    claimChecks: [
      {
        claim: 'Quarterly estimated tax deadlines apply.',
        verdict: 'Verified' as const,
        rationale: 'Confirmed across IRS and Treasury.',
        supportingSourceIndices: [1, 2],
        supportingSourceUrls: ['https://irs.gov/estimated-tax', 'https://treasury.gov/circular'],
        verificationProcess: 'Verified across independent official domains.',
      },
    ],
    contradictoryFindings: [],
    flaggedUnreliableClaims: [],
    urlChecks: [],
    traceabilitySummary: '1 Verified.',
  };

  const criticOut = await runCriticAgent({
    question: 'What are my legal obligations and tax penalty exposure for late filings?',
    depth: 'standard',
    currentCycle: 1,
    maxCycles: 2,
    plan: basePlan,
    evidence: baseEvidence,
    analysis: baseAnalysis,
    verification: verifiedOnly,
    generateJsonFn: (async (req: { systemInstruction: string }) => {
      capturedCriticSys = req.systemInstruction;
      return {
        completenessAssessment: 'Sufficient',
        evidenceQualitySummary: 'Verified across official domains.',
        unansweredSubQuestions: [],
        criticalInconsistencies: [],
        reasoningGaps: [],
        missingInformation: [],
        needsAdditionalResearch: false,
        followUpQueries: [],
        improvementSuggestions: [],
      };
    }) as never,
  });

  assert.match(capturedCriticSys, /hallucinations/i);
  assert.match(capturedCriticSys, /reasoning quality/i);

  const highConfLegalReport = await runReportAgent({
    question: 'What are my legal obligations and tax penalty exposure for late filings?',
    depth: 'standard',
    mode: 'balanced',
    cyclesExecuted: 1,
    plan: basePlan,
    evidence: baseEvidence,
    analysis: baseAnalysis,
    verification: verifiedOnly,
    critic: criticOut,
    generateJsonFn: async () =>
      ({
        title: 'Estimated Tax Compliance Summary',
        executiveSummary: 'Summarizes statutory deadlines.',
        methodology: 'Multi-agent synthesis.',
        keyFindings: [
          {
            heading: 'Quarterly Deadlines',
            summary: 'Deadlines apply quarterly.',
            supportingEvidence: 'IRS & Treasury [#1, #2].',
            citationIndices: [1, 2],
          },
        ],
        technicalAnalysis: 'Safe harbor criteria.',
        comparativeAnalysis: 'Consistent across official sources.',
        supportingEvidenceOverview: 'Grounded in IRS and Treasury.',
        contradictoryFindings: [],
        uncertainties: [],
        analysisAndInsights: ['Statutory rules depend on jurisdiction.'],
        verificationResultsSummary: '1 claim verified.',
        limitations: [],
        researchGaps: [],
        criticalAssessment: 'Sound primary coverage.',
        conclusion: 'Verify current statutory filings.',
        recommendations: ['Consult counsel or CPA.'],
      }) as never,
  });

  assert.equal(highConfLegalReport.confidenceLevel, 'High');
  assert.match(highConfLegalReport.verificationResultsSummary, /Overall Confidence: High/);
  assert.match(highConfLegalReport.markdownReport, /\*\*Confidence:\*\* High/);
  assert.ok(
    highConfLegalReport.limitations.some((l) => /not legal advice/i.test(l)),
    'Legal high-impact reports must include non-legal-advice caveat'
  );
});

test('/api/health returns complete non-secret SystemHealthStatus fields', async () => {
  const tmp = makeTempDir('nexusai-health-contract-');
  const store = createSessionStore({ dbPath: tmp.dbPath });
  const { app, apiRateLimiter } = createServerApp({
    routerDeps: { store },
  });
  const server = await new Promise<import('node:http').Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const port = (server.address() as AddressInfo).port;
    const res = await fetch(`http://127.0.0.1:${port}/api/health`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(typeof body.geminiConfigured, 'boolean');
    assert.equal(typeof body.tavilyConfigured, 'boolean');
    assert.equal(typeof body.geminiPrimaryModel, 'string');
    assert.ok('geminiFallbackModel' in body);
    assert.equal(typeof body.autoRetryAttempts, 'number');
    assert.equal(typeof body.persistenceBackend, 'string');
  } finally {
    apiRateLimiter.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await store.close();
    tmp.cleanup();
  }
});
