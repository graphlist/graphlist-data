import { describe, expect, it } from 'vitest';
import { Parser } from 'n3';
import { applyFixes, contains, dailyCheck, fetchLeads, listsOf, reasonTokens, statusOf, summaryMarkdown, wikipediaTitle, type DailyInput, type List } from '../src/daily-check.ts';

const NSV = 'https://graphlist.net/ontology#';
const BASE = 'https://graphlist.net';
const WP = 'https://en.wikipedia.org/wiki/';

const list = (path: string, entries: { slug: string; name: string; reason: string; article: string; qid?: string }[]): List => ({
  path,
  category: `${BASE}/${path}#id`,
  selection: `${BASE}/${path}#selection`,
  sources: [],
  entries: entries.map((e) => ({
    entry: `${BASE}/${path}#entry-${e.slug}`,
    entity: `${BASE}/company/${e.slug}#id`,
    entityName: e.name,
    ...(e.qid ? { wikidata: `http://www.wikidata.org/entity/${e.qid}` } : {}),
    rationale: e.reason,
    sources: [WP + e.article],
  })),
});

const LIDL = list('companies/supermarkets', [{ slug: 'lidl', name: 'Lidl', reason: 'A German discount chain founded in 1973 with stores in 31 countries.', article: 'Lidl' }]);
const LEAD = 'Lidl is a German discount supermarket chain. It opened its first store in 1973 and now operates in 31 countries.';

function input(over: Partial<DailyInput>): DailyInput {
  return {
    lists: [LIDL], linkFindings: [], wikidataFindings: [], leads: new Map([['Lidl', LEAD]]),
    fullArticle: async () => new Map(), runDate: '2026-12-26', dataCommit: 'abc', ...over,
  };
}

describe('reason tokens', () => {
  it('takes numbers, names after the first word and ranking words, not the thing\'s own name', () => {
    expect(reasonTokens('A German discount chain founded in 1973 with stores in 31 countries.', 'Lidl')).toEqual(['1973', '31', 'German']);
    expect(reasonTokens('The largest Lidl rival, owned by Schwarz Group.', 'Lidl')).toEqual(['Group', 'Schwarz', 'largest']);
  });
  it('matches numbers with thousands separators and ignores accents and dashes', () => {
    expect(contains('about 12,000 stores', '12000')).toBe(true);
    expect(contains('Hong Kong–based', 'Hong Kong-based')).toBe(true);
    expect(contains('Société Générale', 'Societe')).toBe(true);
  });
  it('reads past tense only in the opening, other status words anywhere', () => {
    expect(statusOf('Acme was an American company.')).toEqual(['past-tense']);
    expect(statusOf(`${'x'.repeat(300)} it was a hit. It was acquired by Beta in 2020.`)).toEqual(['acquired']);
  });
  it('reads Wikipedia titles from source URLs', () => {
    expect(wikipediaTitle(`${WP}Procter_%26_Gamble`)).toBe('Procter & Gamble');
    expect(wikipediaTitle('https://example.org/x')).toBeUndefined();
  });
});

describe('daily check', () => {
  it('passes a list on the first run and stores the baseline', async () => {
    const { report, leads } = await dailyCheck(input({}));
    expect(report.lists[0]).toMatchObject({ path: 'companies/supermarkets', status: 'pass', lastPassed: '2026-12-26', problems: [] });
    expect(Object.values(leads.entries)[0]).toMatchObject({ article: 'Lidl', found: ['1973', '31', 'German'], status: [] });
  });

  it('passes when the lead is reworded but keeps the facts', async () => {
    const first = await dailyCheck(input({}));
    const { report } = await dailyCheck(input({ baseline: first.leads, previous: first.report, leads: new Map([['Lidl', 'Lidl, a German discounter since 1973, trades in 31 countries.']]) }));
    expect(report.lists[0]!.status).toBe('pass');
  });

  it('fails when a fact leaves the lead and the whole article, and keeps the last passing date', async () => {
    const first = await dailyCheck(input({ runDate: '2026-12-25' }));
    const changed = new Map([['Lidl', 'Lidl is a German discount supermarket chain that operates in 31 countries.']]);
    const { report, leads } = await dailyCheck(input({ baseline: first.leads, previous: first.report, leads: changed, fullArticle: async () => new Map([['Lidl', 'No year here.']]) }));
    expect(report.lists[0]).toMatchObject({ status: 'fail', lastPassed: '2026-12-25' });
    expect(report.lists[0]!.problems[0]).toMatchObject({ kind: 'reason-fact-missing', fixable: false });
    expect(report.lists[0]!.problems[0]!.message).toContain('"1973"');
    // The baseline is kept, so the problem is reported again tomorrow.
    expect(Object.values(leads.entries)[0]!.found).toContain('1973');
  });

  it('passes when the fact moved from the lead into the article body', async () => {
    const first = await dailyCheck(input({}));
    const changed = new Map([['Lidl', 'Lidl is a German discount supermarket chain that operates in 31 countries.']]);
    const { report } = await dailyCheck(input({ baseline: first.leads, leads: changed, fullArticle: async () => new Map([['Lidl', 'History: the first store opened in 1973.']]) }));
    expect(report.lists[0]!.status).toBe('pass');
  });

  it('flags a lead that newly says the company was acquired', async () => {
    const first = await dailyCheck(input({}));
    const { report } = await dailyCheck(input({ baseline: first.leads, leads: new Map([['Lidl', `${LEAD} In 2026 it was acquired by Example Holdings.`]]) }));
    expect(report.lists[0]!.problems.map((p) => p.kind)).toEqual(['status-changed']);
  });

  it('takes a new baseline when the curator changed the reason', async () => {
    const first = await dailyCheck(input({}));
    const edited = list('companies/supermarkets', [{ slug: 'lidl', name: 'Lidl', reason: 'A German discount supermarket chain in 31 countries.', article: 'Lidl' }]);
    const { report } = await dailyCheck(input({ lists: [edited], baseline: first.leads, leads: new Map([['Lidl', 'Lidl is a German chain in 31 countries.']]) }));
    expect(report.lists[0]!.status).toBe('pass');
  });

  it('maps link and Wikidata findings to the lists that cite them, marking fixable ones', async () => {
    const withQid = list('companies/supermarkets', [{ slug: 'lidl', name: 'Lidl', reason: 'A German discount chain.', article: 'Lidl', qid: 'Q1' }]);
    const { report } = await dailyCheck(input({
      lists: [withQid],
      linkFindings: [{ kind: 'moved', severity: 'warning', source: `${WP}Lidl`, citations: [], status: 301, target: `${WP}Lidl_Stiftung`, message: 'Source moved permanently.' }],
      wikidataFindings: [
        { kind: 'wikidata-redirected', severity: 'warning', entity: `${BASE}/company/lidl#id`, wikidata: 'http://www.wikidata.org/entity/Q1', redirectTo: 'http://www.wikidata.org/entity/Q2', message: 'Wikidata item Q1 was merged into Q2.' },
        { kind: 'wikidata-label-mismatch', severity: 'warning', entity: `${BASE}/company/lidl#id`, wikidata: 'http://www.wikidata.org/entity/Q1', message: 'harmless' },
      ] as DailyInput['wikidataFindings'],
    }));
    expect(report.lists[0]!.problems.map((p) => [p.kind, p.fixable])).toEqual([['source-moved', true], ['wikidata-redirected', true]]);
    expect(report.summary).toMatchObject({ lists: 1, passed: 0, failed: 1, problems: 2 });
    expect(summaryMarkdown(report)).toContain('## companies/supermarkets');
  });
});

describe('mechanical fixes', () => {
  const TTL = [
    '</companies/supermarkets#selection> a graphlist:Selection ;',
    '    schema:lastReviewed "2026-12-16"^^xsd:date .',
    '',
    '</companies/supermarkets#citation-lidl-1> a graphlist:Citation ;',
    `    graphlist:source <${WP}Lidl> ;`,
    '    dcterms:title "Lidl - Wikipedia" ;',
    '    graphlist:accessed "2026-12-16"^^xsd:date .',
    '',
  ].join('\n');

  it('moves the link, renames the Wikipedia title and dates the change', () => {
    const out = applyFixes(TTL, [{ kind: 'source-moved', source: `${WP}Lidl`, target: `${WP}Lidl_Stiftung`, message: '', fixable: true }], '2026-12-26');
    expect(out).toContain(`graphlist:source <${WP}Lidl_Stiftung>`);
    expect(out).toContain('dcterms:title "Lidl Stiftung - Wikipedia"');
    expect(out).toContain('graphlist:accessed "2026-12-26"');
    expect(out).toContain('schema:lastReviewed "2026-12-26"');
  });

  it('replaces a merged Wikidata item and leaves others alone', () => {
    const ent = '</company/lidl#id> a schema:Organization ;\n    owl:sameAs <http://www.wikidata.org/entity/Q1> .\n';
    const out = applyFixes(ent, [{ kind: 'wikidata-redirected', source: 'http://www.wikidata.org/entity/Q1', target: 'http://www.wikidata.org/entity/Q2', message: '', fixable: true }], '2026-12-26');
    expect(out).toContain('<http://www.wikidata.org/entity/Q2>');
    expect(applyFixes(ent, [{ kind: 'reason-fact-missing', message: '', fixable: false }], '2026-12-26')).toBe(ent);
  });
});

describe('lists from the data', () => {
  it('reads entries, names, Wikidata links, reasons and sources', () => {
    const ttl = `@prefix graphlist: <${NSV}> . @prefix schema: <https://schema.org/> . @prefix owl: <http://www.w3.org/2002/07/owl#> .
      <${BASE}/companies/x#selection> a graphlist:Selection ; graphlist:forCategory <${BASE}/companies/x#id> ; graphlist:hasEntry <${BASE}/companies/x#entry-a> .
      <${BASE}/companies/x#entry-a> graphlist:entity <${BASE}/company/a#id> ; graphlist:rationale "A reason." ; graphlist:citation <${BASE}/companies/x#c> .
      <${BASE}/companies/x#c> graphlist:source <${WP}A> .
      <${BASE}/company/a#id> schema:name "A" ; owl:sameAs <http://www.wikidata.org/entity/Q9> .`;
    const lists = listsOf(new Parser().parse(ttl), NSV, BASE);
    expect(lists).toEqual([{ path: 'companies/x', category: `${BASE}/companies/x#id`, selection: `${BASE}/companies/x#selection`, sources: [], entries: [{ entry: `${BASE}/companies/x#entry-a`, entity: `${BASE}/company/a#id`, entityName: 'A', wikidata: 'http://www.wikidata.org/entity/Q9', rationale: 'A reason.', sources: [`${WP}A`] }] }]);
  });
});

describe('Wikipedia leads', () => {
  it('batches titles, follows normalization and redirects, and marks missing pages', async () => {
    const calls: string[] = [];
    const fake = async (url: string) => {
      calls.push(url);
      return new Response(JSON.stringify({ query: {
        normalized: [{ from: 'lidl', to: 'Lidl' }],
        redirects: [{ from: 'Old Name', to: 'New Name' }],
        pages: [{ title: 'Lidl', extract: 'Lidl lead.' }, { title: 'New Name', extract: 'Renamed lead.' }, { title: 'Gone', missing: true }],
      } }));
    };
    const out = await fetchLeads(['lidl', 'Old Name', 'Gone'], { fetch: fake as typeof fetch, delayMs: 0 });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('exintro=1');
    expect([...out]).toEqual([['lidl', 'Lidl lead.'], ['Old Name', 'Renamed lead.'], ['Gone', null]]);
  });
});
