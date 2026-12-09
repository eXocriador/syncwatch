/**
 * Attempt counters, kept in the memory of the process.
 *
 * In-process and therefore per-instance: correct while the app is a single
 * Node container, and one of the things that moves to Redis when it stops
 * being one. Deliberately not a table — a durable record of who failed to sign
 * in, and when, is a log this product has no reason to keep.
 */
export type Throttle = { blocked: boolean; retryInSec: number };

type Bucket = { count: number; resetAt: number };

export function createAttemptLimiter(limit: number, windowMs: number) {
  const buckets = new Map<string, Bucket>();

  // Buckets are only ever reached by key, so an expired one whose key is never
  // used again would sit in the map forever — and under a spray from many
  // addresses that map is attacker-controlled growth. Sweeping on each write
  // bounds it to the keys seen within one window.
  function sweep(now: number) {
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt <= now) buckets.delete(key);
    }
  }

  return {
    state(key: string): Throttle {
      const now = Date.now();
      const bucket = buckets.get(key);
      if (!bucket || now > bucket.resetAt) return { blocked: false, retryInSec: 0 };
      if (bucket.count < limit) return { blocked: false, retryInSec: 0 };
      return { blocked: true, retryInSec: Math.ceil((bucket.resetAt - now) / 1000) };
    },

    /** Count one attempt against `key`. What counts as an attempt is the
     *  caller's business: a failed sign-in, or every sign-up regardless of
     *  outcome. */
    note(key: string) {
      const now = Date.now();
      sweep(now);
      const bucket = buckets.get(key);
      if (!bucket || now > bucket.resetAt) {
        buckets.set(key, { count: 1, resetAt: now + windowMs });
        return;
      }
      bucket.count += 1;
    },

    clear(key: string) {
      buckets.delete(key);
    },
  };
}
