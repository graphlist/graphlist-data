/** Shared HTTP settings for the Validation_Run tools. */

/** Identifies the checker to site owners and to Wikimedia (whose API policy requires it). */
export const USER_AGENT = 'Graphlist-LinkChecker/1.0 (+https://graphlist.net/methodology)';

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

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
