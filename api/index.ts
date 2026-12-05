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
  const app = getApp();
  return app(req, res);
}
