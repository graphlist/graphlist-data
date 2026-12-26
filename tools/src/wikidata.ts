/**
 * Wikidata checks (Req 7.6–7.8): every linked item exists, was not deleted or
 * merged, and its English label still matches the Entity name. Uses the
 * wbgetentities API in batches of 50, with an identifying User-Agent.
 */
import type { Quad } from 'n3';
import { USER_AGENT, fetchRetrying, type Fetch, type RetryOptions } from './http.ts';

const WD_PREFIX = 'http://www.wikidata.org/entity/';
const SAME_AS = 'http://www.w3.org/2002/07/owl#sameAs';
const NAME = 'https://schema.org/name';
const API = 'https://www.wikidata.org/w/api.php';

export type WikidataFinding = {
  kind: 'wikidata-missing' | 'wikidata-redirected' | 'wikidata-label-mismatch';
  severity: 'warning';
  entity: string;
  wikidata: string;
  redirectTo?: string;
  name?: string;
  wikidataLabel?: string;
  message: string;
};

type ApiEntity = { id?: string; missing?: string; labels?: { en?: { value: string } }; redirects?: { from: string; to: string } };

/** Case-folded, whitespace-normalized comparison form (Req 7.8). */
export function normalizeLabel(s: string): string {
  return s.normalize('NFKC').toLocaleLowerCase('en').replace(/\s+/g, ' ').trim();
}

export async function checkWikidata(quads: Quad[], opts: { fetch?: Fetch; batchSize?: number; retry?: RetryOptions } = {}): Promise<WikidataFinding[]> {
  const fetchFn = opts.fetch ?? fetch;
  const links = new Map<string, { entity: string; name?: string }[]>(); // Q-id → entities
  for (const q of quads) {
    if (q.predicate.value !== SAME_AS || !q.object.value.startsWith(WD_PREFIX)) continue;
    const id = q.object.value.slice(WD_PREFIX.length);
    const name = quads.find((x) => x.subject.value === q.subject.value && x.predicate.value === NAME)?.object.value;
    links.set(id, [...(links.get(id) ?? []), { entity: q.subject.value, ...(name !== undefined ? { name } : {}) }]);
  }

  const ids = [...links.keys()].sort();
  const findings: WikidataFinding[] = [];
  const size = opts.batchSize ?? 50;
  for (let i = 0; i < ids.length; i += size) {
    const batch = ids.slice(i, i + size);
    const url = `${API}?action=wbgetentities&format=json&props=labels&languages=en&ids=${batch.join('|')}`;
    // Busy answers (429, 503) are waited out and retried before the run gives up.
    const res = await fetchRetrying(fetchFn, url, () => ({ headers: { 'user-agent': USER_AGENT, accept: 'application/json' }, signal: AbortSignal.timeout(30_000) }), opts.retry);
    if (!res.ok) throw new Error(`Wikidata API answered ${res.status} for ${url}`);
    const body = (await res.json()) as { entities?: Record<string, ApiEntity> };
    const byRequested = new Map<string, ApiEntity>();
    for (const [key, ent] of Object.entries(body.entities ?? {})) byRequested.set(ent.redirects?.from ?? ent.id ?? key, ent);

    for (const id of batch) {
      const ent = byRequested.get(id);
      for (const { entity, name } of links.get(id)!) {
        const wikidata = WD_PREFIX + id;
        if (!ent || ent.missing !== undefined) {
          findings.push({ kind: 'wikidata-missing', severity: 'warning', entity, wikidata, message: `Wikidata item ${id} does not exist or was deleted.` });
          continue;
        }
        if (ent.redirects) {
          const to = WD_PREFIX + ent.redirects.to;
          findings.push({ kind: 'wikidata-redirected', severity: 'warning', entity, wikidata, redirectTo: to, message: `Wikidata item ${id} was merged into ${ent.redirects.to}; update the link.` });
          continue;
        }
        const label = ent.labels?.en?.value;
        if (label !== undefined && name !== undefined && normalizeLabel(label) !== normalizeLabel(name)) {
          findings.push({ kind: 'wikidata-label-mismatch', severity: 'warning', entity, wikidata, name, wikidataLabel: label, message: `Name "${name}" differs from the Wikidata label "${label}"; check that the link points at the right item.` });
        }
      }
    }
  }
  return findings.sort((a, b) => (a.entity + a.kind < b.entity + b.kind ? -1 : 1));
}
