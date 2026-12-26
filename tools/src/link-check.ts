/**
 * Link_Checker (Req 11.11–11.16). Every finding is a warning: other people's
 * websites go down, and that must never block publishing.
 *
 * Classification (design: "Validation_Run tools"):
 *   2xx                    ok (not reported)
 *   301, 308               moved (+ target)
 *   302, 303, 307          followed up to 5 hops; the final response is classified
 *   401, 403, 429          manual-check (sites that refuse automated visitors)
 *   404, 410               broken
 *   5xx after one retry    broken
 *   no answer in 10 s after one retry   unreachable
 */
import type { Quad } from 'n3';
import { USER_AGENT, runLimited, type Fetch } from './http.ts';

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

export type LinkCheckOptions = { fetch?: Fetch; timeoutMs?: number; concurrency?: number; retryDelayMs?: number };

type Probe = { status?: number; location?: string; timedOut?: boolean; error?: string };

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
    return { status: res.status, ...(res.headers.get('location') ? { location: res.headers.get('location')! } : {}) };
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
    if (status === 401 || status === 403 || status === 429) {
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

/** Checks every distinct Source IRI: 4 in flight at most, 1 per host (Req 11.11). */
export async function checkSources(quads: Quad[], vocabularyNamespace: string, opts: LinkCheckOptions = {}): Promise<LinkFinding[]> {
  const sources = [...sourcesOf(quads, vocabularyNamespace)];
  const results = await runLimited(sources.map(([source, citations]) => ({
    key: new URL(source).host,
    run: async () => {
      const r = await checkUrl(source, opts);
      return r ? ({ ...r, severity: 'warning', source, citations } satisfies LinkFinding) : null;
    },
  })), opts.concurrency ?? 4);
  return results.filter((r): r is LinkFinding => r !== null);
}
