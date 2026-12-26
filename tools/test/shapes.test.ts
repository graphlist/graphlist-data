import { beforeAll, describe, expect, it } from 'vitest';
import { Store, type Quad } from 'n3';
import SHACLValidator from 'rdf-validate-shacl';
import { parseData, parseRepoFile } from './helpers.ts';

let shapes: Store;

beforeAll(async () => {
  shapes = new Store(await parseRepoFile('shapes/graphlist-shapes.ttl'));
});

type Result = { severity: string; focus: string; message: string };

async function validate(data: Quad[]): Promise<Result[]> {
  const validator = new SHACLValidator(shapes);
  const report = await validator.validate(new Store(data));
  return report.results.map((r: { severity: { value: string }; focusNode: { value: string }; message: { value: string }[] }) => ({
    severity: r.severity.value.split('#')[1] ?? '',
    focus: r.focusNode.value,
    message: r.message.map((m) => m.value).join(' '),
  }));
}

const entry = (slug: string, citation = true) => `
</companies/ai#entry-${slug}> a graphlist:SelectionEntry ;
  graphlist:entity </company/${slug}#id> ;
  graphlist:rationale "A rationale that is comfortably longer than forty characters."@en
  ${citation ? `; graphlist:citation </companies/ai#citation-${slug}-1>` : ''} .
</companies/ai#citation-${slug}-1> a graphlist:Citation ;
  graphlist:source <https://example.org/${slug}> ;
  dcterms:title "Example source" ;
  graphlist:accessed "2026-10-01"^^xsd:date .
</company/${slug}#id> a schema:Organization ;
  schema:name "Company ${slug}"@en ;
  owl:sameAs <http://www.wikidata.org/entity/Q${slug.length}${slug.charCodeAt(0)}> .`;

function selection(opts: { entries?: number; missingCitationOn?: string; extra?: string } = {}) {
  const slugs = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel', 'india', 'juliet', 'kilo', 'lima', 'mike']
    .slice(0, opts.entries ?? 5);
  return `
</companies/ai#id> a graphlist:Category ;
  skos:prefLabel "AI Companies"@en ;
  schema:description "Companies building frontier AI."@en ;
  graphlist:topic </companies#id> ;
  graphlist:sector </companies/technology#id> ;
  graphlist:memberType schema:Organization .
</companies#id> a graphlist:Topic ;
  skos:prefLabel "Companies"@en ;
  schema:description "The best companies."@en .
</companies/technology#id> a graphlist:Sector ;
  skos:prefLabel "Technology"@en ;
  schema:description "Technology companies."@en ;
  graphlist:topic </companies#id> ;
  skos:closeMatch <http://data.europa.eu/ux2/nace2.1/K> .
</companies/ai#selection> a graphlist:Selection ;
  graphlist:forCategory </companies/ai#id> ;
  graphlist:inclusionCriteria "Companies that develop frontier AI models and appear in at least one major independent industry list."@en ;
  prov:wasAttributedTo </about#curator-editor> ;
  dcterms:created "2026-10-01"^^xsd:date ;
  schema:lastReviewed "2026-10-15"^^xsd:date ;
  graphlist:hasEntry ${slugs.map((s) => `</companies/ai#entry-${s}>`).join(', ')} .
</about#curator-editor> a prov:Person ; schema:name "Editor" .
${slugs.map((s) => entry(s, s !== opts.missingCitationOn)).join('\n')}
${opts.extra ?? ''}`;
}

const violations = (r: Result[]) => r.filter((x) => x.severity === 'Violation');

describe('shapes/graphlist-shapes.ttl', () => {
  it('accepts a minimal valid selection', async () => {
    expect(violations(await validate(await parseData(selection())))).toEqual([]);
  });

  it('rejects fewer than 5 and more than 12 entries (Req 1.14)', async () => {
    expect(violations(await validate(await parseData(selection({ entries: 4 }))))
      .some((r) => r.focus.endsWith('#selection'))).toBe(true);
    expect(violations(await validate(await parseData(selection({ entries: 13 }))))
      .some((r) => r.focus.endsWith('#selection'))).toBe(true);
  });

  it('rejects an entry without a citation (Req 8.10, 8.11)', async () => {
    const r = violations(await validate(await parseData(selection({ missingCitationOn: 'bravo' }))));
    expect(r).toEqual([expect.objectContaining({ focus: 'https://graphlist.net/companies/ai#entry-bravo', message: 'Every entry needs at least one citation.' })]);
  });

  it('rejects schema:position on an entry (Req 6.4, 8.16)', async () => {
    const r = violations(await validate(await parseData(selection({ extra: '</companies/ai#entry-alpha> schema:position 1 .' }))));
    expect(r.some((x) => x.focus.endsWith('#entry-alpha'))).toBe(true);
  });

  it('rejects a non-canonical Wikidata link (Req 7.4)', async () => {
    const r = violations(await validate(await parseData(selection({
      extra: '</company/alpha#id> owl:sameAs <https://www.wikidata.org/wiki/Q1> .',
    }))));
    expect(r.some((x) => x.focus.endsWith('/company/alpha#id'))).toBe(true);
  });

  it('warns, but does not fail, when an Entity has no Wikidata link (Req 7.3)', async () => {
    const data = (await parseData(selection())).filter(
      (q) => !(q.subject.value.endsWith('/company/alpha#id') && q.predicate.value.endsWith('#sameAs')),
    );
    const r = await validate(data);
    expect(violations(r)).toEqual([]);
    expect(r).toContainEqual(expect.objectContaining({ severity: 'Warning', focus: 'https://graphlist.net/company/alpha#id' }));
  });

  it('rejects a curator typed as neither person nor software agent (Req 8.4)', async () => {
    const data = (await parseData(selection())).filter(
      (q) => !(q.subject.value.endsWith('#curator-editor') && q.predicate.value.endsWith('#type')),
    );
    expect(violations(await validate(data)).some((x) => x.focus.endsWith('#curator-editor'))).toBe(true);
  });

  it('rejects a description over 160 characters (Req 8.1)', async () => {
    const r = violations(await validate(await parseData(selection({
      extra: `</companies/ai#id> schema:description "${'x'.repeat(161)}"@en .`,
    }))));
    // two descriptions now: violates both maxCount and maxLength on the Category
    expect(r.some((x) => x.focus.endsWith('/companies/ai#id'))).toBe(true);
  });

  it('rejects skos:narrower (Req 13.3)', async () => {
    const r = violations(await validate(await parseData(selection({ extra: '</companies/ai#id> skos:narrower </companies/ai#id> .' }))));
    expect(r.some((x) => x.message.includes('skos:narrower'))).toBe(true);
  });

  it('requires exactly one home topic on a Category (task 23.1)', async () => {
    const data = (await parseData(selection())).filter(
      (q) => !(q.subject.value.endsWith('/companies/ai#id') && q.predicate.value.endsWith('#topic')),
    );
    const r = violations(await validate(data));
    expect(r.some((x) => x.focus.endsWith('/companies/ai#id') && x.message.includes('graphlist:topic'))).toBe(true);
  });

  it('rejects a country code that is not two lowercase letters (task 23.1)', async () => {
    const ok = violations(await validate(await parseData(selection({ extra: '</companies/ai#id> graphlist:countryCode "de" .' }))));
    expect(ok).toEqual([]);
    const r = violations(await validate(await parseData(selection({ extra: '</companies/ai#id> graphlist:countryCode "DEU" .' }))));
    expect(r.some((x) => x.message.includes('graphlist:countryCode'))).toBe(true);
  });

  it('requires a Sector to have a topic, and a Category sector to be a Sector (task 23.1)', async () => {
    const data = (await parseData(selection())).filter(
      (q) => !(q.subject.value.endsWith('/companies/technology#id') && q.predicate.value.endsWith('#type')),
    );
    expect(violations(await validate(data)).some((x) => x.message.includes('graphlist:sector'))).toBe(true);
    const noTopic = (await parseData(selection())).filter(
      (q) => !(q.subject.value.endsWith('/companies/technology#id') && q.predicate.value.endsWith('#topic')),
    );
    expect(violations(await validate(noTopic)).some((x) => x.focus.endsWith('/companies/technology#id'))).toBe(true);
  });
});
