import { afterEach, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Writer } from 'n3';
import { currentTerms, diffFails, diffTerms, termsAtGitRef, termsAtUrl } from '../src/ontology-diff.ts';
import { repoPath } from './helpers.ts';

const run = promisify(execFile);
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { await Promise.all(cleanups.splice(0).map((c) => c())); });

/** A throwaway Git repo containing the real config and ontology, committed once. */
async function tempRepo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'graphlist-ontodiff-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  await cp(repoPath('config'), join(dir, 'config'), { recursive: true });
  await cp(repoPath('ontology'), join(dir, 'ontology'), { recursive: true });
  const git = (...args: string[]) => run('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: dir });
  await git('init', '-q', '-b', 'main');
  await git('add', '-A');
  await git('commit', '-q', '-m', 'base');
  return dir;
}

const ontologyFile = (dir: string) => join(dir, 'ontology/graphlist.ttl');

describe('ontology diff (Req 2.16, 2.17)', () => {
  it('passes when nothing changed', async () => {
    const dir = await tempRepo();
    const d = diffTerms((await termsAtGitRef(dir, 'HEAD'))!, await currentTerms(dir));
    expect(d).toEqual({ removed: [], added: [], badReplacements: [] });
    expect(diffFails(d)).toBe(false);
  });

  it('fails when a term is removed', async () => {
    const dir = await tempRepo();
    const text = await readFile(ontologyFile(dir), 'utf8');
    const start = text.indexOf('graphlist:accessed a owl:DatatypeProperty');
    const end = text.indexOf('graphlist:group a owl:DatatypeProperty');
    await writeFile(ontologyFile(dir), text.slice(0, start) + text.slice(end));
    const d = diffTerms((await termsAtGitRef(dir, 'HEAD'))!, await currentTerms(dir));
    expect(d.removed).toEqual(['https://graphlist.net/ontology#accessed']);
    expect(diffFails(d)).toBe(true);
  });

  it('passes when a term is deprecated with a valid replacement, and reports additions', async () => {
    const dir = await tempRepo();
    await writeFile(ontologyFile(dir), (await readFile(ontologyFile(dir), 'utf8')) + `
graphlist:accessedOn a owl:DatatypeProperty ; rdfs:label "accessed on"@en ; rdfs:comment "Replacement."@en .
graphlist:accessed owl:deprecated true ; dcterms:isReplacedBy graphlist:accessedOn .
`);
    const d = diffTerms((await termsAtGitRef(dir, 'HEAD'))!, await currentTerms(dir));
    expect(d.removed).toEqual([]);
    expect(d.added).toEqual(['https://graphlist.net/ontology#accessedOn']);
    expect(diffFails(d)).toBe(false);
  });

  it('fails when a deprecated term points to an undefined replacement', async () => {
    const dir = await tempRepo();
    await writeFile(ontologyFile(dir), (await readFile(ontologyFile(dir), 'utf8')) + '\ngraphlist:accessed owl:deprecated true ; dcterms:isReplacedBy graphlist:nothing .\n');
    const d = diffTerms((await termsAtGitRef(dir, 'HEAD'))!, await currentTerms(dir));
    expect(d.badReplacements).toEqual(['https://graphlist.net/ontology#accessed']);
    expect(diffFails(d)).toBe(true);
  });

  it('flags a namespace change, and allows it only when explicitly permitted (pre-launch domain switch)', async () => {
    const dir = await tempRepo();
    const cfgPath = join(dir, 'config/graphlist.config.json');
    const cfg = JSON.parse(await readFile(cfgPath, 'utf8'));
    cfg.vocabularyNamespace = cfg.prefixes.graphlist = 'https://real-domain.example/ontology#';
    cfg.ontologyIri = 'https://real-domain.example/ontology';
    await writeFile(cfgPath, JSON.stringify(cfg));
    const base = (await termsAtGitRef(dir, 'HEAD'))!;
    const current = await currentTerms(dir);
    expect(diffFails(diffTerms(base, current))).toBe(true);
    const allowed = diffTerms(base, current, { allowNamespaceChange: true });
    expect(allowed.removed).toEqual([]);
    expect(diffFails(allowed, { allowNamespaceChange: true })).toBe(false);
  });

  it('treats a ref without an ontology as nothing to compare', async () => {
    const dir = await tempRepo();
    await run('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'checkout', '-q', '--orphan', 'empty'], { cwd: dir });
    await run('git', ['rm', '-rq', '--cached', '.'], { cwd: dir });
    await run('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'empty'], { cwd: dir });
    expect(await termsAtGitRef(dir, 'empty')).toBeNull();
  });
});

describe('ontology diff against a deployed URL', () => {
  async function serve(body: string): Promise<string> {
    const server: Server = createServer((_req, res) => { res.writeHead(200, { 'content-type': 'text/turtle' }); res.end(body); });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
    const { port } = server.address() as { port: number };
    return `http://127.0.0.1:${port}/ontology.ttl`;
  }

  it('reads absolute-IRI Turtle as published by the site', async () => {
    const current = await currentTerms(repoPath(''));
    const published = new Writer().quadsToString(current.quads);
    const base = await termsAtUrl(await serve(published), current.namespace);
    expect(base && diffTerms(base, current).removed).toEqual([]);
  });

  it('returns null when the site is unreachable, so the build only warns', async () => {
    expect(await termsAtUrl('http://127.0.0.1:9/ontology.ttl', 'https://graphlist.net/ontology#', 2000)).toBeNull();
  });
});
