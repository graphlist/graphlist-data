import { readFileSync } from 'node:fs';
/** Address rules (task 23.2): what passes. The failing cases are fixtures in fixtures/invalid.ts. */
import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { validateRepository, type Finding } from '../src/validate.ts';
import { britishWords } from '../src/checks/addresses.ts';
import { repoPath } from './helpers.ts';
import { FIXTURE_BASE, FIXTURE_BUILD_DATE, materialize, type InvalidFixture } from './fixtures/materialize.ts';
import { companyList } from './fixtures/invalid.ts';

async function run(files: Record<string, string>, edits: InvalidFixture['edits'] = []): Promise<Finding[]> {
  const { dir, cleanup } = await materialize({ name: 'addresses', breaks: '-', files, edits, expect: [] });
  try {
    const r = await validateRepository({ repoRoot: repoPath(''), dataDir: dir, baseIri: FIXTURE_BASE, buildDate: FIXTURE_BUILD_DATE });
    if (r.stage === 'load') throw new Error(JSON.stringify(r.errors));
    return r.findings;
  } finally {
    await cleanup();
  }
}

describe('address rules: valid cases', () => {
  it('accepts a country version with an ISO code, a matching graphlist:countryCode and skos:broader', async () => {
    expect(await run({
      'categories/companies/ai/de.ttl': companyList('companies/ai/de'),
      'categories/companies/ai/gb.ttl': companyList('companies/ai/gb'),
    })).toEqual([]);
  });

  it('accepts digits and words that only contain a banned word (laptop, rooftop, 3d)', async () => {
    expect(await run({
      'categories/companies/laptops.ttl': companyList('companies/laptops'),
      'categories/companies/3d-printing.ttl': companyList('companies/3d-printing'),
    })).toEqual([]);
  });

  it('accepts a schema:Corporation under /company/ (a subclass of Organization)', async () => {
    // cobalt-cloud in the valid fixture is a schema:Corporation
    expect(await run({})).toEqual([]);
  });

  it('accepts the same slug under different types', async () => {
    const findings = await run({
      'entities/book/acme-robotics.ttl': '</book/acme-robotics#id> a schema:Book ;\n    schema:name "Acme Robotics, the book"@en ;\n    owl:sameAs <http://www.wikidata.org/entity/Q9960010> .\n',
    });
    expect(findings.filter((f) => f.severity === 'violation')).toEqual([]);
  });
});

describe('british spelling', () => {
  it.each([
    ['tyres', 'tires'], ['aluminium', 'aluminum'], ['jewellery', 'jewelry'], ['synthetic-fibres', 'fibers'],
    ['theatre-companies', 'theater'], ['tunnelling', 'tunneling'], ['event-organisers', 'organizers'],
    ['defence', 'defense'], ['paediatrics', 'pediatrics'], ['colour', 'color'], ['data-centres', 'centers'],
  ])('flags %s (→ %s)', (slug, american) => {
    expect(britishWords(slug).map((x) => x.american)).toContain(american);
  });

  it.each(['enterprise', 'exercise', 'cruise-lines', 'franchise', 'advertising', 'merchandise', 'expertise', 'tires', 'theater', 'four', 'tour-operators', 'hour', 'aerospace', 'travel', 'models', 'premise'])(
    'does not flag %s',
    (slug) => expect(britishWords(slug)).toEqual([]),
  );

  it('finds no British spellings in list or sector slugs of the real data', async () => {
    const r = await validateRepository({ repoRoot: repoPath(''), buildDate: new Date().toISOString().slice(0, 10) }); // real data: today's date
    expect(r.ok).toBe(true);
    const findings = r.stage === 'validate' ? r.findings : [];
    // Only thing slugs may keep a British spelling, from the thing's own name (e.g. Airbus Defence and Space), as a warning.
    expect(findings.filter((f) => f.check === 'british-spelling' && f.severity === 'violation')).toEqual([]);
    // Other warnings (e.g. app-provider, orphan-entity) are allowed and checked elsewhere.
    const thingTypes = Object.keys(JSON.parse(readFileSync(repoPath('config/graphlist.config.json'), 'utf8')).entityTypes as Record<string, unknown>);
    expect(findings.filter((f) => f.check === 'british-spelling' && f.severity === 'warning').every((f) => thingTypes.some((t) => f.focusNode?.includes(`/${t}/`)))).toBe(true);
  }, 60_000); // validates the whole real dataset, which grows with every list
});

describe('vendor/iso3166-alpha2.json', () => {
  it('has the 249 assigned codes, lowercase, with gb but not uk', async () => {
    const { codes } = JSON.parse(await readFile(repoPath('vendor/iso3166-alpha2.json'), 'utf8')) as { codes: string[] };
    expect(codes).toHaveLength(249);
    expect(codes.every((c) => /^[a-z]{2}$/.test(c))).toBe(true);
    expect(codes).toEqual(expect.arrayContaining(['us', 'gb', 'de', 'ro', 'ai', 'ss', 'cw']));
    expect(codes).not.toContain('uk');
    expect(codes).not.toContain('xk');
  });
});
