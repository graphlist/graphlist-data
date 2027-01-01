import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { DataFactory } from 'n3';
import { englishLabel, extractFacts, fetchFacts, formatTime, serializeCache, stableJson, thingsWithWikidata, type FactsCache } from '../src/facts.ts';
import { USER_AGENT, type Fetch } from '../src/http.ts';
import { config, repoPath } from './helpers.ts';

const { namedNode: n, quad: q } = DataFactory;
const SAME_AS = 'http://www.w3.org/2002/07/owl#sameAs';
const WD = 'http://www.wikidata.org/entity/';

/** Real wbgetentities answers for Nvidia (Q182477) and Dune (Q190192), trimmed to the properties used; see .scratch/record-wikidata.mjs. */
const recorded = JSON.parse(await readFile(repoPath('tools/test/fixtures/wikidata-recorded.json'), 'utf8')) as {
  claims: { entities: Record<string, unknown> };
  labels: { entities: Record<string, unknown> };
};

/** Answers claim requests from the recording, and label requests with the recorded labels. */
function recordedFetch(overrides: Record<string, unknown> = {}) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const fn: Fetch = async (url, init) => {
    calls.push({ url, headers: Object.fromEntries(new Headers(init?.headers).entries()) });
    if (url.startsWith('https://commons.wikimedia.org/')) return new Response(JSON.stringify({ query: { pages: {} } }), { status: 200 });
    const u = new URL(url);
    const ids = u.searchParams.get('ids')!.split('|');
    const source = u.searchParams.get('props') === 'labels' ? recorded.labels.entities : { ...recorded.labels.entities, ...recorded.claims.entities, ...overrides };
    const entities = Object.fromEntries(ids.map((id) => [id, source[id] ?? { id, missing: '' }]));
    return new Response(JSON.stringify({ entities }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { fn, calls };
}

const cfgFacts = async () => (await config()).wikidataFacts;
const things = new Map([['company/nvidia', 'Q182477'], ['book/dune', 'Q190192']]);

describe('Facts_Cache (Req 7.12–7.16, task 24.2)', () => {
  it('finds every /{type}/{slug}#id thing with a Wikidata item, and nothing else', () => {
    const B = 'https://graphlist.net';
    const quads = [
      q(n(`${B}/company/nvidia#id`), n(SAME_AS), n(`${WD}Q182477`)),
      q(n(`${B}/person/frank-herbert#id`), n(SAME_AS), n(`${WD}Q7934`)),
      q(n(`${B}/company/acme#id`), n(SAME_AS), n('http://dbpedia.org/resource/Acme')),
      q(n(`${B}/companies/ai#id`), n(SAME_AS), n(`${WD}Q1`)),
      q(n(`${B}/unknown/x#id`), n(SAME_AS), n(`${WD}Q2`)),
    ];
    expect([...thingsWithWikidata(quads, B, ['company', 'book', 'person'])]).toEqual([
      ['company/nvidia', 'Q182477'], ['person/frank-herbert', 'Q7934'],
    ]);
  });

  it.each([
    ['+1993-04-05T00:00:00Z', 11, '1993-04-05'],
    ['+1965-08-01T00:00:00Z', 10, '1965-08'],
    ['+1965-00-00T00:00:00Z', 9, '1965'],
    ['+1818-01-01T00:00:00Z', 9, '1818'],
    ['-0500-00-00T00:00:00Z', 9, '-0500'],
    ['+1900-00-00T00:00:00Z', 7, undefined],
  ])('formats Wikidata time %s at precision %i as %s', (t, p, expected) => {
    expect(formatTime(t, p)).toBe(expected);
  });

  it('keeps preferred values over normal ones, drops deprecated ones and no-value snaks', () => {
    const snak = (id: string) => ({ snaktype: 'value', datavalue: { type: 'wikibase-entityid', value: { id } } });
    const facts = extractFacts({
      claims: {
        P159: [{ rank: 'normal', mainsnak: snak('Q1') }, { rank: 'preferred', mainsnak: snak('Q2') }],
        P17: [{ rank: 'deprecated', mainsnak: snak('Q3') }, { rank: 'normal', mainsnak: snak('Q4') }],
        P112: [{ rank: 'normal', mainsnak: { snaktype: 'novalue' } }],
      },
    }, ['P159', 'P17', 'P112']);
    expect(facts).toEqual({ P159: [{ id: 'Q2' }], P17: [{ id: 'Q4' }] });
  });

  it('keeps quantities with their unit, e.g. a film running time in minutes', () => {
    const facts = extractFacts({
      claims: { P2047: [{ rank: 'normal', mainsnak: { snaktype: 'value', datavalue: { type: 'quantity', value: { amount: '+102', unit: 'http://www.wikidata.org/entity/Q7727' } } } }] },
    }, ['P2047']);
    expect(facts).toEqual({ P2047: [{ value: '102', unit: 'Q7727' }] });
  });

  it('keeps coordinates on Earth in decimal degrees, and leaves out other globes', () => {
    const coord = (globe: string) => ({ rank: 'normal' as const, mainsnak: { snaktype: 'value', datavalue: { type: 'globecoordinate', value: { latitude: 44.6, longitude: -110.5, altitude: null, precision: 0.0166, globe } } } });
    expect(extractFacts({ claims: { P625: [coord('http://www.wikidata.org/entity/Q2')] } }, ['P625'])).toEqual({ P625: [{ latitude: 44.6, longitude: -110.5 }] });
    expect(extractFacts({ claims: { P625: [coord('http://www.wikidata.org/entity/Q405')] } }, ['P625'])).toEqual({});
  });

  it('extracts the profile facts from recorded responses, with English labels for linked items', async () => {
    const { fn, calls } = recordedFetch();
    const r = await fetchFacts(things, await cfgFacts(), { date: '2026-12-13', fetch: fn });
    const nvidia = r.cache.things['company/nvidia']!;
    expect(nvidia).toMatchObject({ wikidata: 'Q182477', label: 'Nvidia', retrieved: '2026-12-13' });
    expect(nvidia.facts.P571).toEqual([{ time: '1993-04-05' }]);
    expect(nvidia.facts.P154).toEqual([{ value: 'NVIDIA logo.svg' }]);
    expect(nvidia.facts.P17).toEqual([{ id: 'Q30', label: 'United States' }]);
    expect(nvidia.facts.P414).toEqual([{ id: 'Q82059', label: 'Nasdaq', qualifiers: { P249: ['NVDA'] } }]);
    expect(nvidia.facts.P112!.map((v) => 'label' in v && v.label)).toContain('Jensen Huang');
    const dune = r.cache.things['book/dune']!;
    expect(dune.facts.P50).toEqual([{ id: 'Q7934', label: 'Frank Herbert' }]);
    expect(dune.facts.P577).toEqual([{ time: '1965' }]);
    expect(dune.facts.P648?.[0]).toMatchObject({ value: expect.stringMatching(/^OL\d+W$/) });
    // Only the properties configured for the type: no book properties on a company.
    expect(Object.keys(nvidia.facts).every((p) => ['P154', 'P571', 'P159', 'P17', 'P414', 'P112'].includes(p))).toBe(true);
    expect(calls.every((c) => c.headers['user-agent'] === USER_AGENT)).toBe(true);
    expect(calls).toHaveLength(4); // claims, labels, people with their claims (for their image), headquarters (for their country)
    expect(r.changed).toEqual(['book/dune', 'company/nvidia']);
  });

  it('keeps stock listings only when Wikidata cites a source (referencedOnly)', () => {
    const listing = (sym: string, refs: number) => ({
      rank: 'normal' as const,
      mainsnak: { snaktype: 'value', datavalue: { type: 'wikibase-entityid', value: { id: 'Q82059' } } },
      qualifiers: { P249: [{ snaktype: 'value', datavalue: { type: 'string', value: sym } }] },
      ...(refs > 0 ? { references: Array.from({ length: refs }, () => ({})) } : {}),
    });
    const ent = { claims: { P414: [listing('SRC', 1), listing('NOSRC', 0)] } };
    expect(extractFacts(ent, ['P414'], { P414: ['P249'] }, ['P414'])).toEqual({ P414: [{ id: 'Q82059', qualifiers: { P249: ['SRC'] } }] });
    // Without the rule, both are kept.
    expect(extractFacts(ent, ['P414'], { P414: ['P249'] }).P414).toHaveLength(2);
    // A company whose only listing has no source shows none.
    expect(extractFacts({ claims: { P414: [listing('NOSRC', 0)] } }, ['P414'], {}, ['P414'])).toEqual({});
  });

  it("records the headquarters' own country, not the company's list of countries", async () => {
    const snak = (id: string) => ({ snaktype: 'value', datavalue: { type: 'wikibase-entityid', value: { id } } });
    const bain = { id: 'Q1', labels: { en: { value: 'Bain' } }, claims: {
      P159: [{ rank: 'normal', mainsnak: snak('Q100') }],
      P17: [{ rank: 'normal', mainsnak: snak('Q183') }, { rank: 'normal', mainsnak: snak('Q30') }],
    } };
    const boston = { id: 'Q100', labels: { en: { value: 'Boston' } }, claims: { P17: [{ rank: 'normal', mainsnak: snak('Q30') }] } };
    const entities: Record<string, unknown> = { Q1: bain, Q100: boston, Q183: { id: 'Q183', labels: { en: { value: 'Germany' } } }, Q30: { id: 'Q30', labels: { en: { value: 'United States' } } } };
    const fn: Fetch = async (url) => {
      const ids = new URL(url).searchParams.get('ids')!.split('|');
      return new Response(JSON.stringify({ entities: Object.fromEntries(ids.map((id) => [id, entities[id] ?? { id, missing: '' }])) }));
    };
    const r = await fetchFacts(new Map([['company/bain', 'Q1']]), await cfgFacts(), { date: '2026-12-13', fetch: fn });
    expect(r.cache.things['company/bain']!.facts.P159).toEqual([{ id: 'Q100', label: 'Boston', country: { id: 'Q30', label: 'United States' } }]);
  });

  it('keeps the item\'s English description, asks for it in the same request, and leaves it out when there is none', async () => {
    const film = { id: 'Q1', labels: { en: { value: 'Casablanca' } }, descriptions: { en: { value: ' 1942 film by Michael Curtiz ' } }, claims: {} };
    const bare = { id: 'Q2', labels: { en: { value: 'Untitled' } }, claims: {} };
    const urls: string[] = [];
    const fn: Fetch = async (url) => {
      urls.push(url);
      const ids = new URL(url).searchParams.get('ids')!.split('|');
      const all: Record<string, unknown> = { Q1: film, Q2: bare };
      return new Response(JSON.stringify({ entities: Object.fromEntries(ids.map((id) => [id, all[id] ?? { id, missing: '' }])) }));
    };
    const r = await fetchFacts(new Map([['film/casablanca', 'Q1'], ['film/untitled', 'Q2']]), await cfgFacts(), { date: '2027-01-01', fetch: fn });
    expect(new URL(urls[0]!).searchParams.get('props')).toBe('labels|descriptions|claims');
    expect(r.cache.things['film/casablanca']!.description).toBe('1942 film by Michael Curtiz');
    expect('description' in r.cache.things['film/untitled']!).toBe(false);
  });

  it('keeps the previous retrieval date when nothing changed, and updates it when a value changed', async () => {
    const cfg = await cfgFacts();
    const first = await fetchFacts(things, cfg, { date: '2026-12-13', fetch: recordedFetch().fn });
    const again = await fetchFacts(things, cfg, { date: '2026-12-20', fetch: recordedFetch().fn, previous: first.cache });
    expect(again.changed).toEqual([]);
    expect(serializeCache(again.cache)).toBe(serializeCache(first.cache));

    const edited = structuredClone(first.cache) as FactsCache;
    edited.things['company/nvidia']!.facts.P571 = [{ time: '1990' }];
    const third = await fetchFacts(things, cfg, { date: '2026-12-20', fetch: recordedFetch().fn, previous: edited });
    expect(third.changed).toEqual(['company/nvidia']);
    expect(third.cache.things['company/nvidia']!.retrieved).toBe('2026-12-20');
    expect(third.cache.things['book/dune']!.retrieved).toBe('2026-12-13');
  });

  it('reports missing items, follows merged items, and records removed things as changed', async () => {
    const cfg = await cfgFacts();
    const merged = { ...(recorded.claims.entities['Q182477'] as object), redirects: { from: 'Q999', to: 'Q182477' } };
    const r = await fetchFacts(
      new Map([['company/nvidia', 'Q999'], ['company/gone', 'Q404']]),
      cfg,
      { date: '2026-12-13', fetch: recordedFetch({ Q999: merged }).fn, previous: { $comment: '', schemaVersion: 1, things: { 'company/old': { wikidata: 'Q1', retrieved: '2026-01-01', facts: {} } } } },
    );
    expect(r.missing).toEqual([{ path: 'company/gone', wikidata: 'Q404' }]);
    expect(r.cache.things['company/nvidia']!.wikidata).toBe('Q182477');
    expect(r.cache.things['company/old']).toBeUndefined();
    expect(r.changed).toContain('company/old');
  });

  it('serializes with sorted keys and $comment first, so refreshes give small diffs', () => {
    const cache: FactsCache = { $comment: 'c', schemaVersion: 1, things: { 'b/x': { wikidata: 'Q2', retrieved: 'd', facts: {} }, 'a/y': { wikidata: 'Q1', retrieved: 'd', facts: {} } } };
    const text = serializeCache(cache);
    expect(Object.keys(JSON.parse(text))).toEqual(['$comment', 'schemaVersion', 'things']);
    expect(Object.keys(JSON.parse(text).things)).toEqual(['a/y', 'b/x']);
    expect(stableJson({ b: 1, a: { d: 1, c: 2 } })).toBe('{\n  "a": {\n    "c": 2,\n    "d": 1\n  },\n  "b": 1\n}\n');
  });

  it('the fixture cache (for site fixture builds) has the same format and only fixture things', async () => {
    const cache = JSON.parse(await readFile(repoPath('tools/test/fixtures/facts.json'), 'utf8')) as FactsCache;
    expect(cache.schemaVersion).toBe(1);
    for (const [path, t] of Object.entries(cache.things)) {
      expect(path).toMatch(/^[a-z]+(?:-[a-z]+)*\/[a-z0-9-]+$/); // {type}/{slug}; a type may have a hyphen ("tv-series")
      expect(t.wikidata).toMatch(/^Q99\d+$/); // fictional items only
      expect(Object.keys(t.facts).every((p) => /^P\d+$/.test(p))).toBe(true);
      expect(t.facts.P154 ?? t.facts.P648).toBeUndefined(); // no images: fixture builds stay offline
    }
  });

  it('the committed cache covers every thing with a Wikidata item', async () => {
    const cache = JSON.parse(await readFile(repoPath('facts/wikidata.json'), 'utf8')) as FactsCache;
    expect(cache.schemaVersion).toBe(1);
    expect(Object.keys(cache.things).length).toBeGreaterThan(0);
    for (const [path, t] of Object.entries(cache.things)) {
      expect(path).toMatch(/^[a-z]+(?:-[a-z]+)*\/[a-z0-9-]+$/); // {type}/{slug}; a type may have a hyphen ("tv-series")
      expect(t.wikidata).toMatch(/^Q\d+$/);
      expect(t.retrieved).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });
});

describe('English names of linked items (en, else mul)', () => {
  it('uses the en label, and the language-neutral mul label when en is missing (Nintendo Switch on Wikidata)', () => {
    expect(englishLabel({ labels: { en: { value: 'Wii U' } } })).toBe('Wii U');
    expect(englishLabel({ labels: { mul: { value: 'Nintendo Switch' } } })).toBe('Nintendo Switch');
    expect(englishLabel({ labels: { en: { value: 'A' }, mul: { value: 'B' } } })).toBe('A');
    expect(englishLabel({ labels: {} })).toBeUndefined();
  });
});
