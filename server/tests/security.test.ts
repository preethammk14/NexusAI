import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Request, Response } from 'express';
import {
  checkSourceUrlsAccessibility,
  isPrivateOrReservedIp,
  isSafePublicHttpUrl,
  validateAndResolvePublicUrl,
  type DnsLookupFn,
} from '../research/webSearch.ts';
import { createRateLimiter } from '../api/researchRoutes.ts';
import { createSessionStore } from '../services/sessionStore.ts';
import { createServerApp } from '../../server.ts';
import type { SourceDocument } from '../../src/types/research.ts';

function makeSource(index: number, url: string): SourceDocument {
  return {
    id: `src-${index}`,
    index,
    title: `Source ${index}`,
    url,
    domain: 'example.org',
    publisher: 'Example',
    publishedDate: '2026-01-01',
    snippet: 'Test snippet',
    queryUsed: 'test query',
    retrievalStatus: 'retrieved',
    provider: 'tavily',
  };
}

function makeTempSqliteStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexusai-sec-test-'));
  const dbPath = path.join(dir, 'security-test.db');
  const store = createSessionStore({ dbPath });
  return {
    store,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

async function startTestServer(options: {
  maxApiRequests?: number;
  maxCreateRequests?: number;
  requestTimeoutMs?: number;
  overrideListAllError?: boolean;
  overrideListAllDelayMs?: number;
} = {}) {
  const { store, cleanup: cleanupDb } = makeTempSqliteStore();

  if (options.overrideListAllError) {
    store.listAll = async () => {
      throw new Error('Sensitive DB stack detail should never reach HTTP client');
    };
  } else if (options.overrideListAllDelayMs) {
    const delayMs = options.overrideListAllDelayMs;
    store.listAll = async () => {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      return [];
    };
  }

  const apiRateLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: options.maxApiRequests ?? 100,
    cleanupIntervalMs: 60_000,
  });

  const mutationRateLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: options.maxCreateRequests ?? 50,
    cleanupIntervalMs: 60_000,
  });

  const fakeOrch = {
    startSession: async () => {},
    resumeSession: async (id: string) => store.getById(id),
    retrySession: async (id: string) => store.getById(id),
    cancelSession: async (id: string) => store.getById(id),
    runApprovedFollowUpCycle: async () => {},
    subscribe: () => () => {},
  };

  const { app } = createServerApp({
    apiRateLimiter,
    appUrl: 'https://nexus.example.org',
    routerDeps: {
      store,
      orch: fakeOrch,
      mutationRateLimiter,
      requestTimeoutMs: options.requestTimeoutMs ?? 5000,
    },
  });

  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    store,
    close: async () => {
      apiRateLimiter.stop();
      mutationRateLimiter.stop();
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      cleanupDb();
    },
  };
}

test('URL guard blocks localhost and internal hostnames', () => {
  const blocked = [
    'http://localhost/admin',
    'http://localhost:3000/api/health',
    'https://sub.localhost/secret',
    'http://localhost.localdomain/',
    'http://ip6-localhost/',
    'http://printer.local/status',
    'http://api.internal/v1',
    'http://metadata.google.internal/computeMetadata/v1/',
    'http://host.docker.internal:8080/',
  ];
  for (const url of blocked) {
    assert.equal(isSafePublicHttpUrl(url), false, `Expected localhost/internal URL to be blocked: ${url}`);
  }
});

test('URL guard blocks private, loopback, link-local, and reserved IPv4 addresses', () => {
  const blocked = [
    'http://127.0.0.1/',
    'http://127.0.1.1:8080/',
    'http://10.0.0.1/internal',
    'http://172.16.0.1/metrics',
    'http://172.31.255.254/metrics',
    'http://192.168.1.1/',
    'http://169.254.169.254/latest/meta-data/',
    'http://100.64.0.1/',
    'http://0.0.0.0:3000/',
    'http://192.0.2.1/',
    'http://224.0.0.1/',
    'http://255.255.255.255/',
  ];
  for (const url of blocked) {
    assert.equal(isSafePublicHttpUrl(url), false, `Expected private/reserved IPv4 URL to be blocked: ${url}`);
  }

  assert.equal(isPrivateOrReservedIp('172.15.255.254'), false);
  assert.equal(isPrivateOrReservedIp('172.32.0.1'), false);
  assert.equal(isPrivateOrReservedIp('100.128.0.1'), false);
  assert.equal(isSafePublicHttpUrl('https://172.66.157.237/doc'), true);
});

test('URL guard blocks private, loopback, link-local, and mapped IPv6 addresses', () => {
  const blocked = [
    'http://[::1]/',
    'http://[::1]:3000/api',
    'http://[::]/',
    'http://[fe80::1]/',
    'http://[fc00::1]/',
    'http://[fd12:3456:789a::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://[::ffff:169.254.169.254]/',
    'http://[::ffff:10.0.0.1]/',
    'http://[2002:7f00:0001::1]/',
    'http://[2001:db8::1]/',
    'http://[ff02::1]/',
  ];
  for (const url of blocked) {
    assert.equal(isSafePublicHttpUrl(url), false, `Expected non-public IPv6 URL to be blocked: ${url}`);
  }

  assert.equal(isPrivateOrReservedIp('2606:4700:4700::1111'), false);
  assert.equal(isSafePublicHttpUrl('https://[2606:4700:4700::1111]/'), true);
});

test('URL guard blocks unsafe schemes and embedded credentials', () => {
  const blocked = [
    'javascript:alert(1)',
    'JAVASCRIPT:alert(document.cookie)',
    'data:text/html,<script>alert(1)</script>',
    'file:///etc/passwd',
    'ftp://ftp.example.com/archive.tar.gz',
    'gopher://127.0.0.1:6379/_INFO',
    'https://user:pass@example.com/private',
    'https://token@example.com/private',
  ];
  for (const url of blocked) {
    assert.equal(isSafePublicHttpUrl(url), false, `Expected unsafe scheme/credentials URL to be blocked: ${url}`);
  }
});

test('URL guard blocks malformed URLs and numeric/hex host obfuscation', () => {
  const malformed = [
    '',
    '   ',
    'not-a-url',
    'http://[invalid',
    'https://example.com/path\nwith-newline',
    'http://2130706433/',
    'http://0x7f000001/',
    'http://internal-service:8080/health',
  ];
  for (const url of malformed) {
    assert.equal(isSafePublicHttpUrl(url), false, `Expected malformed/obfuscated URL to be blocked: ${url}`);
  }
});

test('URL guard allows valid public HTTP/HTTPS URLs', () => {
  const allowed = [
    'https://nature.com/articles/s41586',
    'https://arxiv.org/abs/2401.00001?fmt=pdf',
    'http://example.org/research/2026',
    'https://en.wikipedia.org/wiki/Solid-state_battery',
  ];
  for (const url of allowed) {
    assert.equal(isSafePublicHttpUrl(url), true, `Expected public URL to be allowed: ${url}`);
  }
});

test('DNS validation rejects NXDOMAIN, empty answers, and private/mixed DNS resolutions before fetching', async () => {
  const failingDns: DnsLookupFn = async () => {
    throw new Error('ENOTFOUND evil.example');
  };
  await assert.rejects(
    () => validateAndResolvePublicUrl('https://evil.example/doc', failingDns),
    /DNS resolution failed/
  );

  const emptyDns: DnsLookupFn = async () => [];
  await assert.rejects(
    () => validateAndResolvePublicUrl('https://empty.example/doc', emptyDns),
    /returned no IP addresses/
  );

  const rebindIpv4Dns: DnsLookupFn = async () => [{ address: '127.0.0.1', family: 4 }];
  await assert.rejects(
    () => validateAndResolvePublicUrl('https://rebind.example/doc', rebindIpv4Dns),
    /private, loopback, link-local, or reserved/
  );

  const mixedDns: DnsLookupFn = async () => [
    { address: '93.184.216.34', family: 4 },
    { address: '169.254.169.254', family: 4 },
  ];
  await assert.rejects(
    () => validateAndResolvePublicUrl('https://dual-dns.example/doc', mixedDns),
    /private, loopback, link-local, or reserved/
  );

  let fetchInvoked = false;
  const spyFetch: typeof fetch = async () => {
    fetchInvoked = true;
    return new Response(null, { status: 200 });
  };
  const results = await checkSourceUrlsAccessibility(
    [makeSource(1, 'https://rebind.example/doc')],
    1500,
    spyFetch,
    { lookupFn: rebindIpv4Dns }
  );
  assert.equal(fetchInvoked, false);
  assert.equal(results[0].accessible, false);
});

test('Redirect guard blocks redirects to private IPs, private DNS targets, and chains over 3 hops', async () => {
  const publicDns: DnsLookupFn = async (host) => {
    if (host === 'rebind-redirect.example') {
      return [{ address: '10.10.0.5', family: 4 }];
    }
    return [{ address: '93.184.216.34', family: 4 }];
  };

  // 1) Redirect to literal loopback IP
  let fetchCalls = 0;
  const redirectToLoopback: typeof fetch = async () => {
    fetchCalls += 1;
    return new Response(null, {
      status: 302,
      headers: { location: 'http://127.0.0.1:8080/internal' },
    });
  };
  const resLoopback = await checkSourceUrlsAccessibility(
    [makeSource(1, 'https://example.org/start')],
    1500,
    redirectToLoopback,
    { lookupFn: publicDns }
  );
  assert.equal(fetchCalls, 1);
  assert.equal(resLoopback[0].accessible, false);

  // 2) Redirect to hostname resolving to private RFC1918 IP
  let privateDnsFetchCalls = 0;
  const redirectToPrivateDns: typeof fetch = async () => {
    privateDnsFetchCalls += 1;
    return new Response(null, {
      status: 301,
      headers: { location: 'https://rebind-redirect.example/secret' },
    });
  };
  const resPrivateDns = await checkSourceUrlsAccessibility(
    [makeSource(2, 'https://example.org/start')],
    1500,
    redirectToPrivateDns,
    { lookupFn: publicDns }
  );
  assert.equal(privateDnsFetchCalls, 1);
  assert.equal(resPrivateDns[0].accessible, false);

  // 3) Redirect chain exceeding 3 hops is blocked
  let hopCalls = 0;
  const infiniteRedirect: typeof fetch = async () => {
    hopCalls += 1;
    return new Response(null, {
      status: 302,
      headers: { location: `https://example.org/hop-${hopCalls}` },
    });
  };
  const resTooManyHops = await checkSourceUrlsAccessibility(
    [makeSource(3, 'https://example.org/hop-0')],
    1500,
    infiniteRedirect,
    { lookupFn: publicDns }
  );
  assert.equal(hopCalls, 4); // initial + 3 hops, then 4th redirect rejected
  assert.equal(resTooManyHops[0].accessible, false);
  assert.match(resTooManyHops[0].note ?? '', /redirect limit/i);

  // 4) Safe 2-hop public redirect succeeds
  let safeHop = 0;
  const safeRedirect: typeof fetch = async () => {
    safeHop += 1;
    if (safeHop <= 2) {
      return new Response(null, {
        status: 302,
        headers: { location: `https://example.org/final-${safeHop}` },
      });
    }
    return new Response(null, { status: 200 });
  };
  const resSafe = await checkSourceUrlsAccessibility(
    [makeSource(4, 'https://example.org/article')],
    1500,
    safeRedirect,
    { lookupFn: publicDns }
  );
  assert.equal(resSafe[0].accessible, true);
  assert.equal(resSafe[0].httpStatus, 200);
});

test('API error handling, validation, security headers, CORS, and duplicate submission protection', async () => {
  const prevGeminiKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'test-gemini-placeholder-key';

  const srv = await startTestServer();
  try {
    // 1) Security headers & no secrets exposed on /api/health
    const healthRes = await fetch(`${srv.baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(healthRes.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    assert.equal(healthRes.headers.get('x-powered-by'), null);
    assert.equal(healthRes.headers.get('cache-control'), 'no-store');
    assert.match(healthRes.headers.get('content-security-policy') || '', /frame-ancestors 'none'/);
    const healthBody = (await healthRes.json()) as Record<string, unknown>;
    assert.equal('geminiApiKey' in healthBody, false);
    assert.equal('GEMINI_API_KEY' in healthBody, false);

    // 2) CORS blocks untrusted Origin, allows configured APP_URL Origin
    const badCorsRes = await fetch(`${srv.baseUrl}/api/health`, {
      headers: { Origin: 'https://evil-attacker.example' },
    });
    assert.equal(badCorsRes.status, 403);
    const badCorsJson = (await badCorsRes.json()) as { error?: string };
    assert.match(badCorsJson.error || '', /CORS/i);

    const okCorsRes = await fetch(`${srv.baseUrl}/api/health`, {
      headers: { Origin: 'https://nexus.example.org' },
    });
    assert.equal(okCorsRes.status, 200);
    assert.equal(okCorsRes.headers.get('access-control-allow-origin'), 'https://nexus.example.org');

    // 3) Malformed JSON returns 400 JSON error cleanly
    const badJsonRes = await fetch(`${srv.baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"question": "broken json',
    });
    assert.equal(badJsonRes.status, 400);
    const badJsonBody = (await badJsonRes.json()) as { error?: string };
    assert.ok(badJsonBody.error);

    // 4) Request validation returns 400 JSON on invalid payload or UUID
    const invalidInputRes = await fetch(`${srv.baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'short', depth: 'standard', mode: 'balanced' }),
    });
    assert.equal(invalidInputRes.status, 400);

    const invalidUuidRes = await fetch(`${srv.baseUrl}/api/sessions/not-a-valid-uuid`);
    assert.equal(invalidUuidRes.status, 400);

    // 5) Duplicate submission protection returns 409 Conflict while active run exists
    const validPayload = {
      question: 'What are the primary challenges in solid-state EV battery manufacturing?',
      depth: 'standard',
      mode: 'balanced',
    };
    const firstCreate = await fetch(`${srv.baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(validPayload),
    });
    assert.equal(firstCreate.status, 201);

    const dupCreate = await fetch(`${srv.baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(validPayload),
    });
    assert.equal(dupCreate.status, 409);
    const dupJson = (await dupCreate.json()) as { error?: string; sessionId?: string };
    assert.ok(dupJson.sessionId);
  } finally {
    await srv.close();
    if (prevGeminiKey === undefined) {
      delete process.env.GEMINI_API_KEY;
    } else {
      process.env.GEMINI_API_KEY = prevGeminiKey;
    }
  }

  // 6) Unhandled async route error returns sanitized 500 JSON without stack leaks
  const errSrv = await startTestServer({ overrideListAllError: true });
  try {
    const errRes = await fetch(`${errSrv.baseUrl}/api/sessions`);
    assert.equal(errRes.status, 500);
    const errBody = (await errRes.json()) as { error?: string };
    assert.equal(errBody.error, 'An unexpected server error occurred while processing the request.');
  } finally {
    await errSrv.close();
  }

  // 7) Slow non-SSE API request hits route timeout cleanly with 504 JSON
  const slowSrv = await startTestServer({
    requestTimeoutMs: 40,
    overrideListAllDelayMs: 120,
  });
  try {
    const timeoutRes = await fetch(`${slowSrv.baseUrl}/api/sessions`);
    assert.equal(timeoutRes.status, 504);
    const timeoutBody = (await timeoutRes.json()) as { error?: string };
    assert.equal(timeoutBody.error, 'API request timed out.');
    await new Promise((resolve) => setTimeout(resolve, 100));
  } finally {
    await slowSrv.close();
  }
});

test('Rate limiter blocks excessive requests with 429 + Retry-After and cleans expired buckets', async () => {
  // Unit test for cleanup() and Retry-After
  const limiter = createRateLimiter({ windowMs: 100, maxRequests: 2, cleanupIntervalMs: 60_000 });
  try {
    const fakeReq = { ip: '198.51.100.42', socket: { remoteAddress: '198.51.100.42' } } as unknown as Request;
    let capturedStatus = 200;
    let capturedRetryAfter = '';
    const fakeRes = {
      setHeader(name: string, val: string) {
        if (name.toLowerCase() === 'retry-after') capturedRetryAfter = val;
      },
      status(code: number) {
        capturedStatus = code;
        return {
          json() {
            return fakeRes;
          },
        };
      },
    } as unknown as Response;

    assert.equal(limiter.check(fakeReq, fakeRes), true);
    assert.equal(limiter.check(fakeReq, fakeRes), true);
    assert.equal(limiter.check(fakeReq, fakeRes), false);
    assert.equal(capturedStatus, 429);
    assert.equal(Number(capturedRetryAfter) >= 1, true);
    assert.equal(limiter.size(), 1);

    await new Promise((resolve) => setTimeout(resolve, 130));
    const cleaned = limiter.cleanup();
    assert.equal(cleaned, 1);
    assert.equal(limiter.size(), 0);
  } finally {
    limiter.stop();
  }

  // Integration test against Express /api rate limiter
  const srv = await startTestServer({ maxApiRequests: 3 });
  try {
    const r1 = await fetch(`${srv.baseUrl}/api/health`);
    const r2 = await fetch(`${srv.baseUrl}/api/health`);
    const r3 = await fetch(`${srv.baseUrl}/api/health`);
    const r4 = await fetch(`${srv.baseUrl}/api/health`);

    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(r3.status, 200);
    assert.equal(r4.status, 429);
    assert.ok(Number(r4.headers.get('retry-after')) >= 1);
    const body = (await r4.json()) as { error?: string };
    assert.ok(body.error);
  } finally {
    await srv.close();
  }
});
