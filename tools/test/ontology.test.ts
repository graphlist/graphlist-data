import { beforeAll, describe, expect, it } from 'vitest';
import type { Quad } from 'n3';
import { NS, config, parseRepoFile } from './helpers.ts';

let quads: Quad[];
let ns: string;
let ontologyIri: string;

const objects = (s: string, p: string) => quads.filter((q) => q.subject.value === s && q.predicate.value === p);
const typeOf = (s: string) => objects(s, NS.rdf + 'type').map((q) => q.object.value);

beforeAll(async () => {
  const cfg = await config();
  ns = cfg.vocabularyNamespace;
  ontologyIri = cfg.ontologyIri;
  quads = await parseRepoFile('ontology/graphlist.ttl');
});

const CLASSES = ['Category', 'Selection', 'SelectionEntry', 'Citation', 'Topic', 'Sector'];
const PROPERTIES = [
  'forCategory', 'hasEntry', 'entity', 'citation', 'source', 'memberType', 'topic', 'sector',
  'inclusionCriteria', 'rationale', 'accessed', 'previousSlug', 'group', 'countryCode', 'previousType', 'previousTopic',
  'priceModel', 'priceModelChecked',
];

describe('ontology/graphlist.ttl', () => {
  it('resolves relative IRIs to the configured namespace', () => {
    expect(typeOf(ontologyIri)).toContain(NS.owl + 'Ontology');
    expect(typeOf(ns + 'Selection')).toContain(NS.owl + 'Class');
  });

  it('has the required ontology header (Req 2.6, 2.13, 2.14)', () => {
    expect(objects(ontologyIri, NS.owl + 'versionInfo')).toHaveLength(1);
    expect(objects(ontologyIri, NS.dcterms + 'title')).toHaveLength(1);
    expect(objects(ontologyIri, NS.dcterms + 'creator')).toHaveLength(1);
    expect(objects(ontologyIri, NS.dcterms + 'license').map((q) => q.object.value))
      .toEqual(['https://creativecommons.org/licenses/by/4.0/']);
  });

  it.each(CLASSES)('defines class %s as owl:Class with a skos:example (Req 2.1, 2.5, 2.18)', (c) => {
    expect(typeOf(ns + c)).toContain(NS.owl + 'Class');
    expect(objects(ns + c, NS.skos + 'example').length).toBeGreaterThanOrEqual(1);
  });

  it.each(PROPERTIES)('defines property %s as an OWL object or datatype property (Req 2.2, 2.5)', (p) => {
    const t = typeOf(ns + p);
    expect(t.includes(NS.owl + 'ObjectProperty') || t.includes(NS.owl + 'DatatypeProperty')).toBe(true);
  });

  it('labels and comments every defined term in English (Req 2.7)', () => {
    for (const term of [...CLASSES, ...PROPERTIES]) {
      for (const p of ['label', 'comment']) {
        const vals = objects(ns + term, NS.rdfs + p);
        expect(vals.length, `${term} rdfs:${p}`).toBeGreaterThanOrEqual(1);
        expect(vals.some((q) => q.object.termType === 'Literal' && q.object.language === 'en'), `${term} rdfs:${p}@en`).toBe(true);
      }
    }
  });

  it('defines exactly the expected terms, and no rank-like terms (Req 2.4)', () => {
    const defined = new Set(
      quads.filter((q) => q.subject.value.startsWith(ns) && q.predicate.value === NS.rdf + 'type')
        .map((q) => q.subject.value.slice(ns.length)),
    );
    expect([...defined].sort()).toEqual([...CLASSES, ...PROPERTIES].sort());
    for (const t of defined) expect(t).not.toMatch(/rank|position|score|order/i);
  });

  it('states that Selection membership is unordered (Req 2.9)', () => {
    const comment = objects(ns + 'Selection', NS.rdfs + 'comment')[0]?.object.value ?? '';
    expect(comment).toMatch(/unordered/i);
    expect(comment).toMatch(/no relative ranking/i);
  });

  it('contains no blank nodes (Req 5.10, published representation)', () => {
    expect(quads.some((q) => q.subject.termType === 'BlankNode' || q.object.termType === 'BlankNode')).toBe(false);
  });

  it('declares Schema.org/SKOS/DCTERMS alignments for the terms that have equivalents (Req 2.8)', () => {
    const sub = (t: string, p: 'subClassOf' | 'subPropertyOf') => objects(ns + t, NS.rdfs + p).map((q) => q.object.value);
    expect(sub('Category', 'subClassOf')).toContain(NS.skos + 'Concept');
    expect(sub('Topic', 'subClassOf')).toContain(NS.skos + 'Concept');
    expect(sub('Sector', 'subClassOf')).toContain(NS.skos + 'Concept');
    expect(sub('Selection', 'subClassOf')).toContain('https://schema.org/ItemList');
    expect(sub('SelectionEntry', 'subClassOf')).toContain('https://schema.org/ListItem');
    expect(sub('hasEntry', 'subPropertyOf')).toContain('https://schema.org/itemListElement');
    expect(sub('entity', 'subPropertyOf')).toContain('https://schema.org/item');
    expect(sub('source', 'subPropertyOf')).toContain(NS.dcterms + 'source');
  });
});
