import { describe, expect, it } from 'vitest';
import { validateRepository, type Finding } from '../src/validate.ts';
import { CHECKS } from '../src/checks/index.ts';
import { repoPath } from './helpers.ts';
import { FIXTURE_BASE, FIXTURE_BUILD_DATE, materialize, type InvalidFixture } from './fixtures/materialize.ts';
import { CHECK_IDS, INVALID_FIXTURES, app, person } from './fixtures/invalid.ts';

async function run(fixture?: InvalidFixture): Promise<Finding[]> {
  const { dir, cleanup } = await materialize(fixture);
  try {
    const r = await validateRepository({ repoRoot: repoPath(''), dataDir: dir, baseIri: FIXTURE_BASE, buildDate: FIXTURE_BUILD_DATE });
    if (r.stage === 'load') throw new Error(`load failed: ${JSON.stringify(r.errors)}`);
    return r.findings;
  } finally {
    await cleanup();
  }
}

describe('Shape_Validator', () => {
  it('reports nothing at all for the valid fixture', async () => {
    expect(await run()).toEqual([]);
  });

  it('implements every custom check id the fixtures use', () => {
    for (const id of CHECK_IDS) if (id !== 'shacl') expect(Object.keys(CHECKS)).toContain(id);
  });

  it('has a fixture for every custom check', () => {
    const used = new Set(INVALID_FIXTURES.flatMap((f) => f.expect.map((e) => e.check)));
    for (const id of Object.keys(CHECKS)) expect(used, id).toContain(id);
  });

  it.each(INVALID_FIXTURES.map((f) => [f.name, f] as const))('%s: reports exactly the expected problem', async (_name, fixture) => {
    const findings = await run(fixture);
    for (const e of fixture.expect) {
      expect(findings, JSON.stringify(e)).toContainEqual(expect.objectContaining({
        severity: e.severity,
        check: e.check,
        ...(e.focus ? { focusNode: FIXTURE_BASE + e.focus } : {}),
      }));
    }
    // Nothing else breaks: every violation is about a node the fixture expects.
    const allowedFocus = new Set(fixture.expect.map((e) => (e.focus ? FIXTURE_BASE + e.focus : undefined)));
    const unexpected = findings.filter((f) => f.severity === 'violation' && !allowedFocus.has(f.focusNode));
    expect(unexpected).toEqual([]);
    // Warning-only fixtures must not fail the build.
    if (fixture.expect.every((e) => e.severity === 'warning')) {
      expect(findings.filter((f) => f.severity === 'violation')).toEqual([]);
    }
  });

  it('accepts a book author with a person page, without an orphan warning (Req 18.14, 18.15)', async () => {
    const findings = await run({
      name: 'ok-author', breaks: 'none', expect: [],
      edits: [{ file: 'entities/book/clean-pipelines.ttl', find: '    schema:isbn "9780000000011" ;', replace: '    schema:isbn "9780000000011" ;\n    schema:author </person/ada-example#id> ;' }],
      files: { 'entities/person/ada-example.ttl': person('ada-example', 9980001) },
    });
    expect(findings).toEqual([]);
  });

  it('accepts an app with a provider, each price model, and a checked date (Req 18.10, 18.13)', async () => {
    for (const model of ['free', 'freemium', 'paid', 'subscription']) {
      const findings = await run({
        name: `ok-app-${model}`, breaks: 'none', expect: [],
        files: { 'entities/app/zeta-notes.ttl': app('zeta-notes', 9970001, { model, checked: FIXTURE_BUILD_DATE }) },
      });
      // The app is in no list, so the only finding is the orphan warning.
      expect(findings.map((f) => [f.severity, f.check]), model).toEqual([['warning', 'orphan-entity']]);
    }
  });

  it('accepts closeMatch into each allowed classification scheme (Req 18.16)', async () => {
    const targets = ['http://data.europa.eu/cpv/cpv/48730000', 'http://data.europa.eu/esco/isced-f/0613', 'http://id.loc.gov/authorities/genreForms/gf2014026068', 'http://www.wikidata.org/entity/Q571'];
    const findings = await run({
      name: 'ok-close-match', breaks: 'none', expect: [],
      edits: [{ file: 'categories/books/programming.ttl', find: '    graphlist:memberType schema:Book .', replace: `    graphlist:memberType schema:Book ;\n    skos:closeMatch ${targets.map((t) => `<${t}>`).join(' , ')} .` }],
    });
    expect(findings).toEqual([]);
  });

  it('attaches the source file to findings', async () => {
    const fixture = INVALID_FIXTURES.find((f) => f.name === 'short-rationale')!;
    expect((await run(fixture))[0]).toMatchObject({ file: 'data/categories/companies/ai.ttl' });
  });

  it('produces identical output on repeated runs', async () => {
    const fixture = INVALID_FIXTURES.find((f) => f.name === 'broader-cycle')!;
    expect(await run(fixture)).toEqual(await run(fixture));
  });
});
