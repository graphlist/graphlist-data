/**
 * Property 12: Validator soundness on mutations.
 * For any valid dataset and any single rule-breaking mutation, the validator
 * reports a violation naming the mutated node.
 * Validates: Requirements 1.13, 1.14, 5.10, 7.5, 8.11, 8.14, 8.15, 8.16, 11.2, 11.5, 11.7, 11.10
 */
import { beforeAll, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { readFile } from 'node:fs/promises';
import { DataFactory, type Quad } from 'n3';
import { loadGraphSource, loadRepoTurtle } from '../src/loader.ts';
import { definedTerms, validate } from '../src/validate.ts';
import type { GraphlistConfig } from '../src/config.ts';
import { config, repoPath } from './helpers.ts';
import { FIXTURE_BASE, FIXTURE_BUILD_DATE, VALID_DIR } from './fixtures/materialize.ts';

const { namedNode, literal, quad, blankNode } = DataFactory;

let cfg: GraphlistConfig;
let base: Quad[];
let ontology: Quad[];
let shapes: Quad[];
let schemaOrgParents: Record<string, string[]>;
let countryCodes: string[];

const Graphlist = (l: string) => cfg.vocabularyNamespace + l;
const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
const XSD_DATE = 'http://www.w3.org/2001/XMLSchema#date';
const SAME_AS = 'http://www.w3.org/2002/07/owl#sameAs';

beforeAll(async () => {
  cfg = await config();
  const data = await loadGraphSource(VALID_DIR, cfg, FIXTURE_BASE);
  const o = await loadRepoTurtle(repoPath('ontology/graphlist.ttl'), cfg);
  const s = await loadRepoTurtle(repoPath('shapes/graphlist-shapes.ttl'), cfg);
  if (!data.ok || !o.ok || !s.ok) throw new Error('fixtures failed to load');
  base = data.quads;
  ontology = o.quads;
  shapes = s.quads;
  schemaOrgParents = (JSON.parse(await readFile(repoPath('vendor/schemaorg-subclasses.json'), 'utf8')) as { classes: Record<string, string[]> }).classes;
  countryCodes = (JSON.parse(await readFile(repoPath('vendor/iso3166-alpha2.json'), 'utf8')) as { codes: string[] }).codes;
});

const subjectsOf = (qs: Quad[], type: string) => [...new Set(qs.filter((q) => q.predicate.value === RDF_TYPE && q.object.value === type).map((q) => q.subject.value))].sort();
const objectsOf = (qs: Quad[], s: string, p: string) => qs.filter((q) => q.subject.value === s && q.predicate.value === p).map((q) => q.object.value);

type Mutation = { name: string; apply: (qs: Quad[], pick: (n: number) => number) => { quads: Quad[]; focus: string } };

const MUTATIONS: Mutation[] = [
  {
    name: 'remove an entry\'s last citation',
    apply: (qs, pick) => {
      const entries = subjectsOf(qs, Graphlist('SelectionEntry'));
      const e = entries[pick(entries.length)]!;
      return { quads: qs.filter((q) => !(q.subject.value === e && q.predicate.value === Graphlist('citation'))), focus: e };
    },
  },
  {
    name: 'add entries until a Selection has 13',
    apply: (qs, pick) => {
      const sels = subjectsOf(qs, Graphlist('Selection'));
      const sel = sels[pick(sels.length)]!;
      const page = sel.split('#')[0]!;
      const type = objectsOf(qs, objectsOf(qs, sel, Graphlist('forCategory'))[0]!, Graphlist('memberType'))[0]!;
      // Same thing type as the existing members, e.g. /company/… or /book/….
      const firstEntity = objectsOf(qs, objectsOf(qs, sel, Graphlist('hasEntry')).sort()[0]!, Graphlist('entity'))[0]!;
      const typePrefix = firstEntity.slice(0, firstEntity.lastIndexOf('/'));
      const extra: Quad[] = [];
      for (let i = objectsOf(qs, sel, Graphlist('hasEntry')).length; i < 13; i++) {
        const slug = `added-${i}`;
        const entry = namedNode(`${page}#entry-${slug}`);
        const ent = namedNode(`${typePrefix}/${slug}#id`);
        const cit = namedNode(`${page}#citation-${slug}-1`);
        extra.push(
          quad(namedNode(sel), namedNode(Graphlist('hasEntry')), entry),
          quad(entry, namedNode(RDF_TYPE), namedNode(Graphlist('SelectionEntry'))),
          quad(entry, namedNode(Graphlist('entity')), ent),
          quad(entry, namedNode(Graphlist('rationale')), literal('An added entry used only to exceed the entry limit.', 'en')),
          quad(entry, namedNode(Graphlist('citation')), cit),
          quad(cit, namedNode(RDF_TYPE), namedNode(Graphlist('Citation'))),
          quad(cit, namedNode(Graphlist('source')), namedNode('https://example.org/added')),
          quad(cit, namedNode('http://purl.org/dc/terms/title'), literal('Added')),
          quad(cit, namedNode(Graphlist('accessed')), literal('2026-10-01', namedNode(XSD_DATE))),
          quad(ent, namedNode(RDF_TYPE), namedNode(type)),
          quad(ent, namedNode('https://schema.org/name'), literal(slug, 'en')),
          quad(ent, namedNode(SAME_AS), namedNode(`http://www.wikidata.org/entity/Q77${i}${pick(1000)}`)),
        );
      }
      return { quads: [...qs, ...extra], focus: sel };
    },
  },
  {
    name: 'select the same Entity twice in one Selection',
    apply: (qs, pick) => {
      const sels = subjectsOf(qs, Graphlist('Selection'));
      const sel = sels[pick(sels.length)]!;
      const entries = objectsOf(qs, sel, Graphlist('hasEntry')).sort();
      const a = entries[pick(entries.length)]!;
      const others = entries.filter((x) => x !== a);
      const b = others[pick(others.length)]!;
      const target = objectsOf(qs, a, Graphlist('entity'))[0]!;
      return {
        quads: qs.map((q) => (q.subject.value === b && q.predicate.value === Graphlist('entity') ? quad(q.subject, q.predicate, namedNode(target)) : q)),
        focus: sel,
      };
    },
  },
  {
    name: 'add schema:position to an entry',
    apply: (qs, pick) => {
      const entries = subjectsOf(qs, Graphlist('SelectionEntry'));
      const e = entries[pick(entries.length)]!;
      return { quads: [...qs, quad(namedNode(e), namedNode('https://schema.org/position'), literal(String(1 + pick(12)), namedNode('http://www.w3.org/2001/XMLSchema#integer')))], focus: e };
    },
  },
  {
    name: 'attach a blank node',
    apply: (qs, pick) => {
      const subjects = [...new Set(qs.map((q) => q.subject.value))].sort();
      const s = subjects[pick(subjects.length)]!;
      const b = blankNode('mut');
      return { quads: [...qs, quad(namedNode(s), namedNode('https://schema.org/about'), b), quad(b, namedNode('https://schema.org/name'), literal('anonymous'))], focus: s };
    },
  },
  {
    name: 'set a date after the build date',
    apply: (qs, pick) => {
      const dates = qs.filter((q) => q.object.termType === 'Literal' && q.object.datatype.value === XSD_DATE);
      const d = dates[pick(dates.length)]!;
      const future = new Date(Date.parse(FIXTURE_BUILD_DATE) + (1 + pick(3650)) * 86_400_000).toISOString().slice(0, 10);
      return { quads: qs.map((q) => (q === d ? quad(q.subject, q.predicate, literal(future, namedNode(XSD_DATE))) : q)), focus: d.subject.value };
    },
  },
  {
    name: 'misspell a graphlist: property',
    apply: (qs, pick) => {
      const defined = definedTerms(ontology, cfg.vocabularyNamespace);
      const uses = qs.filter((q) => q.predicate.value.startsWith(cfg.vocabularyNamespace));
      const u = uses[pick(uses.length)]!;
      const local = u.predicate.value.slice(cfg.vocabularyNamespace.length);
      const at = pick(local.length);
      let wrong = local.slice(0, at) + local.slice(at + 1); // drop one letter
      if (defined.has(Graphlist(wrong)) || wrong === '') wrong = local + 'x';
      return { quads: qs.map((q) => (q === u ? quad(q.subject, namedNode(Graphlist(wrong)), q.object) : q)), focus: u.subject.value };
    },
  },
  {
    name: 'give two Entities the same Wikidata ID',
    apply: (qs, pick) => {
      const links = qs.filter((q) => q.predicate.value === SAME_AS).sort((a, b) => (a.subject.value < b.subject.value ? -1 : 1));
      const a = links[pick(links.length)]!;
      const others = links.filter((q) => q.subject.value !== a.subject.value);
      const b = others[pick(others.length)]!;
      return { quads: qs.map((q) => (q === b ? quad(q.subject, q.predicate, a.object) : q)), focus: b.subject.value };
    },
  },
];

describe('Property 12: validator soundness on mutations', () => {
  it('reports a violation naming the mutated node for any single mutation', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: MUTATIONS.length - 1 }),
        fc.array(fc.nat(), { minLength: 8, maxLength: 8 }),
        async (which, seeds) => {
          let i = 0;
          const pick = (n: number) => (n <= 0 ? 0 : seeds[i++ % seeds.length]! % n);
          const mutation = MUTATIONS[which]!;
          const { quads, focus } = mutation.apply(base, pick);
          const findings = await validate({ dataset: quads, ontology, shapes, cfg, baseIri: FIXTURE_BASE, buildDate: FIXTURE_BUILD_DATE, schemaOrgParents, countryCodes });
          const named = findings.some((f) => f.severity === 'violation' && f.focusNode === focus);
          if (!named) throw new Error(`"${mutation.name}" on <${focus}> was not reported. Got: ${JSON.stringify(findings.map((f) => [f.check, f.focusNode]))}`);
        },
      ),
      { numRuns: 100 },
    );
  }, 120_000);

  it('the unmutated base dataset has no violations', async () => {
    const findings = await validate({ dataset: base, ontology, shapes, cfg, baseIri: FIXTURE_BASE, buildDate: FIXTURE_BUILD_DATE, schemaOrgParents, countryCodes });
    expect(findings).toEqual([]);
  });
});
