/**
 * `graphlist cat` (task 18.6): print a repository Turtle file with absolute IRIs and
 * the standard prefixes, for opening a single file in Protégé or other tools.
 * Data files are resolved against Base_IRI; the ontology and shapes against
 * the ontology IRI, exactly as the loader does.
 */
import { readFile } from 'node:fs/promises';
import { relative } from 'node:path';
import { Parser, Writer } from 'n3';
import { prefixBlock, type GraphlistConfig } from './config.ts';

export async function catFile(path: string, repoRoot: string, cfg: GraphlistConfig, baseIri?: string): Promise<string> {
  const rel = relative(repoRoot, path).split('\\').join('/');
  // Anything that isn't the ontology or the shapes is a data file (data/ or a fixture copy of it).
  const isData = !rel.startsWith('ontology/') && !rel.startsWith('shapes/');
  const text = await readFile(path, 'utf8');
  const base = isData ? (baseIri ?? new URL(cfg.ontologyIri).origin) : cfg.ontologyIri;
  const quads = new Parser({ baseIRI: base }).parse(isData ? prefixBlock(cfg) + text : text);
  const prefixes = { ...cfg.prefixes, ...(rel.startsWith('shapes/') ? { sh: 'http://www.w3.org/ns/shacl#', gls: new URL('shapes#', cfg.ontologyIri).href } : {}) };
  let out = '';
  const writer = new Writer({ prefixes });
  writer.addQuads(quads);
  writer.end((err, result) => { if (err) throw err; out = result ?? ''; });
  return `# ${rel}, with absolute IRIs (base <${base}>)\n${out}`;
}
