import { beforeAll, describe, expect, it } from 'vitest';
import { Store, type Quad } from 'n3';
import SHACLValidator from 'rdf-validate-shacl';
import { loadGraphSource, loadRepoTurtle, formatLoadErrors } from '../src/loader.ts';
import type { GraphlistConfig } from '../src/config.ts';
import { config, repoPath } from './helpers.ts';
import { FIXTURE_BASE, materialize, type InvalidFixture } from './fixtures/materialize.ts';
import { CHECK_IDS, INVALID_FIXTURES } from './fixtures/invalid.ts';

let cfg: GraphlistConfig;
let shapes: Store;

beforeAll(async () => {
  cfg = await config();
  const s = await loadRepoTurtle(repoPath('shapes/graphlist-shapes.ttl'), cfg);
  if (!s.ok) throw new Error('shapes failed to load');
  shapes = new Store(s.quads);
});

async function load(fixture?: InvalidFixture): Promise<Quad[]> {
  const { dir, cleanup } = await materialize(fixture);
  try {
    const r = await loadGraphSource(dir, cfg, FIXTURE_BASE);
    if (!r.ok) throw new Error(`fixture ${fixture?.name ?? 'valid'} failed to load:\n${formatLoadErrors(r.errors)}`);
    return r.quads;
  } finally {
    await cleanup();
  }
}

async function shacl(quads: Quad[]) {
  const report = await new SHACLValidator(shapes).validate(new Store(quads));
  return report.results.map((r: { severity: { value: string }; focusNode: { value: string } }) => ({
    severity: r.severity.value.endsWith('#Warning') ? 'warning' : 'violation',
    focus: r.focusNode.value,
  }));
}

describe('valid fixture', () => {
  it('loads and passes every SHACL shape with no findings at all', async () => {
    const quads = await load();
    expect(await shacl(quads)).toEqual([]);
  });

  it('covers the cases the validator and site need', async () => {
    const quads = await load();
    const ofType = (t: string) => new Set(quads.filter((q) => q.object.value === t).map((q) => q.subject.value));
    expect(ofType('https://graphlist.net/ontology#Category').size).toBe(3);
    expect(ofType('http://www.w3.org/ns/prov#Person').size).toBe(1);
    expect(ofType('http://www.w3.org/ns/prov#SoftwareAgent').size).toBe(1);
    expect(ofType('https://schema.org/Corporation').size).toBe(1); // subclass of the member type
    expect(quads.some((q) => q.predicate.value === 'https://graphlist.net/ontology#previousSlug')).toBe(true);
    expect(quads.some((q) => /[ÅÉ]/.test(q.object.value))).toBe(true); // diacritics for collation tests
    // an entity in two categories
    const refs = quads.filter((q) => q.predicate.value === 'https://graphlist.net/ontology#entity' && q.object.value.endsWith('/angstrom-labs#id'));
    expect(refs).toHaveLength(2);
  });
});

describe('invalid fixtures', () => {
  it('have unique names and only known check ids', () => {
    const names = INVALID_FIXTURES.map((f) => f.name);
    expect(new Set(names).size).toBe(names.length);
    for (const f of INVALID_FIXTURES) {
      expect(f.expect.length, f.name).toBeGreaterThan(0);
      for (const e of f.expect) expect(CHECK_IDS, `${f.name}: ${e.check}`).toContain(e.check);
    }
  });

  it.each(INVALID_FIXTURES.map((f) => [f.name, f] as const))('%s applies cleanly and still loads', async (_name, fixture) => {
    await expect(load(fixture)).resolves.toBeDefined();
  });

  it.each(INVALID_FIXTURES.filter((f) => f.expect.some((e) => e.check === 'shacl')).map((f) => [f.name, f] as const))(
    '%s already produces its expected SHACL finding',
    async (_name, fixture) => {
      const results = await shacl(await load(fixture));
      for (const e of fixture.expect.filter((x) => x.check === 'shacl')) {
        expect(results).toContainEqual({ severity: e.severity, focus: FIXTURE_BASE + e.focus });
      }
    },
  );
});
