import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Parser, type Quad } from 'n3';
import { loadConfig, prefixBlock, type GraphlistConfig } from '../src/config.ts';

export const repoPath = (rel: string) => fileURLToPath(new URL(`../../${rel}`, import.meta.url));

export const config = (): Promise<GraphlistConfig> => loadConfig(repoPath('config/graphlist.config.json'));

/** Parses a repository Turtle file (ontology or shapes) against the ontology IRI, as the loader will. */
export async function parseRepoFile(rel: string): Promise<Quad[]> {
  const cfg = await config();
  return new Parser({ baseIRI: cfg.ontologyIri }).parse(await readFile(repoPath(rel), 'utf8'));
}

/** Parses an inline data snippet with the injected prefix block and a test Base_IRI. */
export async function parseData(turtle: string, baseIRI = 'https://graphlist.net'): Promise<Quad[]> {
  const cfg = await config();
  return new Parser({ baseIRI }).parse(prefixBlock(cfg) + turtle);
}

export const NS = {
  rdf: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#',
  rdfs: 'http://www.w3.org/2000/01/rdf-schema#',
  owl: 'http://www.w3.org/2002/07/owl#',
  skos: 'http://www.w3.org/2004/02/skos/core#',
  dcterms: 'http://purl.org/dc/terms/',
  sh: 'http://www.w3.org/ns/shacl#',
};
