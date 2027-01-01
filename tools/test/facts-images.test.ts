import { describe, expect, it } from 'vitest';
import { commonsLicenses, extractFacts, fetchFacts } from '../src/facts.ts';
import type { Fetch } from '../src/http.ts';

const snak = (id: string) => ({ snaktype: 'value', datavalue: { type: 'wikibase-entityid', value: { id } } });
const file = (f: string) => ({ snaktype: 'value', datavalue: { type: 'string', value: f } });

/** Wikidata and Commons answers from small tables. */
function fakeFetch(entities: Record<string, unknown>, commons: Record<string, { license: string; artist?: string } | null>) {
  const fn: Fetch = async (url, init) => {
    if (url.startsWith('https://commons.wikimedia.org/')) {
      const titles = new URLSearchParams(String(init?.body)).get('titles')!.split('|');
      const pages = Object.fromEntries(titles.map((t, i) => {
        const c = commons[t.replace(/^File:/, '')];
        return [String(-1 - i), c ? { title: t, imageinfo: [{ extmetadata: { LicenseShortName: { value: c.license }, ...(c.artist ? { Artist: { value: `<a href="x">${c.artist}</a>` } } : {}) } }] } : { title: t, missing: '' }];
      }));
      return new Response(JSON.stringify({ query: { pages } }));
    }
    const ids = new URL(url).searchParams.get('ids')!.split('|');
    return new Response(JSON.stringify({ entities: Object.fromEntries(ids.map((id) => [id, entities[id] ?? { id, missing: '' }])) }));
  };
  return fn;
}

describe('Images in the Facts_Cache (rich pages)', () => {
  it('keeps at most maxValues values, in Wikidata order', () => {
    const ent = { claims: { P161: ['Q1', 'Q2', 'Q3'].map((id) => ({ rank: 'normal', mainsnak: snak(id) })) } };
    expect(extractFacts(ent as never, ['P161'], {}, [], { P161: 2 }).P161).toEqual([{ id: 'Q1' }, { id: 'Q2' }]);
  });

  it('adds people\'s images and the Commons license of every file, free only for PD, CC0, CC BY and CC BY-SA', async () => {
    const film = { id: 'Q10', labels: { en: { value: 'Casablanca' } }, claims: {
      P57: [{ rank: 'normal', mainsnak: snak('Q20') }],
      P161: [{ rank: 'normal', mainsnak: snak('Q21') }, { rank: 'normal', mainsnak: snak('Q22') }],
      P3383: [{ rank: 'normal', mainsnak: file('Poster.jpg') }],
    } };
    const person = (id: string, name: string, img?: string) => ({ id, labels: { en: { value: name } }, claims: img ? { P18: [{ rank: 'normal', mainsnak: file(img) }] } : {} });
    const fn = fakeFetch(
      { Q10: film, Q20: person('Q20', 'Michael Curtiz', 'Curtiz.jpg'), Q21: person('Q21', 'Humphrey Bogart', 'Bogart.jpg'), Q22: person('Q22', 'No Photo') },
      { 'Poster.jpg': { license: 'Public domain', artist: 'Bill Gold' }, 'Curtiz.jpg': { license: 'CC BY-SA 4.0' }, 'Bogart.jpg': { license: 'Fair use' } },
    );
    const cfg = { properties: { film: ['P57', 'P161', 'P3383'] }, linkedImages: ['P57', 'P161'], imageProperties: ['P3383'] };
    const r = await fetchFacts(new Map([['film/casablanca', 'Q10']]), cfg, { date: '2027-01-01', fetch: fn });
    const f = r.cache.things['film/casablanca']!.facts;
    expect(f.P57).toEqual([{ id: 'Q20', label: 'Michael Curtiz', image: 'Curtiz.jpg' }]);
    expect(f.P161).toEqual([{ id: 'Q21', label: 'Humphrey Bogart', image: 'Bogart.jpg' }, { id: 'Q22', label: 'No Photo' }]);
    expect(r.cache.images).toEqual({
      'Poster.jpg': { license: 'Public domain', author: 'Bill Gold', free: true },
      'Curtiz.jpg': { license: 'CC BY-SA 4.0', free: true },
      'Bogart.jpg': { license: 'Fair use', free: false },
    });
  });

  it('reads Commons answers for normalized titles and leaves out files Commons does not have', async () => {
    const fn = fakeFetch({}, { 'A b.jpg': { license: 'CC0' } });
    expect(await commonsLicenses(['A b.jpg', 'Gone.jpg'], fn)).toEqual({ 'A b.jpg': { license: 'CC0', free: true } });
  });
});
