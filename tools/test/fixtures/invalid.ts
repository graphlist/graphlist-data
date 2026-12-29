/**
 * One invalid fixture per validation rule. Each is a minimal change to the
 * valid set (fixtures/valid/), named after the rule it breaks, with the
 * findings the Shape_Validator must report.
 *
 * Contract used by the validator tests (task 5.4):
 *  - every expected finding is reported, with the given severity, check and focus;
 *  - every reported violation has a focus listed in `expect` (or is dataset-level
 *    when a dataset-level finding is expected), so the change breaks nothing else.
 * Warnings not listed (for example orphaned entities caused by the change) are allowed.
 */
import type { InvalidFixture } from './materialize.ts';

const AI = 'categories/companies/ai.ttl';
const EU = 'categories/companies/european-tech.ttl';
const PB = 'categories/books/programming.ttl';

const v = (check: string, focus?: string) => ({ severity: 'violation' as const, check, ...(focus ? { focus } : {}) });
const w = (check: string, focus?: string) => ({ severity: 'warning' as const, check, ...(focus ? { focus } : {}) });

const org = (slug: string, q: number) =>
  `</company/${slug}#id> a schema:Organization ;\n    schema:name "${slug}"@en ;\n    owl:sameAs <http://www.wikidata.org/entity/Q${q}> .\n`;

// Seven extra entities and entries, to push ai-companies from 6 to 13 entries.
const EXTRA = ['echo', 'foxtrot', 'golf', 'hotel', 'india', 'juliet', 'kilo'].map((s) => `extra-${s}`);
const extraEntries = EXTRA.map((s) => `
</companies/ai#entry-${s}> a graphlist:SelectionEntry ;
    graphlist:entity </company/${s}#id> ;
    graphlist:rationale "An additional company used only to exceed the twelve entry limit."@en ;
    graphlist:citation </companies/ai#citation-${s}-1> .
</companies/ai#citation-${s}-1> a graphlist:Citation ;
    graphlist:source <https://example.org/lists/ai-50> ;
    dcterms:title "Example AI 50 (2026)" ;
    graphlist:accessed "2026-10-15"^^xsd:date .`).join('\n');

const vltavaBlock = `
</companies/european-tech#entry-vltava-labs> a graphlist:SelectionEntry ;
    graphlist:entity </company/vltava-labs#id> ;
    graphlist:rationale "Produces privacy-first analytics software used by public institutions."@en ;
    graphlist:citation </companies/european-tech#citation-vltava-labs-1> .

</companies/european-tech#citation-vltava-labs-1> a graphlist:Citation ;
    graphlist:source <https://example.org/lists/eu-tech-100> ;
    dcterms:title "Example EU Tech 100 (2026)" ;
    graphlist:accessed "2026-09-10"^^xsd:date .
`;

/** An app thing provided by zeta-systems, optionally with a price model and checked date. */
export const app = (slug: string, q: number, o: { provider?: boolean; model?: string; checked?: string } = {}) =>
  `</app/${slug}#id> a schema:SoftwareApplication ;\n    schema:name "${slug}"@en ;\n` +
  (o.provider === false ? '' : '    schema:provider </company/zeta-systems#id> ;\n') +
  (o.model ? `    graphlist:priceModel "${o.model}" ;\n` : '') +
  (o.checked ? `    graphlist:priceModelChecked "${o.checked}"^^xsd:date ;\n` : '') +
  `    owl:sameAs <http://www.wikidata.org/entity/Q${q}> .\n`;

export const person = (slug: string, q: number) =>
  `</person/${slug}#id> a schema:Person ;\n    schema:name "${slug}"@en ;\n    owl:sameAs <http://www.wikidata.org/entity/Q${q}> .\n`;

const FIVE = ['acme-robotics', 'angstrom-labs', 'bluefin-ai', 'cobalt-cloud', 'delta-dynamics'];

/**
 * A complete, otherwise valid company list at `path` ("companies/x" or "companies/x/de"),
 * selecting five existing fixture companies. Country versions get graphlist:countryCode and
 * skos:broader the worldwide list unless told otherwise.
 */
export function companyList(path: string, opts: { countryCode?: string | null; broader?: boolean } = {}): string {
  const [topic, slug, country] = path.split('/');
  const code = opts.countryCode === undefined ? country : opts.countryCode;
  const extra = [
    ...(code ? [`    graphlist:countryCode "${code}" ;`] : []),
    ...(country && opts.broader !== false ? [`    skos:broader </${topic}/${slug}#id> ;`] : []),
  ].join('\n');
  return `</${path}#id> a graphlist:Category ;
    skos:prefLabel "Test list ${path}"@en ;
    schema:description "A fixture list used to test address rules."@en ;
    graphlist:topic </${topic}#id> ;
${extra ? extra + '\n' : ''}    graphlist:memberType schema:Organization .

</${path}#selection> a graphlist:Selection ;
    graphlist:forCategory </${path}#id> ;
    graphlist:inclusionCriteria "Fixture companies chosen only to give this test list the minimum five entries it needs."@en ;
    prov:wasAttributedTo </about#curator-editor> ;
    dcterms:created "2026-10-01"^^xsd:date ;
    schema:lastReviewed "2026-10-01"^^xsd:date ;
    graphlist:hasEntry ${FIVE.map((s) => `</${path}#entry-${s}>`).join(' , ')} .
${FIVE.map((s) => `
</${path}#entry-${s}> a graphlist:SelectionEntry ;
    graphlist:entity </company/${s}#id> ;
    graphlist:rationale "A fixture company included only to test the address rules."@en ;
    graphlist:citation </${path}#citation-${s}-1> .
</${path}#citation-${s}-1> a graphlist:Citation ;
    graphlist:source <https://example.org/lists/${s}> ;
    dcterms:title "Example source" ;
    graphlist:accessed "2026-10-01"^^xsd:date .`).join('\n')}
`;
}

export const INVALID_FIXTURES: InvalidFixture[] = [
  // ------------------------------------------------------------ SHACL rules
  {
    name: 'too-few-entries',
    breaks: 'Req 1.14',
    edits: [
      { file: EU, find: ' ,\n                 </companies/european-tech#entry-vltava-labs> .', replace: ' .' },
      { file: EU, find: vltavaBlock, replace: '' },
    ],
    expect: [v('shacl', '/companies/european-tech#selection')],
  },
  {
    name: 'too-many-entries',
    breaks: 'Req 1.14',
    edits: [{
      file: AI,
      find: '</companies/ai#entry-zeta-systems> .\n\n</companies/ai#source-1>',
      replace: `</companies/ai#entry-zeta-systems> ,\n${EXTRA.map((s) => `                 </companies/ai#entry-${s}>`).join(' ,\n')} .\n\n</companies/ai#source-1>`,
    }, { file: AI, find: '# FIXTURE: fictional test data, not real recommendations.\n', replace: `# FIXTURE\n${extraEntries}\n` }],
    files: Object.fromEntries(EXTRA.map((s, i) => [`entities/company/${s}.ttl`, org(s, 9950000 + i)])),
    expect: [v('shacl', '/companies/ai#selection')],
  },
  {
    name: 'too-many-selection-citations',
    breaks: 'Req 8.7, 8.8',
    edits: [{
      file: AI,
      find: 'graphlist:citation </companies/ai#source-1> , </companies/ai#source-2> ;',
      replace: 'graphlist:citation </companies/ai#source-1> , </companies/ai#source-2> , </companies/ai#source-3> , </companies/ai#source-4> ;',
    }, {
      file: AI,
      find: '# FIXTURE: fictional test data, not real recommendations.\n',
      replace: [3, 4].map((n) => `</companies/ai#source-${n}> a graphlist:Citation ;\n    graphlist:source <https://example.org/lists/extra-${n}> ;\n    dcterms:title "Extra list ${n}" ;\n    graphlist:accessed "2026-10-15"^^xsd:date .\n`).join(''),
    }],
    expect: [v('shacl', '/companies/ai#selection')],
  },
  {
    name: 'entry-missing-citation',
    breaks: 'Req 8.10, 8.11',
    edits: [{ file: AI, find: ' ;\n    graphlist:citation </companies/ai#citation-bluefin-ai-1> .', replace: ' .' }],
    expect: [v('shacl', '/companies/ai#entry-bluefin-ai')],
  },
  {
    name: 'short-rationale',
    breaks: 'Req 8.9',
    edits: [{ file: AI, find: '"Leads in speech models for low-resource languages, with published benchmarks."@en', replace: '"Good speech models."@en' }],
    expect: [v('shacl', '/companies/ai#entry-bluefin-ai')],
  },
  {
    name: 'short-inclusion-criteria',
    breaks: 'Req 8.2',
    edits: [{
      file: EU,
      find: 'graphlist:inclusionCriteria "Technology companies headquartered in Europe that are recognized by at least one independent European technology ranking or award."@en',
      replace: 'graphlist:inclusionCriteria "European tech companies."@en',
    }],
    expect: [v('shacl', '/companies/european-tech#selection')],
  },
  {
    name: 'curator-wrong-type',
    breaks: 'Req 8.4',
    edits: [{ file: 'curators/editor.ttl', find: 'a prov:Person', replace: 'a schema:Person' }],
    expect: [v('shacl', '/about#curator-editor')],
  },
  {
    name: 'missing-last-reviewed',
    breaks: 'Req 8.6',
    edits: [{ file: PB, find: '    schema:lastReviewed "2026-10-01"^^xsd:date ;\n', replace: '' }],
    expect: [v('shacl', '/books/programming#selection')],
  },
  {
    name: 'description-too-long',
    breaks: 'Req 8.1',
    edits: [{
      file: PB,
      find: '"Books that teach durable programming skills, from fundamentals to system design."@en',
      replace: `"${'A very long description. '.repeat(7)}"@en`,
    }],
    expect: [v('shacl', '/books/programming#id')],
  },
  {
    name: 'position-on-entry',
    breaks: 'Req 6.4, 8.16',
    edits: [{ file: AI, find: '# FIXTURE: fictional test data, not real recommendations.\n', replace: '</companies/ai#entry-acme-robotics> schema:position 1 .\n' }],
    expect: [v('shacl', '/companies/ai#entry-acme-robotics')],
  },
  {
    name: 'non-canonical-sameas',
    breaks: 'Req 7.4',
    edits: [{ file: 'entities/company/acme-robotics.ttl', find: '<http://www.wikidata.org/entity/Q9900101>', replace: '<https://www.wikidata.org/wiki/Q9900101>' }],
    expect: [v('shacl', '/company/acme-robotics#id')],
  },
  {
    name: 'two-wikidata-links',
    breaks: 'Req 7.1',
    edits: [{ file: 'entities/company/acme-robotics.ttl', find: '<http://www.wikidata.org/entity/Q9900101> .', replace: '<http://www.wikidata.org/entity/Q9900101> , <http://www.wikidata.org/entity/Q9999999> .' }],
    expect: [v('shacl', '/company/acme-robotics#id')],
  },
  {
    name: 'isbn-with-hyphens',
    breaks: 'Req 7.10',
    edits: [{ file: 'entities/book/clean-pipelines.ttl', find: '"9780000000011"', replace: '"978-0-00-000001-1"' }],
    expect: [v('shacl', '/book/clean-pipelines#id')],
  },
  {
    name: 'narrower-used',
    breaks: 'Req 13.3',
    edits: [{ file: PB, find: '    graphlist:memberType schema:Book .', replace: '    graphlist:memberType schema:Book ;\n    skos:narrower </companies/ai#id> .' }],
    expect: [v('shacl', '/books/programming#id')],
  },
  {
    name: 'citation-missing-title',
    breaks: 'Req 8.12',
    edits: [{
      file: AI,
      find: '</companies/ai#citation-zeta-systems-1> a graphlist:Citation ;\n    graphlist:source <https://example.org/lists/ai-50> ;\n    dcterms:title "Example AI 50 (2026)" ;',
      replace: '</companies/ai#citation-zeta-systems-1> a graphlist:Citation ;\n    graphlist:source <https://example.org/lists/ai-50> ;',
    }],
    expect: [v('shacl', '/companies/ai#citation-zeta-systems-1')],
  },
  {
    name: 'related-target-missing',
    breaks: 'Req 13.4',
    edits: [{ file: AI, find: 'skos:related </books/programming#id>', replace: 'skos:related </companies/no-such-category#id>' }],
    expect: [v('shacl', '/companies/ai#id')],
  },

  // ------------------------------------------------------------ warnings only
  {
    name: 'missing-wikidata',
    breaks: 'Req 7.3 (warning)',
    edits: [{ file: 'entities/company/delta-dynamics.ttl', find: ' ;\n    owl:sameAs <http://www.wikidata.org/entity/Q9900105> .', replace: ' .' }],
    expect: [w('shacl', '/company/delta-dynamics#id')],
  },
  {
    name: 'orphan-entity',
    breaks: 'Req 3.19 (warning)',
    files: { 'entities/company/lonely-co.ttl': org('lonely-co', 9960001) },
    expect: [w('orphan-entity', '/company/lonely-co#id')],
  },

  // ------------------------------------------------------------ custom checks
  {
    name: 'too-few-categories',
    breaks: 'Req 1.12',
    delete: [EU],
    expect: [v('category-count')],
  },
  {
    name: 'category-without-selection',
    breaks: 'Req 1.13',
    edits: [{ file: PB, find: '    graphlist:forCategory </books/programming#id> ;\n', replace: '' }],
    expect: [v('selection-per-category', '/books/programming#id'), v('shacl', '/books/programming#selection')],
  },
  {
    name: 'duplicate-entity-in-selection',
    breaks: 'Req 8.15',
    edits: [{
      file: AI,
      find: '    graphlist:entity </company/zeta-systems#id> ;',
      replace: '    graphlist:entity </company/acme-robotics#id> ;',
    }],
    expect: [v('entity-once-per-selection', '/companies/ai#selection'), v('entry-iri', '/companies/ai#entry-zeta-systems')],
  },
  {
    name: 'dangling-entity',
    breaks: 'Req 11.8',
    delete: ['entities/company/zeta-systems.ttl'],
    expect: [v('entity-exists', '/companies/ai#entry-zeta-systems'), v('shacl', '/company/zeta-systems#id')],
  },
  {
    name: 'undefined-term',
    breaks: 'Req 11.10',
    edits: [{ file: AI, find: 'graphlist:rationale "Operates', replace: 'graphlist:rationle "Operates' }],
    expect: [v('undefined-term', '/companies/ai#entry-cobalt-cloud'), v('shacl', '/companies/ai#entry-cobalt-cloud')],
  },
  {
    name: 'slug-collision',
    breaks: 'Req 3.17, 11.9',
    edits: [{ file: 'entities/company/acme-robotics.ttl', find: '    schema:url <https://acme-robotics.example> ;\n', replace: '    schema:url <https://acme-robotics.example> ;\n    graphlist:previousSlug "bluefin-ai" ;\n' }],
    expect: [v('slug-collision', '/company/acme-robotics#id')],
  },
  {
    name: 'previous-topic-collision',
    breaks: 'Req 3.17, 11.9 (list moved to another topic: its old address is another list\'s current one)',
    edits: [{ file: 'categories/books/programming.ttl', find: '    graphlist:topic </books#id> ;\n', replace: '    graphlist:topic </books#id> ;\n    graphlist:previousTopic "companies" ;\n    graphlist:previousSlug "ai" ;\n' }],
    expect: [v('slug-collision', '/books/programming#id')],
  },
  {
    name: 'previous-type-collision',
    breaks: 'Req 3.17, 11.9 (type-change redirect, task 23.1)',
    edits: [{ file: 'entities/company/acme-robotics.ttl', find: '    schema:url <https://acme-robotics.example> ;\n', replace: '    schema:url <https://acme-robotics.example> ;\n    graphlist:previousType "book" ;\n    graphlist:previousSlug "clean-pipelines" ;\n' }],
    expect: [v('slug-collision', '/company/acme-robotics#id')],
  },
  {
    name: 'member-type-mismatch',
    breaks: 'Req 6.7',
    edits: [{ file: 'entities/company/zeta-systems.ttl', find: 'a schema:Organization', replace: 'a schema:Book' }],
    expect: [v('member-type', '/companies/ai#entry-zeta-systems'), v('entity-type', '/company/zeta-systems#id')],
  },
  {
    name: 'shared-wikidata',
    breaks: 'Req 7.5',
    edits: [{ file: 'entities/company/bluefin-ai.ttl', find: 'Q9900103', replace: 'Q9900101' }],
    expect: [v('sameas-unique', '/company/acme-robotics#id'), v('sameas-unique', '/company/bluefin-ai#id')],
  },
  {
    name: 'blank-node',
    breaks: 'Req 5.10',
    edits: [{ file: AI, find: '# FIXTURE: fictional test data, not real recommendations.\n', replace: '</companies/ai#entry-acme-robotics> schema:about [ schema:name "anonymous" ] .\n' }],
    expect: [v('no-blank-nodes', '/companies/ai#entry-acme-robotics')],
  },
  {
    name: 'future-date',
    breaks: 'Req 8.14',
    edits: [{ file: PB, find: 'schema:lastReviewed "2026-10-01"^^xsd:date', replace: 'schema:lastReviewed "2099-01-01"^^xsd:date' }],
    expect: [v('date-rules', '/books/programming#selection')],
  },
  {
    name: 'reviewed-before-created',
    breaks: 'Req 8.6',
    edits: [{ file: EU, find: 'schema:lastReviewed "2026-09-10"^^xsd:date', replace: 'schema:lastReviewed "2026-09-01"^^xsd:date' }],
    expect: [v('date-rules', '/companies/european-tech#selection')],
  },
  {
    name: 'broader-cycle',
    breaks: 'Req 13.4',
    edits: [
      { file: AI, find: 'skos:related </books/programming#id> .', replace: 'skos:related </books/programming#id> ;\n    skos:broader </books/programming#id> .' },
      { file: PB, find: '    graphlist:memberType schema:Book .', replace: '    graphlist:memberType schema:Book ;\n    skos:broader </companies/ai#id> .' },
    ],
    expect: [v('broader-cycle', '/companies/ai#id'), v('broader-cycle', '/books/programming#id')],
  },
  {
    name: 'todo-citation-title',
    breaks: 'Req 8.12, 8.13',
    edits: [{
      file: AI,
      find: '</companies/ai#citation-zeta-systems-1> a graphlist:Citation ;\n    graphlist:source <https://example.org/lists/ai-50> ;\n    dcterms:title "Example AI 50 (2026)" ;',
      replace: '</companies/ai#citation-zeta-systems-1> a graphlist:Citation ;\n    graphlist:source <https://example.org/lists/ai-50> ;\n    dcterms:title "TODO" ;',
    }],
    expect: [v('todo-title', '/companies/ai#citation-zeta-systems-1')],
  },
  {
    name: 'rank-property',
    breaks: 'Req 8.16',
    edits: [{ file: AI, find: '# FIXTURE: fictional test data, not real recommendations.\n', replace: '</companies/ai#entry-acme-robotics> <https://example.org/vocab#rank> 1 .\n' }],
    expect: [v('no-rank', '/companies/ai#entry-acme-robotics')],
  },
  {
    name: 'citation-iri-mismatch',
    breaks: 'Req 5.11',
    edits: [{ file: AI, find: '    graphlist:citation </companies/ai#citation-bluefin-ai-1> .', replace: '    graphlist:citation </companies/ai#citation-acme-robotics-1> .' }],
    expect: [v('citation-iri', '/companies/ai#entry-bluefin-ai')],
  },
  // ------------------------------------------------------------ address rules (task 23.2)
  {
    name: 'list-slug-with-best-top-year',
    breaks: 'Slug rule 3',
    files: { 'categories/companies/top-ai-2026.ttl': companyList('companies/top-ai-2026') },
    expect: [v('list-slug-words', '/companies/top-ai-2026#id')],
  },
  {
    name: 'list-slug-is-a-topic',
    breaks: 'Slug rule 6',
    files: { 'categories/companies/books.ttl': companyList('companies/books') },
    expect: [v('reserved-slug', '/companies/books#id')],
  },
  {
    name: 'list-slug-is-a-page-name',
    breaks: 'Slug rule 6',
    files: { 'categories/companies/about.ttl': companyList('companies/about') },
    expect: [v('reserved-slug', '/companies/about#id')],
  },
  {
    name: 'list-slug-is-a-sector-in-another-topic',
    breaks: 'Slug rule 6',
    files: { 'categories/books/technology.ttl': companyList('books/technology') },
    expect: [v('reserved-slug', '/books/technology#id')],
  },
  {
    name: 'sector-slug-is-a-type',
    breaks: 'Slug rule 6',
    files: { 'sectors/companies/company.ttl': '</companies/company#id> a graphlist:Sector ;\n    skos:prefLabel "Company"@en ;\n    schema:description "A badly named sector."@en ;\n    graphlist:topic </companies#id> .\n' },
    expect: [v('reserved-slug', '/companies/company#id')],
  },
  {
    name: 'country-not-iso',
    breaks: 'ISO country codes at the third level',
    files: { 'categories/companies/ai/uk.ttl': companyList('companies/ai/uk') },
    expect: [v('country-level', '/companies/ai/uk#id')],
  },
  {
    name: 'country-code-mismatch',
    breaks: 'ISO country codes at the third level',
    files: { 'categories/companies/ai/de.ttl': companyList('companies/ai/de', { countryCode: 'fr' }) },
    expect: [v('country-level', '/companies/ai/de#id')],
  },
  {
    name: 'country-without-broader',
    breaks: 'Country versions link to the worldwide list',
    files: { 'categories/companies/ai/de.ttl': companyList('companies/ai/de', { broader: false }) },
    expect: [v('country-level', '/companies/ai/de#id')],
  },
  {
    name: 'country-code-on-worldwide-list',
    breaks: 'ISO country codes at the third level only',
    edits: [{ file: EU, find: '    graphlist:memberType schema:Organization .', replace: '    graphlist:countryCode "de" ;\n    graphlist:memberType schema:Organization .' }],
    expect: [v('country-level', '/companies/european-tech#id')],
  },
  {
    name: 'type-does-not-match-address',
    breaks: 'Type matches address',
    edits: [{ file: 'entities/company/zeta-systems.ttl', find: 'a schema:Organization', replace: 'a schema:CollegeOrUniversity' }],
    expect: [v('entity-type', '/company/zeta-systems#id')],
  },
  {
    name: 'thing-slug-with-legal-form',
    breaks: 'Slug rule 8',
    files: { 'entities/company/lonely-inc.ttl': org('lonely-inc', 9960002) },
    expect: [v('legal-form', '/company/lonely-inc#id'), w('orphan-entity', '/company/lonely-inc#id')],
  },
  {
    name: 'list-slug-british-spelling',
    breaks: 'Slug rule 1',
    files: { 'categories/companies/tyres.ttl': companyList('companies/tyres') },
    expect: [v('british-spelling', '/companies/tyres#id')],
  },
  {
    name: 'thing-slug-british-spelling',
    breaks: 'Slug rule 1 (warning: thing slugs follow the thing\'s own name)',
    files: { 'entities/company/colour-works.ttl': org('colour-works', 9960003) },
    expect: [w('british-spelling', '/company/colour-works#id'), w('orphan-entity', '/company/colour-works#id')],
  },
  // ------------------------------------------------------------ topic machinery (task 24.3)
  {
    name: 'close-match-outside-schemes',
    breaks: 'Req 18.16',
    edits: [{ file: 'sectors/companies/technology.ttl', find: '<http://data.europa.eu/ux2/nace2.1/K>', replace: '<https://example.org/my-own-codes/tech>' }],
    expect: [v('classification-scheme', '/companies/technology#id')],
  },
  {
    name: 'close-match-on-list-outside-schemes',
    breaks: 'Req 18.16',
    edits: [{ file: PB, find: '    graphlist:memberType schema:Book .', replace: '    graphlist:memberType schema:Book ;\n    skos:closeMatch <https://www.amazon.com/books-used-books-textbooks> .' }],
    expect: [v('classification-scheme', '/books/programming#id')],
  },
  {
    name: 'app-without-provider',
    breaks: 'Req 18.13 (warning)',
    files: { 'entities/app/zeta-notes.ttl': app('zeta-notes', 9970001, { provider: false }) },
    expect: [w('app-provider', '/app/zeta-notes#id')],
  },
  {
    name: 'price-model-unknown-value',
    breaks: 'Req 18.10, 18.11',
    files: { 'entities/app/zeta-notes.ttl': app('zeta-notes', 9970001, { model: 'cheap', checked: '2026-10-01' }) },
    expect: [v('shacl', '/app/zeta-notes#id')],
  },
  {
    name: 'price-model-without-date',
    breaks: 'Req 18.10, 18.11',
    files: { 'entities/app/zeta-notes.ttl': app('zeta-notes', 9970001, { model: 'freemium' }) },
    expect: [v('price-model', '/app/zeta-notes#id')],
  },
  {
    name: 'price-model-date-without-model',
    breaks: 'Req 18.10',
    files: { 'entities/app/zeta-notes.ttl': app('zeta-notes', 9970001, { checked: '2026-10-01' }) },
    expect: [v('price-model', '/app/zeta-notes#id')],
  },
  {
    name: 'price-model-future-date',
    breaks: 'Req 18.11',
    files: { 'entities/app/zeta-notes.ttl': app('zeta-notes', 9970001, { model: 'free', checked: '2099-01-01' }) },
    expect: [v('price-model', '/app/zeta-notes#id')],
  },
  {
    name: 'price-model-on-company',
    breaks: 'Req 18.10',
    edits: [{ file: 'entities/company/acme-robotics.ttl', find: '    schema:url <https://acme-robotics.example> ;\n', replace: '    schema:url <https://acme-robotics.example> ;\n    graphlist:priceModel "free" ;\n    graphlist:priceModelChecked "2026-10-01"^^xsd:date ;\n' }],
    expect: [v('price-model', '/company/acme-robotics#id')],
  },
  {
    name: 'author-not-a-person',
    breaks: 'Req 18.14',
    edits: [{ file: 'entities/book/clean-pipelines.ttl', find: '    schema:isbn "9780000000011" ;', replace: '    schema:isbn "9780000000011" ;\n    schema:author </company/acme-robotics#id> ;' }],
    expect: [v('shacl', '/company/acme-robotics#id')],
  },
  {
    name: 'author-without-name',
    breaks: 'Req 18.14',
    edits: [{ file: 'entities/book/clean-pipelines.ttl', find: '    schema:isbn "9780000000011" ;', replace: '    schema:isbn "9780000000011" ;\n    schema:author </person/ada-example#id> ;' }],
    files: { 'entities/person/ada-example.ttl': '</person/ada-example#id> a schema:Person ;\n    owl:sameAs <http://www.wikidata.org/entity/Q9980001> .\n' },
    expect: [v('shacl', '/person/ada-example#id')],
  },
  {
    name: 'person-not-an-author',
    breaks: 'Req 18.15 (warning)',
    files: { 'entities/person/ada-example.ttl': person('ada-example', 9980001) },
    expect: [w('orphan-entity', '/person/ada-example#id')],
  },
  {
    name: 'entry-not-in-selection',
    breaks: 'Req 3.5, 1.14',
    edits: [{ file: AI, find: ' ,\n                 </companies/ai#entry-zeta-systems> .', replace: ' .' }],
    expect: [v('entry-in-selection', '/companies/ai#entry-zeta-systems')],
  },
];

/** Every check id a fixture may expect; task 5 must implement each custom one. */
export const CHECK_IDS = [
  'shacl', 'category-count', 'selection-per-category', 'entity-once-per-selection', 'entry-iri',
  'entry-in-selection', 'citation-iri', 'entity-exists', 'undefined-term', 'slug-collision', 'member-type',
  'sameas-unique', 'no-blank-nodes', 'date-rules', 'broader-cycle', 'todo-title', 'no-rank', 'orphan-entity',
  'list-slug-words', 'reserved-slug', 'country-level', 'entity-type', 'legal-form', 'british-spelling',
  'classification-scheme', 'app-provider', 'price-model',
] as const;
