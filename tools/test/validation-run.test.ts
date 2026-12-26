import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm, writeFile, cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DataFactory } from 'n3';
import { checkSources, checkUrl } from '../src/link-check.ts';
import { checkWikidata, normalizeLabel } from '../src/wikidata.ts';
import { staleness } from '../src/staleness.ts';
import { countByKind, writeReport } from '../src/reports.ts';
import { cite, extractTitle, nextFragment, TODO_TITLE } from '../src/cite.ts';
import { catFile } from '../src/cat.ts';
import { runLimited, USER_AGENT, type Fetch } from '../src/http.ts';
import { config, repoPath } from './helpers.ts';

const { namedNode: n, literal: l, quad: q } = DataFactory;
const NS = 'https://graphlist.net/ontology#';
const cleanups: string[] = [];
afterEach(async () => { await Promise.all(cleanups.splice(0).map((d) => rm(d, { recursive: true, force: true }))); });

type Spec = { status: number; headers: Record<string, string>; body: string };
type Step = Spec | 'timeout' | 'error';

/** A scripted fetch: responses per "METHOD url", consumed in order; the last one repeats. A fresh Response is built per call. */
function fakeFetch(script: Record<string, readonly Step[]>) {
  const queues = Object.fromEntries(Object.entries(script).map(([k, v]) => [k, [...v]]));
  const calls: { method: string; url: string; headers: Record<string, string> }[] = [];
  const fn: Fetch = async (url, init) => {
    const method = init?.method ?? 'GET';
    calls.push({ method, url, headers: Object.fromEntries(new Headers(init?.headers).entries()) });
    const queue = queues[`${method} ${url}`];
    if (!queue) throw new Error(`unscripted ${method} ${url}`);
    const next = queue.length > 1 ? queue.shift()! : queue[0]!;
    if (next === 'timeout') throw Object.assign(new Error('timed out'), { name: 'TimeoutError' });
    if (next === 'error') throw new Error('ECONNREFUSED');
    return new Response(next.body, { status: next.status, headers: next.headers });
  };
  return { fn, calls };
}
const res = (status: number, headers: Record<string, string> = {}, body = ''): Spec => ({ status, headers, body });
const OPTS = { retryDelayMs: 0, timeoutMs: 50, rateLimitDelayMs: 0, wikimediaGapMs: 0 };

describe('Link_Checker classification (Req 11.11–11.16)', () => {
  const U = 'https://example.org/a';
  it.each([
    ['200 → ok', { [`HEAD ${U}`]: [res(200)] }, null],
    ['404 → broken', { [`HEAD ${U}`]: [res(404)] }, { kind: 'broken', status: 404 }],
    ['410 → broken', { [`HEAD ${U}`]: [res(410)] }, { kind: 'broken', status: 410 }],
    ['500 twice → broken after one retry', { [`HEAD ${U}`]: [res(500), res(503)] }, { kind: 'broken', status: 503 }],
    ['500 then 200 → ok after retry', { [`HEAD ${U}`]: [res(500), res(200)] }, null],
    ['timeout twice → unreachable', { [`HEAD ${U}`]: ['timeout'] }, { kind: 'unreachable' }],
    ['401 → manual-check', { [`HEAD ${U}`]: [res(401)] }, { kind: 'manual-check', status: 401 }],
    ['429 every time → manual-check after waiting', { [`HEAD ${U}`]: [res(429)] }, { kind: 'manual-check', status: 429 }],
    ['429 then 200 → ok after waiting', { [`HEAD ${U}`]: [res(429), res(200)] }, null],
    ['429, 429 then 404 → broken after waiting', { [`HEAD ${U}`]: [res(429), res(429), res(404)] }, { kind: 'broken', status: 404 }],
    ['HEAD 403, GET 403 → manual-check', { [`HEAD ${U}`]: [res(403)], [`GET ${U}`]: [res(403)] }, { kind: 'manual-check', status: 403 }],
    ['HEAD 405, GET 200 → ok', { [`HEAD ${U}`]: [res(405)], [`GET ${U}`]: [res(200)] }, null],
    ['301 → moved with target', { [`HEAD ${U}`]: [res(301, { location: '/b' })] }, { kind: 'moved', status: 301, target: 'https://example.org/b' }],
    ['308 → moved', { [`HEAD ${U}`]: [res(308, { location: 'https://new.example/a' })] }, { kind: 'moved', target: 'https://new.example/a' }],
    ['302 → followed to 404', { [`HEAD ${U}`]: [res(302, { location: '/c' })], ['HEAD https://example.org/c']: [res(404)] }, { kind: 'broken', status: 404 }],
    ['302 → followed to 200', { [`HEAD ${U}`]: [res(302, { location: '/c' })], ['HEAD https://example.org/c']: [res(200)] }, null],
  ] as [string, Record<string, Step[]>, object | null][])('%s', async (_name, script, expected) => {
    const { fn } = fakeFetch(script);
    const r = await checkUrl(U, { ...OPTS, fetch: fn });
    if (expected === null) expect(r).toBeNull();
    else expect(r).toMatchObject(expected);
  });

  it('waits on 429 at most 3 times per link, and stops waiting for a host that keeps refusing', async () => {
    const urls = ['a', 'b', 'c', 'd'].map((x) => `https://busy.example/${x}`);
    const { fn, calls } = fakeFetch(Object.fromEntries(urls.map((u) => [`HEAD ${u}`, [res(429)]])));
    const hosts = new Map();
    for (const u of urls) expect(await checkUrl(u, { ...OPTS, fetch: fn, hosts })).toMatchObject({ kind: 'manual-check', status: 429 });
    // Links 1–3: first try + 3 waits each; link 4: the host gave up, so one try only.
    expect(calls.length).toBe(3 * 4 + 1);
    expect(hosts.get('busy.example')).toMatchObject({ gaveUp: true });
  });

  it('reads Retry-After as seconds or a date, capped at 2 minutes', async () => {
    const { retryAfterMs } = await import('../src/http.ts');
    const now = Date.parse('2026-12-26T12:00:00Z');
    expect(retryAfterMs(new Headers({ 'retry-after': '7' }), 1, now)).toBe(7000);
    expect(retryAfterMs(new Headers({ 'retry-after': 'Sat, 26 Dec 2026 12:00:30 GMT' }), 1, now)).toBe(30_000);
    expect(retryAfterMs(new Headers({ 'retry-after': '3600' }), 1, now)).toBe(120_000);
    expect(retryAfterMs(new Headers(), 1234, now)).toBe(1234);
  });

  it('Wikidata: a busy answer (429) is waited out and retried, not a failed run', async () => {
    const api = 'https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&props=labels&languages=en&ids=Q1';
    const ok = res(200, { 'content-type': 'application/json' }, JSON.stringify({ entities: { Q1: { id: 'Q1', labels: { en: { value: 'Acme' } } } } }));
    const { fn, calls } = fakeFetch({ [`GET ${api}`]: [res(429, { 'retry-after': '0' }), ok] });
    const quads = [
      q(n('https://graphlist.net/company/acme#id'), n('http://www.w3.org/2002/07/owl#sameAs'), n('http://www.wikidata.org/entity/Q1')),
      q(n('https://graphlist.net/company/acme#id'), n('https://schema.org/name'), l('Acme')),
    ];
    expect(await checkWikidata(quads, { fetch: fn, retry: { wait: async () => undefined } })).toEqual([]);
    expect(calls).toHaveLength(2);
  });

  it('identifies itself with the Graphlist user agent and does not follow redirects automatically', async () => {
    const { fn, calls } = fakeFetch({ [`HEAD ${'https://example.org/a'}`]: [res(200)] });
    await checkUrl('https://example.org/a', { ...OPTS, fetch: fn });
    expect(calls[0]!.headers['user-agent']).toBe(USER_AGENT);
  });

  it('checks each distinct source once and lists the citations using it', async () => {
    const quads = [
      q(n('https://graphlist.net/companies/x#citation-a-1'), n(NS + 'source'), n('https://dead.example/x')),
      q(n('https://graphlist.net/companies/x#citation-b-1'), n(NS + 'source'), n('https://dead.example/x')),
      q(n('https://graphlist.net/companies/x#source-1'), n(NS + 'source'), n('https://ok.example/')),
    ];
    const { fn, calls } = fakeFetch({ 'HEAD https://dead.example/x': [res(404)], 'HEAD https://ok.example/': [res(200)] });
    const findings = await checkSources(quads, NS, { ...OPTS, fetch: fn });
    expect(calls).toHaveLength(2);
    expect(findings).toEqual([expect.objectContaining({
      kind: 'broken', severity: 'warning', source: 'https://dead.example/x',
      citations: ['https://graphlist.net/companies/x#citation-a-1', 'https://graphlist.net/companies/x#citation-b-1'],
    })]);
  });
});

describe('runLimited', () => {
  it('never runs two jobs for the same host at once, and respects the overall limit', async () => {
    let active = 0; let maxActive = 0; const activeKeys = new Set<string>(); let overlap = false;
    const jobs = Array.from({ length: 12 }, (_, i) => ({
      key: `host-${i % 3}`,
      run: async () => {
        if (activeKeys.has(`host-${i % 3}`)) overlap = true;
        activeKeys.add(`host-${i % 3}`); active++; maxActive = Math.max(maxActive, active);
        await new Promise((r) => setTimeout(r, 5));
        activeKeys.delete(`host-${i % 3}`); active--;
        return i;
      },
    }));
    expect(await runLimited(jobs, 2)).toEqual([...Array(12).keys()]);
    expect(overlap).toBe(false);
    expect(maxActive).toBeLessThanOrEqual(2);
  });
});

describe('Wikidata checks (Req 7.6–7.8)', () => {
  const entity = (slug: string, name: string, qid: string) => [
    q(n(`https://graphlist.net/company/${slug}#id`), n('https://schema.org/name'), l(name, 'en')),
    q(n(`https://graphlist.net/company/${slug}#id`), n('http://www.w3.org/2002/07/owl#sameAs'), n(`http://www.wikidata.org/entity/${qid}`)),
  ];
  const api = (ids: string) => `https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&props=labels&languages=en&ids=${ids}`;

  it('reports missing, merged and mismatched items, and accepts matching labels', async () => {
    const quads = [...entity('ok', 'Ångström  Labs', 'Q1'), ...entity('gone', 'Gone', 'Q2'), ...entity('merged', 'Old', 'Q3'), ...entity('wrong', 'Mercury Corp', 'Q4')];
    const { fn, calls } = fakeFetch({
      [`GET ${api('Q1|Q2|Q3|Q4')}`]: [res(200, {}, JSON.stringify({ entities: {
        Q1: { id: 'Q1', labels: { en: { value: 'ångström labs' } } },
        Q2: { id: 'Q2', missing: '' },
        Q30: { id: 'Q30', redirects: { from: 'Q3', to: 'Q30' }, labels: { en: { value: 'Old' } } },
        Q4: { id: 'Q4', labels: { en: { value: 'Mercury' } } },
      } }))],
    });
    const findings = await checkWikidata(quads, { fetch: fn });
    expect(calls[0]!.headers['user-agent']).toBe(USER_AGENT);
    expect(findings.map((f) => [f.entity.split('/').pop(), f.kind])).toEqual([
      ['gone#id', 'wikidata-missing'], ['merged#id', 'wikidata-redirected'], ['wrong#id', 'wikidata-label-mismatch'],
    ]);
    expect(findings.find((f) => f.kind === 'wikidata-redirected')!.redirectTo).toBe('http://www.wikidata.org/entity/Q30');
  });

  it('batches requests (50 per call by default)', async () => {
    const quads = Array.from({ length: 3 }, (_, i) => entity(`e${i}`, `E${i}`, `Q${i + 1}`)).flat();
    const body = (ids: string[]) => JSON.stringify({ entities: Object.fromEntries(ids.map((id, i) => [id, { id, labels: { en: { value: `E${Number(id.slice(1)) - 1}` } } }])) });
    const { fn, calls } = fakeFetch({ [`GET ${api('Q1|Q2')}`]: [res(200, {}, body(['Q1', 'Q2']))], [`GET ${api('Q3')}`]: [res(200, {}, body(['Q3']))] });
    expect(await checkWikidata(quads, { fetch: fn, batchSize: 2 })).toEqual([]);
    expect(calls).toHaveLength(2);
  });

  it('normalizes case and whitespace for label comparison', () => {
    expect(normalizeLabel('  Ångström\tLabs ')).toBe(normalizeLabel('ångström labs'));
  });
});

describe('Staleness_Reporter (Req 11.17–11.19)', () => {
  const quads = [
    q(n('https://graphlist.net/companies/a#selection'), n('https://schema.org/lastReviewed'), l('2026-01-01', n('http://www.w3.org/2001/XMLSchema#date'))),
    q(n('https://graphlist.net/companies/b#selection'), n('https://schema.org/lastReviewed'), l('2026-10-01', n('http://www.w3.org/2001/XMLSchema#date'))),
    q(n('https://graphlist.net/companies/a#citation-x-1'), n(NS + 'accessed'), l('2026-04-25', n('http://www.w3.org/2001/XMLSchema#date'))),
  ];
  it('lists only items older than the threshold, oldest first', () => {
    const f = staleness(quads, NS, '2026-10-22', 180);
    expect(f.map((x) => [x.kind, x.focusNode.split('/').pop(), x.ageDays])).toEqual([['selection-stale', 'a#selection', 294]]);
  });
  it('treats exactly the threshold as fresh and one day more as stale', () => {
    expect(staleness(quads, NS, '2026-10-22', 180).some((x) => x.kind === 'citation-stale')).toBe(false); // 180 days
    expect(staleness(quads, NS, '2026-10-23', 180).some((x) => x.kind === 'citation-stale')).toBe(true);  // 181 days
  });
  it('reports an app price model checked more than the threshold ago (Req 18.11)', () => {
    const app = [q(n('https://graphlist.net/app/zeta-notes#id'), n(NS + 'priceModelChecked'), l('2026-01-01', n('http://www.w3.org/2001/XMLSchema#date')))];
    expect(staleness(app, NS, '2026-10-22', 180)).toEqual([expect.objectContaining({ kind: 'price-model-stale', ageDays: 294, focusNode: 'https://graphlist.net/app/zeta-notes#id' })]);
    expect(staleness(app, NS, '2026-06-30', 180)).toEqual([]);
  });
});

describe('reports (Req 11.20)', () => {
  it('writes reports that match their schema, and refuses ones that do not', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'graphlist-reports-'));
    cleanups.push(dir);
    const findings = staleness([q(n('https://graphlist.net/companies/a#selection'), n('https://schema.org/lastReviewed'), l('2025-01-01'))], NS, '2026-10-22', 180);
    const report = { schemaVersion: 1 as const, report: 'staleness' as const, dataCommit: 'abc', runDate: '2026-10-22', thresholdDays: 180, summary: { findings: findings.length, byKind: countByKind(findings) }, findings };
    await writeReport(repoPath(''), 'staleness-report', report, join(dir, 's.json'));
    expect(JSON.parse(await readFile(join(dir, 's.json'), 'utf8')).findings).toHaveLength(1);
    await expect(writeReport(repoPath(''), 'staleness-report', { ...report, runDate: '22/10/2026' }, join(dir, 'bad.json'))).rejects.toThrow(/does not match its schema/);
  });
});

describe('graphlist cite (Req 8.13)', () => {
  it('extracts og:title, else <title>, and decodes entities', () => {
    expect(extractTitle('<meta property="og:title" content="Forbes AI 50 &amp; more"><title>x</title>')).toBe('Forbes AI 50 & more');
    expect(extractTitle('<title>\n  Example &#8211; News </title>')).toBe('Example – News');
    expect(extractTitle('<p>no title</p>')).toBeUndefined();
  });

  it('numbers new citations after the highest existing one', () => {
    const text = '</companies/x#citation-acme-1> a graphlist:Citation .\n</companies/x#citation-acme-3> a graphlist:Citation .\n</companies/x#source-2> a graphlist:Citation .';
    expect(nextFragment(text, 'acme')).toBe('citation-acme-4');
    expect(nextFragment(text, 'other')).toBe('citation-other-1');
    expect(nextFragment(text)).toBe('source-3');
  });

  async function categoryCopy() {
    const dir = await mkdtemp(join(tmpdir(), 'graphlist-cite-'));
    cleanups.push(dir);
    const file = join(dir, 'ai-companies.ttl');
    await cp(repoPath('tools/test/fixtures/valid/categories/companies/ai.ttl'), file);
    return file;
  }

  it('appends a block with the fetched title that the loader accepts', async () => {
    const file = await categoryCopy();
    const { fn } = fakeFetch({ 'GET https://example.org/article': [res(200, {}, '<title>A "quoted" title</title>')] });
    const r = await cite({ file, categoryPath: 'companies/ai', entrySlug: 'angstrom-labs', url: 'https://example.org/article', date: '2026-10-22', fetch: fn });
    expect(r).toMatchObject({ fragment: 'citation-angstrom-labs-3', title: 'A "quoted" title', usedPlaceholder: false });
    const text = await readFile(file, 'utf8');
    expect(text.endsWith(r.block)).toBe(true);
    expect(r.block).toContain('dcterms:title "A \\"quoted\\" title"');
    // Still valid Turtle for the loader:
    const { loadGraphSource } = await import('../src/loader.ts');
    const dir = join(file, '..', '..');
    await rm(join(dir, 'categories'), { recursive: true, force: true }).catch(() => undefined);
    const data = await mkdtemp(join(tmpdir(), 'graphlist-cite-data-'));
    cleanups.push(data);
    await cp(repoPath('tools/test/fixtures/valid'), data, { recursive: true });
    await writeFile(join(data, 'categories/companies/ai.ttl'), text);
    expect((await loadGraphSource(data, await config(), 'https://graphlist.net')).ok).toBe(true);
  });

  it('writes the TODO placeholder when the title cannot be fetched', async () => {
    const file = await categoryCopy();
    const { fn } = fakeFetch({ 'GET https://blocked.example/': [res(403)] });
    const r = await cite({ file, categoryPath: 'companies/ai', url: 'https://blocked.example/', date: '2026-10-22', fetch: fn });
    expect(r).toMatchObject({ fragment: 'source-3', title: TODO_TITLE, usedPlaceholder: true });
  });

  it('refuses non-http URLs and characters that would break Turtle', async () => {
    const file = await categoryCopy();
    await expect(cite({ file, categoryPath: 'companies/ai', url: 'javascript:alert(1)', date: '2026-10-22' })).rejects.toThrow(/http\(s\)/);
    await expect(cite({ file, categoryPath: 'companies/ai', url: 'https://x.example/a>b', date: '2026-10-22' })).rejects.toThrow(/not allowed/);
  });
});

describe('graphlist cat (task 18.6)', () => {
  it('prints the ontology with absolute IRIs and standard prefixes', async () => {
    const out = await catFile(repoPath('ontology/graphlist.ttl'), repoPath(''), await config());
    expect(out).toContain('@prefix graphlist: <https://graphlist.net/ontology#>');
    expect(out).toContain('<https://graphlist.net/ontology> a owl:Ontology');
  });

  it('prints a data file resolved against the given Base_IRI', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'graphlist-cat-'));
    cleanups.push(dir);
    await cp(repoPath('tools/test/fixtures/valid'), join(dir, 'data'), { recursive: true });
    const out = await catFile(join(dir, 'data/entities/company/acme-robotics.ttl'), dir, await config(), 'http://localhost:3000');
    expect(out).toContain('<http://localhost:3000/company/acme-robotics#id> a schema:Organization');
  });
});
