/**
 * Link_Checker (Req 11.11–11.16). Every finding is a warning: other people's
 * websites go down, and that must never block publishing.
 *
 * Classification (design: "Validation_Run tools"):
 *   2xx                    ok (not reported)
 *   301, 308               moved (+ target)
 *   302, 303, 307          followed up to 5 hops; the final response is classified
 *   401, 403               manual-check (sites that refuse automated visitors)
 *   429                    waited out (Retry-After, else 30 s doubling) up to 3 times, then manual-check
 *   404, 410               broken
 *   5xx after one retry    broken
 *   no answer in 10 s after one retry   unreachable
 */
import type { Quad } from 'n3';
import { USER_AGENT, retryAfterMs, runLimited, type Fetch } from './http.ts';

export type LinkKind = 'broken' | 'unreachable' | 'manual-check' | 'moved';

export type LinkFinding = {
  kind: LinkKind;
  severity: 'warning';
  source: string;
  /** Citations that use this source. */
  citations: string[];
  status?: number;
  target?: string;
  message: string;
};

export type LinkCheckOptions = {
  fetch?: Fetch; timeoutMs?: number; concurrency?: number; retryDelayMs?: number;
  /** Waits on HTTP 429 before classifying (default 3), and the wait without a Retry-After header (default 30 s, doubling). */
  rateLimitRetries?: number; rateLimitDelayMs?: number;
  /** Pause after each request to a Wikimedia host (default 250 ms), so a long run is not throttled. */
  wikimediaGapMs?: number;
  /**
   * Per-host memory across one run: a host still answering 429 after the waits for
   * GIVE_UP_AFTER links in a row is not waited for again in that run.
   */
  hosts?: Map<string, HostState>;
};

export type HostState = { limitedInARow: number; gaveUp: boolean };
/** Consecutive links still rate-limited after waiting before a host's waits stop for the run. */
export const GIVE_UP_AFTER = 3;
const WIKIMEDIA = /(^|\.)(wikipedia|wikimedia|wikidata)\.org$/;

type Probe = { status?: number; location?: string; retryAfter?: Headers; timedOut?: boolean; error?: string };

const TEMPORARY_REDIRECT = new Set([302, 303, 307]);
const PERMANENT_REDIRECT = new Set([301, 308]);

async function probe(fetchFn: Fetch, url: string, method: 'HEAD' | 'GET', timeoutMs: number): Promise<Probe> {
  try {
    const res = await fetchFn(url, {
      method,
      redirect: 'manual',
      headers: { 'user-agent': USER_AGENT, accept: 'text/html,application/xhtml+xml,*/*;q=0.8' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    // Discard the body without waiting: a stalled stream must never hang the run.
    void res.body?.cancel().catch(() => undefined);
    return { status: res.status, retryAfter: res.headers, ...(res.headers.get('location') ? { location: res.headers.get('location')! } : {}) };
  } catch (e) {
    const name = (e as Error).name;
    return name === 'TimeoutError' || name === 'AbortError' ? { timedOut: true } : { error: (e as Error).message };
  }
}

/** HEAD first; GET when the server rejects HEAD (405, 403, 501). */
async function request(fetchFn: Fetch, url: string, timeoutMs: number): Promise<Probe> {
  const head = await probe(fetchFn, url, 'HEAD', timeoutMs);
  if (head.status === 405 || head.status === 403 || head.status === 501) return probe(fetchFn, url, 'GET', timeoutMs);
  return head;
}

export async function checkUrl(url: string, opts: LinkCheckOptions = {}): Promise<Omit<LinkFinding, 'citations' | 'severity' | 'source'> | null> {
  const fetchFn = opts.fetch ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  let current = url;
  for (let hop = 0; hop <= 5; hop++) {
    let r = await request(fetchFn, current, timeoutMs);
    if (r.timedOut || r.error || (r.status !== undefined && r.status >= 500)) {
      await sleep(opts.retryDelayMs ?? 1000);
      r = await request(fetchFn, current, timeoutMs); // one retry (Req 11.12, 11.13)
    }
    // "Too many requests": wait as asked (Retry-After), then try again, before calling it a manual check.
    // A host that kept refusing after waiting is not waited for again in this run.
    const host = opts.hosts ? (opts.hosts.get(new URL(current).host) ?? opts.hosts.set(new URL(current).host, { limitedInARow: 0, gaveUp: false }).get(new URL(current).host)!) : undefined;
    for (let wait = 0; r.status === 429 && !host?.gaveUp && wait < (opts.rateLimitRetries ?? 3); wait++) {
      await sleep(retryAfterMs(r.retryAfter ?? new Headers(), (opts.rateLimitDelayMs ?? 30_000) * 2 ** wait));
      r = await request(fetchFn, current, timeoutMs);
    }
    if (host && r.status !== undefined) {
      if (r.status === 429) { host.limitedInARow++; if (host.limitedInARow >= GIVE_UP_AFTER) host.gaveUp = true; }
      else host.limitedInARow = 0;
    }
    if (r.timedOut || r.error) return { kind: 'unreachable', message: r.timedOut ? `No response within ${timeoutMs / 1000} s (after one retry).` : `Request failed: ${r.error} (after one retry).` };
    const status = r.status!;
    if (status >= 200 && status < 300) return null;
    if (PERMANENT_REDIRECT.has(status)) {
      const target = r.location ? new URL(r.location, current).href : undefined;
      return { kind: 'moved', status, ...(target ? { target } : {}), message: `Source moved permanently${target ? ` to ${target}` : ''}; update the link.` };
    }
    if (TEMPORARY_REDIRECT.has(status) && r.location) {
      current = new URL(r.location, current).href;
      continue;
    }
    if (status === 429) {
      return { kind: 'manual-check', status, message: 'The site limited our requests (429) even after waiting; usually temporary. Open it in a browser to confirm.' };
    }
    if (status === 401 || status === 403) {
      return { kind: 'manual-check', status, message: `The site answered ${status}; it may block automated checks. Open it in a browser to confirm.` };
    }
    if (status === 404 || status === 410) return { kind: 'broken', status, message: `Source not found (${status}).` };
    if (status >= 500) return { kind: 'broken', status, message: `Server error ${status} (after one retry).` };
    return { kind: 'manual-check', status, message: `Unexpected status ${status}; check manually.` };
  }
  return { kind: 'manual-check', message: 'More than 5 redirects; check manually.' };
}

/** Distinct Source IRIs with the Citations that use them. */
export function sourcesOf(quads: Quad[], vocabularyNamespace: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const q of quads) {
    if (q.predicate.value !== vocabularyNamespace + 'source' || q.object.termType !== 'NamedNode') continue;
    out.set(q.object.value, [...(out.get(q.object.value) ?? []), q.subject.value].sort());
  }
  return new Map([...out].sort(([a], [b]) => (a < b ? -1 : 1)));
}

/**
 * Checks every distinct Source IRI: 4 in flight at most, 1 per host (Req 11.11),
 * with a short pause between requests to Wikimedia hosts and one per-host
 * rate-limit memory for the whole run.
 */
export async function checkSources(quads: Quad[], vocabularyNamespace: string, opts: LinkCheckOptions = {}): Promise<LinkFinding[]> {
  const sources = [...sourcesOf(quads, vocabularyNamespace)];
  const run = { ...opts, hosts: opts.hosts ?? new Map<string, HostState>() };
  const gap = opts.wikimediaGapMs ?? 250;
  const results = await runLimited(sources.map(([source, citations]) => ({
    key: new URL(source).host,
    run: async () => {
      const r = await checkUrl(source, run);
      if (gap > 0 && WIKIMEDIA.test(new URL(source).host)) await new Promise((res) => setTimeout(res, gap));
      return r ? ({ ...r, severity: 'warning', source, citations } satisfies LinkFinding) : null;
    },
  })), opts.concurrency ?? 4);
  return results.filter((r): r is LinkFinding => r !== null);
}
