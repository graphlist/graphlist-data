/** Shared HTTP settings for the Validation_Run tools. */

/** Identifies the checker to site owners and to Wikimedia (whose API policy requires it). */
export const USER_AGENT = 'Graphlist-LinkChecker/1.0 (+https://graphlist.net/methodology)';

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Longest wait a Retry-After header may ask for before we give up waiting. */
export const MAX_RETRY_AFTER_MS = 120_000;

/**
 * How long a 429 or 503 response asks us to wait: its Retry-After header
 * (seconds or an HTTP date), capped at MAX_RETRY_AFTER_MS; `fallbackMs` when absent.
 */
export function retryAfterMs(headers: Headers, fallbackMs: number, now = Date.now()): number {
  const v = headers.get('retry-after')?.trim();
  if (!v) return fallbackMs;
  const secs = Number(v);
  const ms = Number.isFinite(secs) ? secs * 1000 : Date.parse(v) - now;
  return Number.isFinite(ms) ? Math.min(Math.max(ms, 0), MAX_RETRY_AFTER_MS) : fallbackMs;
}

export type RetryOptions = { retries?: number; baseDelayMs?: number; wait?: (ms: number) => Promise<void> };

/**
 * fetch that waits and tries again when the server says it is busy (429, 503),
 * as Wikimedia asks of API clients: the Retry-After wait, else 5 s, 10 s, 20 s, 40 s.
 * `init` is a function so every attempt gets a fresh timeout signal.
 */
export async function fetchRetrying(fetchFn: Fetch, url: string, init: () => RequestInit, opts: RetryOptions = {}): Promise<Response> {
  const retries = opts.retries ?? 4;
  const base = opts.baseDelayMs ?? 5_000;
  const wait = opts.wait ?? sleep;
  for (let attempt = 0; ; attempt++) {
    const res = await fetchFn(url, init());
    if ((res.status !== 429 && res.status !== 503) || attempt >= retries) return res;
    void res.body?.cancel().catch(() => undefined);
    await wait(retryAfterMs(res.headers, base * 2 ** attempt));
  }
}

/** Runs `tasks` with at most `limit` in flight overall and at most 1 per key (host). */
export async function runLimited<T>(items: { key: string; run: () => Promise<T> }[], limit: number): Promise<T[]> {
  const results = new Array<T>(items.length);
  const busyKeys = new Set<string>();
  const pending = items.map((item, index) => ({ ...item, index }));
  let active = 0;

  return new Promise((resolve, reject) => {
    const pump = () => {
      if (pending.length === 0 && active === 0) return resolve(results);
      for (let i = 0; i < pending.length && active < limit; ) {
        const job = pending[i]!;
        if (busyKeys.has(job.key)) { i++; continue; }
        pending.splice(i, 1);
        busyKeys.add(job.key);
        active++;
        job.run().then((r) => { results[job.index] = r; }, reject).finally(() => {
          busyKeys.delete(job.key);
          active--;
          pump();
        });
      }
    };
    pump();
  });
}
