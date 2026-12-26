/**
 * Example SPARQL queries (Req 10.20, 10.21), checked in the Data_Repository:
 * every examples/sparql/*.rq must run against the data (with the ontology in
 * its named graph, as on the site) and return at least one result.
 */
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DataFactory, Writer, type Quad } from 'n3';
import oxigraph from 'oxigraph';

export type ExampleResult = { file: string; title: string; rows: number; error?: string };

export async function runExamples(repoRoot: string, data: Quad[], ontology: Quad[], ontologyGraph: string): Promise<ExampleResult[]> {
  const dir = join(repoRoot, 'examples/sparql');
  const files = existsSync(dir) ? (await readdir(dir)).filter((f) => f.endsWith('.rq')).sort() : [];
  const g = DataFactory.namedNode(ontologyGraph);
  const nq = new Writer({ format: 'N-Quads' }).quadsToString([...data, ...ontology.map((q) => DataFactory.quad(q.subject, q.predicate, q.object, g))]);
  const store = new oxigraph.Store();
  store.load(nq, { format: 'application/n-quads' });

  const out: ExampleResult[] = [];
  for (const file of files) {
    const text = await readFile(join(dir, file), 'utf8');
    const title = /^#\s*title:\s*(.+)$/m.exec(text)?.[1]?.trim() ?? file;
    try {
      const json = JSON.parse(String(store.query(text, { results_format: 'application/sparql-results+json' }))) as { results?: { bindings: unknown[] }; boolean?: boolean };
      out.push({ file, title, rows: json.results ? json.results.bindings.length : json.boolean ? 1 : 0 });
    } catch (e) {
      out.push({ file, title, rows: 0, error: (e as Error).message });
    }
  }
  return out;
}

/** True when there are at least 4 examples and every one returns results. */
export function examplesPass(results: ExampleResult[]): boolean {
  return results.length >= 4 && results.every((r) => !r.error && r.rows > 0);
}
