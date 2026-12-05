import type { Request, Response } from 'express';
import { createServerApp } from '../server.ts';
import { getServerConfig } from '../server/config/env.ts';

let initializedApp: ReturnType<typeof createServerApp>['app'] | null = null;
let warnedOnce = false;

function getApp() {
  if (!warnedOnce) {
    warnedOnce = true;
    const { environmentWarnings } = getServerConfig();
    for (const warning of environmentWarnings) {
      console.warn(`[NexusAI vercel env] ${warning}`);
    }
  }
  if (!initializedApp) {
    initializedApp = createServerApp().app;
  }
  return initializedApp;
}

export default function handler(req: Request, res: Response) {
  try {
    // Ensure Vercel rewrite destinations consistently preserve /api/* routing for Express
    if (typeof req.url === 'string' && !req.url.startsWith('/api')) {
      req.url = `/api${req.url.startsWith('/') ? req.url : `/${req.url}`}`;
    }
    const app = getApp();
    return app(req, res);
  } catch (err) {
    console.error('[NexusAI vercel handler fatal]', err);
    if (!res.headersSent) {
      res.status(500).json({
        error: 'Serverless API failed to initialize. Verify server environment configuration.',
      });
    }
    return undefined;
  }
}
