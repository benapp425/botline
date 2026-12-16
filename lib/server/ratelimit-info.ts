import { AsyncLocalStorage } from "node:async_hooks";

/** The rate-limit window that applied to the current request, for response headers. */
export type RateLimitInfo = { limit: number; remaining: number; reset: number };

const store = new AsyncLocalStorage<{ info?: RateLimitInfo }>();

export function withRateLimitInfo<T>(fn: () => Promise<T>): Promise<T> {
  return store.run({}, fn);
}

/**
 * Records one counted window. When a request counts several windows (minute
 * and day), the headers describe the one with the fewest requests left.
 */
export function noteRateLimit(limit: number, count: number, resetSeconds: number): void {
  const slot = store.getStore();
  if (!slot) return;
  const remaining = Math.max(0, limit - count);
  if (!slot.info || remaining < slot.info.remaining) {
    slot.info = { limit, remaining, reset: Math.max(0, resetSeconds) };
  }
}

export function currentRateLimit(): RateLimitInfo | undefined {
  return store.getStore()?.info;
}

export function rateLimitHeaders(info: RateLimitInfo): Record<string, string> {
  return {
    "ratelimit-limit": String(info.limit),
    "ratelimit-remaining": String(info.remaining),
    "ratelimit-reset": String(info.reset),
  };
}
