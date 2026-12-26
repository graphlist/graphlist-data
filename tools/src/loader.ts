/**
 * Graph_Loader (Requirement 1).
 *
 * Reads every Turtle file under data/, checks layout and encoding, injects the
 * configured prefix block, resolves relative IRIs against Base_IRI, and merges
 * everything into one quad set. The ontology and SHACL shapes are loaded by
 * separate functions and never enter the dataset (Req 1.2, 1.3).
 */
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { Parser, type Quad } from 'n3';
import { prefixBlock, type GraphlistConfig } from './config.ts';

export type LoadError = { file: string; line?: number; message: string };

export type LoadResult =
  | { ok: true; quads: Quad[]; subjectFiles: Map<string, string> }
  | { ok: false; errors: LoadError[] };

export const SLUG = '[a-z0-9]+(?:-[a-z0-9]+)*';

type Kind = 'categories' | 'entities' | 'curators' | 'topics' | 'sectors';

/** A data file's kind and the address path it describes, e.g. "companies/ai/de" (without Base_IRI). */
export type FileLayout = { kind: Kind; path: string };

const LAYOUT_HELP = 'Data files must be data/topics/{topic}.ttl, data/sectors/{topic}/{slug}.ttl, data/categories/{topic}/{slug}.ttl, data/categories/{topic}/{slug}/{country}.ttl, data/entities/{type}/{slug}.ttl or data/curators/{slug}.ttl, with slugs of a-z, 0-9 and single hyphens.';

const PATTERNS: [Kind, RegExp][] = [
  ['curators', new RegExp(`^curators/(${SLUG})\\.ttl$`)],
  ['topics', new RegExp(`^topics/(${SLUG})\\.ttl$`)],
  ['sectors', new RegExp(`^sectors/(${SLUG})/(${SLUG})\\.ttl$`)],
  ['categories', new RegExp(`^categories/(${SLUG})/(${SLUG})(?:/(${SLUG}))?\\.ttl$`)],
  ['entities', new RegExp(`^entities/(${SLUG})/(${SLUG})\\.ttl$`)],
];

/** Classifies a file path relative to data/; returns an error message for an unexpected file (Req 1.11). */
export function fileLayout(file: string, cfg: Pick<GraphlistConfig, 'topics' | 'entityTypes'>): FileLayout | { error: string } {
  for (const [kind, re] of PATTERNS) {
    const m = re.exec(file);
    if (!m) continue;
    const parts = m.slice(1).filter((x): x is string => x !== undefined);
    if (kind === 'entities' && !(parts[0]! in cfg.entityTypes)) {
      return { error: `Unknown thing type "${parts[0]}". Types are listed in entityTypes in config/graphlist.config.json: ${Object.keys(cfg.entityTypes).join(', ')}.` };
    }
    if ((kind === 'topics' || kind === 'sectors' || kind === 'categories') && !cfg.topics.includes(parts[0]!)) {
      return { error: `Unknown topic "${parts[0]}". Topics are listed in config/graphlist.config.json: ${cfg.topics.join(', ')}.` };
    }
    return { kind, path: parts.join('/') };
  }
  return { error: `Unexpected file. ${LAYOUT_HELP}` };
}

/** The subject IRIs a file of the given kind and address path may describe (Req 1.8–1.11, 3.2–3.5, 5.11). */
export function ownedSubject(kind: Kind, path: string, baseIri: string): { primary: string; allows: (iri: string) => boolean } {
  const base = baseIri.replace(/\/$/, '');
  switch (kind) {
    case 'categories': {
      const page = `${base}/${path}`;
      const fragment = new RegExp(`^#(?:id|selection|entry-${SLUG}|citation-${SLUG}-[1-9][0-9]*|source-[1-9][0-9]*)$`);
      return { primary: `${page}#id`, allows: (iri) => iri.startsWith(page + '#') && fragment.test(iri.slice(page.length)) };
    }
    case 'topics':
    case 'sectors':
    case 'entities': {
      const primary = `${base}/${path}#id`;
      return { primary, allows: (iri) => iri === primary };
    }
    case 'curators': {
      const primary = `${base}/about#curator-${path}`;
      return { primary, allows: (iri) => iri === primary };
    }
  }
}

/** Strict UTF-8 decoding; returns null for invalid byte sequences (Req 1.5, 1.6). */
function decodeUtf8(bytes: Buffer): string | null {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return text.startsWith('\uFEFF') ? text.slice(1) : text;
  } catch {
    return null;
  }
}

/**
 * Finds @base/BASE declarations and prefix declarations that conflict with the
 * configured prefixes. A file may repeat a configured prefix only with the same IRI.
 */
function checkDeclarations(text: string, cfg: GraphlistConfig, file: string): LoadError[] {
  const errors: LoadError[] = [];
  text.split('\n').forEach((line, i) => {
    if (/^\s*(@base|BASE)\b/i.test(line)) {
      errors.push({ file, line: i + 1, message: 'Data files must not declare @base; addresses are resolved against Base_IRI.' });
    }
    const m = /^\s*(?:@prefix|PREFIX)\s+([A-Za-z][\w-]*)?:\s*<([^>]*)>/i.exec(line);
    if (m) {
      const prefix = m[1] ?? '';
      const expected = cfg.prefixes[prefix];
      if (expected !== undefined && expected !== m[2]) {
        errors.push({ file, line: i + 1, message: `Prefix "${prefix}:" is declared as <${m[2]}>, but the configured namespace is <${expected}>. Remove the declaration; prefixes are added automatically.` });
      }
    }
  });
  return errors;
}

/** Parses Turtle text, reporting syntax errors with a line number in the original file. */
function parseTurtle(text: string, baseIRI: string, file: string, injectedLines: number, injected: string): { quads: Quad[] } | { error: LoadError } {
  try {
    return { quads: new Parser({ baseIRI }).parse(injected + text) };
  } catch (e) {
    const err = e as Error & { context?: { line?: number } };
    const rawLine = err.context?.line;
    const line = rawLine !== undefined ? Math.max(1, rawLine - injectedLines) : undefined;
    const message = err.message.replace(/ on line \d+\.?$/, '');
    return { error: { file, ...(line !== undefined ? { line } : {}), message } };
  }
}

async function walk(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue; // .gitkeep, .DS_Store
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(full)));
    else out.push(full);
  }
  return out.sort();
}

const quadKey = (q: Quad) =>
  `${q.subject.termType}:${q.subject.value} ${q.predicate.value} ${q.object.termType}:${q.object.value}` +
  (q.object.termType === 'Literal' ? `^^${q.object.datatype.value}@${q.object.language}` : '');

/** Loads the Graph_Source under `dataDir` (Requirement 1). */
export async function loadGraphSource(dataDir: string, cfg: GraphlistConfig, baseIri: string): Promise<LoadResult> {
  const errors: LoadError[] = [];
  const injected = prefixBlock(cfg);
  const injectedLines = injected.split('\n').length - 1;
  const merged = new Map<string, Quad>();
  const subjectFiles = new Map<string, string>();
  const primaryFiles = new Map<string, string>();

  for (const full of await walk(dataDir)) {
    const file = relative(dataDir, full).split(sep).join('/');
    const shown = `data/${file}`;
    const layout = fileLayout(file, cfg);
    if ('error' in layout) {
      errors.push({ file: shown, message: layout.error });
      continue;
    }

    const text = decodeUtf8(await readFile(full));
    if (text === null) {
      errors.push({ file: shown, message: 'File is not valid UTF-8. Re-save it with UTF-8 encoding.' });
      continue;
    }

    const declErrors = checkDeclarations(text, cfg, shown);
    if (declErrors.length > 0) {
      errors.push(...declErrors);
      continue;
    }

    const parsed = parseTurtle(text, baseIri, shown, injectedLines, injected);
    if ('error' in parsed) {
      errors.push(parsed.error);
      continue;
    }

    const owner = ownedSubject(layout.kind, layout.path, baseIri);
    const claimedBy = primaryFiles.get(owner.primary);
    if (claimedBy) {
      errors.push({ file: shown, message: `<${owner.primary}> is already described by ${claimedBy}. Each address belongs to one file, so a list slug must not equal a sector slug in the same topic.` });
      continue;
    }
    primaryFiles.set(owner.primary, shown);
    let hasPrimary = false;
    const foreign = new Set<string>();
    for (const q of parsed.quads) {
      if (q.subject.termType === 'NamedNode') {
        if (q.subject.value === owner.primary) hasPrimary = true;
        if (!owner.allows(q.subject.value)) foreign.add(q.subject.value);
        else if (!subjectFiles.has(q.subject.value)) subjectFiles.set(q.subject.value, shown);
      }
      merged.set(quadKey(q), q);
    }
    if (!hasPrimary) {
      errors.push({ file: shown, message: `File name does not match its content: expected it to describe <${owner.primary}>.` });
    }
    for (const iri of [...foreign].sort()) {
      errors.push({ file: shown, message: `<${iri}> does not belong in this file. Each resource is described only in its own file.` });
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, quads: [...merged.values()], subjectFiles };
}

/**
 * Loads a repository Turtle file that uses relative IRIs resolved against the
 * ontology IRI (the Ontology_Document or the SHACL shapes). Never part of the dataset.
 */
export async function loadRepoTurtle(path: string, cfg: GraphlistConfig, shown = path): Promise<{ ok: true; quads: Quad[] } | { ok: false; errors: LoadError[] }> {
  const text = decodeUtf8(await readFile(path));
  if (text === null) return { ok: false, errors: [{ file: shown, message: 'File is not valid UTF-8.' }] };
  const parsed = parseTurtle(text, cfg.ontologyIri, shown, 0, '');
  return 'error' in parsed ? { ok: false, errors: [parsed.error] } : { ok: true, quads: parsed.quads };
}

/** Human-readable error lines: `data/x.ttl:12: message`. */
export function formatLoadErrors(errors: LoadError[]): string {
  return errors.map((e) => `${e.file}${e.line !== undefined ? `:${e.line}` : ''}: ${e.message}`).join('\n');
}
