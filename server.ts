import express, {
  type Express,
  type NextFunction,
  type Request,
  type Response,
} from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { getServerConfig } from './server/config/env.ts';
import {
  createRateLimiter,
  createResearchRouter,
  type RateLimiterInstance,
  type ResearchRouterDeps,
} from './server/api/researchRoutes.ts';
import { orchestrator } from './server/orchestration/orchestrator.ts';
import { redactDatabaseError, sessionStore } from './server/services/sessionStore.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function normalizeOrigin(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.origin.toLowerCase();
  } catch {
    return null;
  }
}

export function isAllowedCorsOrigin(
  requestOrigin: string,
  req: Pick<Request, 'protocol' | 'get'>,
  appUrl?: string
): boolean {
  const normalizedOrigin = normalizeOrigin(requestOrigin);
  if (!normalizedOrigin) return false;

  const configuredOrigin =
    appUrl && appUrl !== 'MY_APP_URL' ? normalizeOrigin(appUrl) : null;
  if (configuredOrigin && normalizedOrigin === configuredOrigin) {
    return true;
  }

  const forwardedHost = req.get('x-forwarded-host')?.split(',')[0]?.trim();
  const hostHeader = forwardedHost || req.get('host')?.trim();
  const forwardedProto = req.get('x-forwarded-proto')?.split(',')[0]?.trim();
  const proto = forwardedProto || req.protocol || 'http';

  if (hostHeader) {
    const sameOrigin = normalizeOrigin(`${proto}://${hostHeader}`);
    if (sameOrigin && normalizedOrigin === sameOrigin) {
      return true;
    }
  }

  const vercelOrigins = [
    process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : undefined,
    process.env.VERCEL_BRANCH_URL ? `https://${process.env.VERCEL_BRANCH_URL}` : undefined,
    process.env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
      : undefined,
  ]
    .map((candidate) => normalizeOrigin(candidate))
    .filter((candidate): candidate is string => Boolean(candidate));

  if (vercelOrigins.includes(normalizedOrigin)) {
    return true;
  }

  if (process.env.NODE_ENV !== 'production') {
    if (
      normalizedOrigin === 'http://localhost:3000' ||
      normalizedOrigin === 'http://127.0.0.1:3000'
    ) {
      return true;
    }
  }

  return false;
}

export interface CreateServerAppOptions {
  apiRateLimiter?: RateLimiterInstance;
  routerDeps?: ResearchRouterDeps;
  appUrl?: string;
}

export function createServerApp(options: CreateServerAppOptions = {}): {
  app: Express;
  apiRateLimiter: RateLimiterInstance;
} {
  const app = express();
  const appUrl = options.appUrl ?? process.env.APP_URL;

  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Baseline HTTP security headers (iframe-compatible for preview environments)
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-DNS-Prefetch-Control', 'off');
    res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
    res.setHeader('Permissions-Policy', 'microphone=(self), camera=(), geolocation=()');

    const forwardedProto = req.get('x-forwarded-proto')?.split(',')[0]?.trim();
    if (req.secure || forwardedProto === 'https') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });

  app.use(express.json({ limit: '1mb' }));

  // Safe non-wildcard CORS policy & API response hardening
  const apiRateLimiter =
    options.apiRateLimiter ??
    createRateLimiter({
      windowMs: 60 * 1000,
      maxRequests: 120,
      cleanupIntervalMs: 60 * 1000,
      errorMessage: 'Too many API requests from this client. Please slow down and try again.',
    });

  app.use('/api', (req, res, next) => {
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    if (!req.path.endsWith('/stream')) {
      res.setHeader('Cache-Control', 'no-store');
    }

    const origin = req.get('origin');
    if (origin) {
      if (!isAllowedCorsOrigin(origin, req, appUrl)) {
        res.status(403).json({ error: 'Origin not allowed by CORS policy.' });
        return;
      }
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Idempotency-Key');

      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    }

    next();
  });

  app.use('/api', apiRateLimiter.middleware);
  app.use('/api', createResearchRouter(options.routerDeps));
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Global JSON error fallback (catches malformed JSON body / payload size errors)
  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    if (err instanceof SyntaxError && 'body' in err) {
      res.status(400).json({ error: 'Malformed JSON request payload.' });
      return;
    }
    const status =
      err && typeof err === 'object' && 'status' in err
        ? Number((err as { status: unknown }).status)
        : 500;
    const safeStatus = Number.isInteger(status) && status >= 400 && status < 600 ? status : 500;
    if (req.path.startsWith('/api')) {
      res.status(safeStatus).json({
        error:
          safeStatus < 500 && err instanceof Error
            ? err.message
            : 'Internal server error.',
      });
      return;
    }
    res.status(safeStatus).send('Internal server error');
  });

  return { app, apiRateLimiter };
}

async function startServer() {
  const { port, environmentWarnings } = getServerConfig();
  for (const warning of environmentWarnings) {
    console.warn(`[NexusAI env] ${warning}`);
  }

  const recovered = await orchestrator.initializeAndRecover();
  if (recovered.length > 0) {
    console.log(
      `NexusAI recovery: queued ${recovered.length} interrupted session(s) from durable checkpoints.`
    );
  }

  const { app } = createServerApp();

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(
      `NexusAI server running at http://0.0.0.0:${port} (persistence: ${sessionStore.backend})`
    );
  });
}

const isMainEntry =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === __filename;

if (isMainEntry) {
  startServer().catch((err) => {
    console.error('Failed to start NexusAI server:', redactDatabaseError(err));
    process.exit(1);
  });
}

