import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { formatLoadErrors, loadGraphSource, loadRepoTurtle, type LoadError } from '../src/loader.ts';
import type { GraphlistConfig } from '../src/config.ts';
import { config, repoPath } from './helpers.ts';

const BASE = 'https://graphlist.net';
let cfg: GraphlistConfig;
const dirs: string[] = [];

beforeAll(async () => {
  cfg = await config();
});

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

/** Creates a temporary data/ directory with the given files (string or raw bytes). */
async function dataDir(files: Record<string, string | Buffer>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'graphlist-loader-'));
  dirs.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, rel)), { recursive: true });
    await writeFile(join(dir, rel), content);
  }
  return dir;
}

const entity = (slug: string, name = slug) =>
  `</company/${slug}#id> a schema:Organization ;\n  schema:name "${name}"@en .\n`;

async function errorsFor(files: Record<string, string | Buffer>): Promise<LoadError[]> {
  const r = await loadGraphSource(await dataDir(files), cfg, BASE);
  if (r.ok) throw new Error('expected load to fail');
  return r.errors;
}

describe('Graph_Loader', () => {
  it('loads nested files, injects prefixes, and resolves relative IRIs (Req 1.4, 1.15)', async () => {
    const r = await loadGraphSource(await dataDir({
      'entities/company/anthropic.ttl': entity('anthropic', 'Anthropic'),
      'curators/editor.ttl': '</about#curator-editor> a prov:Person ; schema:name "Editor" .\n',
      'topics/companies.ttl': '</companies#id> a graphlist:Topic .\n',
      'sectors/companies/technology.ttl': '</companies/technology#id> a graphlist:Sector .\n',
      'categories/companies/ai.ttl': `</companies/ai#id> a graphlist:Category .
</companies/ai#selection> graphlist:forCategory </companies/ai#id> .
</companies/ai#entry-anthropic> graphlist:entity </company/anthropic#id> .
</companies/ai#citation-anthropic-1> graphlist:accessed "2026-10-01"^^xsd:date .
</companies/ai#source-1> dcterms:title "List" .\n`,
      'categories/companies/ai/de.ttl': '</companies/ai/de#id> a graphlist:Category ; skos:broader </companies/ai#id> .\n',
    }), cfg, BASE);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const subjects = new Set(r.quads.map((q) => q.subject.value));
    expect(subjects).toContain('https://graphlist.net/company/anthropic#id');
    expect(subjects).toContain('https://graphlist.net/companies/ai#entry-anthropic');
    expect(subjects).toContain('https://graphlist.net/companies/ai/de#id');
    expect(subjects).toContain('https://graphlist.net/companies/technology#id');
    expect(subjects).toContain('https://graphlist.net/companies#id');
    const name = r.quads.find((q) => q.predicate.value === 'https://schema.org/name' && q.subject.value.endsWith('anthropic#id'));
    expect(name?.object.value).toBe('Anthropic');
    expect(r.subjectFiles.get('https://graphlist.net/company/anthropic#id')).toBe('data/entities/company/anthropic.ttl');
  });

  it('uses the configured Base_IRI, so the same files work on any deployment (Req 1.15)', async () => {
    const dir = await dataDir({ 'entities/company/x.ttl': entity('x') });
    const r = await loadGraphSource(dir, cfg, 'http://localhost:3000');
    expect(r.ok && r.quads[0]?.subject.value).toBe('http://localhost:3000/company/x#id');
  });

  it('ignores hidden files such as .gitkeep', async () => {
    const r = await loadGraphSource(await dataDir({ 'entities/.gitkeep': '', 'entities/company/x.ttl': entity('x') }), cfg, BASE);
    expect(r.ok).toBe(true);
  });

  it('rejects invalid UTF-8 with the file path (Req 1.6)', async () => {
    const bad = Buffer.concat([Buffer.from(entity('x').slice(0, 40)), Buffer.from([0xff, 0xfe, 0x41]), Buffer.from(' .\n')]);
    const errors = await errorsFor({ 'entities/company/x.ttl': bad });
    expect(errors).toEqual([{ file: 'data/entities/company/x.ttl', message: expect.stringMatching(/not valid UTF-8/) }]);
  });

  it('accepts accents and other non-ASCII characters in valid UTF-8', async () => {
    const r = await loadGraphSource(await dataDir({ 'entities/company/orsted.ttl': entity('orsted', 'Ørsted — “Énergie”') }), cfg, BASE);
    expect(r.ok && r.quads.find((q) => q.predicate.value.endsWith('/name'))?.object.value).toBe('Ørsted — “Énergie”');
  });

  it('reports syntax errors with the line number of the original file (Req 1.7)', async () => {
    const errors = await errorsFor({
      'entities/company/x.ttl': '</company/x#id> a schema:Organization ;\n\n  schema:name "X"@en\n</company/x#id> schema:url <https://x.example> .\n',
    });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ file: 'data/entities/company/x.ttl', line: 4 });
    expect(formatLoadErrors(errors)).toMatch(/^data\/entities\/company\/x\.ttl:4: /);
  });

  it('reports an undefined prefix on its own line', async () => {
    const errors = await errorsFor({ 'entities/company/x.ttl': '\n</company/x#id> zz:p 1 .\n' });
    expect(errors[0]).toMatchObject({ line: 2, message: expect.stringMatching(/zz:/) });
  });

  it.each([
    ['companies/x.ttl', 'unknown folder'],
    ['entities/x.ttl', 'no type folder'],
    ['entities/company/nested/x.ttl', 'nested too deep'],
    ['entities/company/X_Corp.ttl', 'invalid slug'],
    ['entities/company/x.txt', 'not Turtle'],
    ['categories/ai.ttl', 'no topic folder'],
    ['categories/companies/ai/de/berlin.ttl', 'more than three levels'],
    ['sectors/technology.ttl', 'no topic folder'],
    ['readme.ttl', 'top level'],
  ])('rejects %s (%s) (Req 1.11)', async (path) => {
    const errors = await errorsFor({ [path]: entity('x') });
    expect(errors[0]?.message).toMatch(/Unexpected file/);
  });

  it('rejects a file whose name does not match its resource (Req 1.11)', async () => {
    const errors = await errorsFor({ 'entities/company/openai.ttl': entity('anthropic') });
    expect(errors.map((e) => e.message)).toEqual([
      expect.stringMatching(/expected it to describe <https:\/\/graphlist\.net\/company\/openai#id>/),
      expect.stringMatching(/<https:\/\/graphlist\.net\/company\/anthropic#id> does not belong/),
    ]);
  });

  it('rejects describing another resource inside a file (Req 1.8, 1.9)', async () => {
    const errors = await errorsFor({
      'categories/companies/ai.ttl': `</companies/ai#id> a graphlist:Category .\n</company/anthropic#id> schema:name "A"@en .\n`,
    });
    expect(errors).toEqual([expect.objectContaining({ message: expect.stringMatching(/company\/anthropic#id> does not belong/) })]);
  });

  it('rejects malformed fragments in a category file (Req 3.5, 5.11)', async () => {
    const errors = await errorsFor({
      'categories/companies/ai.ttl': `</companies/ai#id> a graphlist:Category .\n</companies/ai#entry-Anthropic> a graphlist:SelectionEntry .\n</companies/ai#citation-x-0> a graphlist:Citation .\n`,
    });
    expect(errors).toHaveLength(2);
  });

  it('rejects @base and conflicting prefixes, but allows repeating a configured prefix', async () => {
    expect((await errorsFor({ 'entities/company/x.ttl': '@base <https://other.example/> .\n' + entity('x') }))[0])
      .toMatchObject({ line: 1, message: expect.stringMatching(/@base/) });
    expect((await errorsFor({ 'entities/company/x.ttl': '@prefix schema: <http://schema.org/> .\n' + entity('x') }))[0])
      .toMatchObject({ line: 1, message: expect.stringMatching(/configured namespace/) });
    const ok = await loadGraphSource(await dataDir({ 'entities/company/x.ttl': '@prefix schema: <https://schema.org/> .\n' + entity('x') }), cfg, BASE);
    expect(ok.ok).toBe(true);
  });

  it('collects errors from every file instead of stopping at the first', async () => {
    const errors = await errorsFor({ 'entities/company/a.ttl': 'broken', 'entities/company/b.ttl': 'also broken', 'other.ttl': '' });
    expect(new Set(errors.map((e) => e.file))).toEqual(new Set(['data/entities/company/a.ttl', 'data/entities/company/b.ttl', 'data/other.ttl']));
  });

  it('merges identical statements from different files into one (Req 1.16)', async () => {
    const r = await loadGraphSource(await dataDir({
      'categories/companies/a.ttl': '</companies/a#id> a graphlist:Category ; skos:related </companies/b#id> .\n',
      'categories/companies/b.ttl': '</companies/b#id> a graphlist:Category .\n</companies/b#id> a graphlist:Category .\n',
    }), cfg, BASE);
    expect(r.ok && r.quads.filter((q) => q.subject.value.endsWith('/companies/b#id'))).toHaveLength(1);
  });
});

describe('Graph_Loader: topics, sectors and types (task 23.1)', () => {
  it('rejects a topic or thing type that is not in config', async () => {
    expect((await errorsFor({ 'categories/gadgets/x.ttl': '</gadgets/x#id> a graphlist:Category .\n' }))[0]?.message).toMatch(/Unknown topic "gadgets"/);
    expect((await errorsFor({ 'entities/gadget/x.ttl': '</gadget/x#id> a schema:Product .\n' }))[0]?.message).toMatch(/Unknown thing type "gadget"/);
    expect((await errorsFor({ 'topics/gadgets.ttl': '</gadgets#id> a graphlist:Topic .\n' }))[0]?.message).toMatch(/Unknown topic/);
  });

  it('rejects a list slug that equals a sector slug in the same topic', async () => {
    const errors = await errorsFor({
      'sectors/companies/technology.ttl': '</companies/technology#id> a graphlist:Sector .\n',
      'categories/companies/technology.ttl': '</companies/technology#id> a graphlist:Category .\n',
    });
    expect(errors).toEqual([expect.objectContaining({ file: 'data/sectors/companies/technology.ttl', message: expect.stringMatching(/already described by data\/categories\/companies\/technology\.ttl/) })]);
  });

  it('keeps a country version in its own file, describing only its own page', async () => {
    const errors = await errorsFor({ 'categories/companies/ai/de.ttl': '</companies/ai/de#id> a graphlist:Category .\n</companies/ai#id> a graphlist:Category .\n' });
    expect(errors).toEqual([expect.objectContaining({ message: expect.stringMatching(/companies\/ai#id> does not belong/) })]);
  });

  it('allows the same slug under different types', async () => {
    const r = await loadGraphSource(await dataDir({
      'entities/company/dune.ttl': '</company/dune#id> a schema:Organization .\n',
      'entities/book/dune.ttl': '</book/dune#id> a schema:Book .\n',
    }), cfg, BASE);
    expect(r.ok).toBe(true);
  });
});

describe('loadRepoTurtle', () => {
  it('loads the ontology and shapes separately, outside the dataset (Req 1.2, 1.3)', async () => {
    const onto = await loadRepoTurtle(repoPath('ontology/graphlist.ttl'), cfg);
    const shapes = await loadRepoTurtle(repoPath('shapes/graphlist-shapes.ttl'), cfg);
    expect(onto.ok && onto.quads.length).toBeGreaterThan(50);
    expect(shapes.ok && shapes.quads.length).toBeGreaterThan(50);
  });

  it('does not read the ontology or shapes when loading data/', async () => {
    const r = await loadGraphSource(repoPath('data'), cfg, BASE);
    expect(r.ok).toBe(true);
    const vocab = (s: string) => s.startsWith(cfg.ontologyIri) || s.startsWith(new URL('shapes', cfg.ontologyIri).href);
    expect(r.ok && r.quads.filter((q) => vocab(q.subject.value))).toEqual([]);
  }, 60_000); // loads the whole real dataset, which grows with every list
});
