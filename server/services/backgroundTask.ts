import { waitUntil } from '@vercel/functions';

/**
 * Registers long-running asynchronous orchestration promises with Vercel's waitUntil
 * lifecycle when executing in serverless functions, while remaining a safe no-op locally.
 */
export function scheduleBackgroundTask<T>(promise: Promise<T>): void {
  try {
    waitUntil(promise);
  } catch {
    // Safe fallback outside Vercel RequestContext
  }
}
