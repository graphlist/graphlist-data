/**
 * Ontology diff (Req 2.16, 2.17): published vocabulary terms are never removed.
 *
 * Compares the terms defined by the current ontology with a base version, read
 * either from a Git ref (pull requests) or from a deployed /ontology.ttl
 * (production builds). A term may be retired only by keeping it and marking it
 * owl:deprecated, optionally with dcterms:isReplacedBy.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { Parser, type Quad } from 'n3';
import { loadConfig, type GraphlistConfig } from './config.ts';
import { loadRepoTurtle } from './loader.ts';
import { definedTerms } from './validate.ts';

const run = promisify(execFile);
const OWL_DEPRECATED = 'http://www.w3.org/2002/07/owl#deprecated';
const REPLACED_BY = 'http://purl.org/dc/terms/isReplacedBy';

export type TermSet = { namespace: string; terms: Set<string>; quads: Quad[] };

export type DiffResult = {
  removed: string[];
  added: string[];
  /** Deprecated terms whose dcterms:isReplacedBy target is not a defined term. */
  badReplacements: string[];
  /** Set when the namespace itself differs between base and current. */
  namespaceChange?: { from: string; to: string };
};

/** Compares term sets. With `allowNamespaceChange`, terms are matched by local name. */
export function diffTerms(base: TermSet, current: TermSet, opts: { allowNamespaceChange?: boolean } = {}): DiffResult {
  const namespaceChange = base.namespace !== current.namespace ? { from: base.namespace, to: current.namespace } : undefined;
  const local = (t: string, ns: string) => (opts.allowNamespaceChange ? t.slice(ns.length) : t);
  const baseKeys = new Set([...base.terms].map((t) => local(t, base.namespace)));
  const currentKeys = new Set([...current.terms].map((t) => local(t, current.namespace)));

  const deprecated = current.quads.filter((q) => q.predicate.value === OWL_DEPRECATED && q.object.value === 'true').map((q) => q.subject.value);
  const badReplacements = current.quads
    .filter((q) => q.predicate.value === REPLACED_BY && deprecated.includes(q.subject.value) && !current.terms.has(q.object.value))
    .map((q) => q.subject.value);

  return {
    removed: [...baseKeys].filter((t) => !currentKeys.has(t)).sort(),
    added: [...currentKeys].filter((t) => !baseKeys.has(t)).sort(),
    badReplacements: [...new Set(badReplacements)].sort(),
    ...(namespaceChange ? { namespaceChange } : {}),
  };
}

function termSet(quads: Quad[], namespace: string): TermSet {
  return { namespace, terms: definedTerms(quads, namespace), quads };
}

/** The current working-tree ontology. */
export async function currentTerms(repoRoot: string): Promise<TermSet> {
  const cfg = await loadConfig(join(repoRoot, 'config/graphlist.config.json'));
  const loaded = await loadRepoTurtle(join(repoRoot, 'ontology/graphlist.ttl'), cfg, 'ontology/graphlist.ttl');
  if (!loaded.ok) throw new Error(`ontology/graphlist.ttl does not parse: ${loaded.errors.map((e) => e.message).join('; ')}`);
  return termSet(loaded.quads, cfg.vocabularyNamespace);
}

/**
 * The ontology at a Git ref, resolved with that ref's own config, so a base
 * from before a namespace change is read correctly. Returns null when the ref
 * has no ontology yet (nothing to protect).
 */
export async function termsAtGitRef(repoRoot: string, ref: string): Promise<TermSet | null> {
  const show = async (path: string) => {
    try {
      return (await run('git', ['show', `${ref}:${path}`], { cwd: repoRoot, maxBuffer: 16 * 1024 * 1024 })).stdout;
    } catch (e) {
      const msg = String((e as { stderr?: string }).stderr ?? e);
      if (/does not exist|exists on disk, but not in/.test(msg)) return null;
      throw new Error(`git show ${ref}:${path} failed: ${msg.trim()}`);
    }
  };
  const [ttl, cfgText] = await Promise.all([show('ontology/graphlist.ttl'), show('config/graphlist.config.json')]);
  if (ttl === null) return null;
  const cfg = JSON.parse(cfgText ?? '{}') as Partial<GraphlistConfig>;
  if (!cfg.ontologyIri || !cfg.vocabularyNamespace) throw new Error(`config/graphlist.config.json at ${ref} lacks ontologyIri or vocabularyNamespace`);
  const quads = new Parser({ baseIRI: cfg.ontologyIri }).parse(ttl);
  return termSet(quads, cfg.vocabularyNamespace);
}

/**
 * The ontology published at a URL (absolute IRIs). Returns null if it cannot
 * be fetched; the caller warns and relies on the pull-request check instead.
 */
export async function termsAtUrl(url: string, namespace: string, timeoutMs = 10_000): Promise<TermSet | null> {
  try {
    const res = await fetch(url, { headers: { accept: 'text/turtle' }, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    return termSet(new Parser({ baseIRI: url }).parse(await res.text()), namespace);
  } catch {
    return null;
  }
}

export function formatDiff(d: DiffResult): string {
  const lines: string[] = [];
  if (d.namespaceChange) lines.push(`Vocabulary namespace changed: <${d.namespaceChange.from}> → <${d.namespaceChange.to}>.`);
  for (const t of d.removed) lines.push(`ERROR   removed term: ${t}. Published terms must stay; mark it owl:deprecated instead.`);
  for (const t of d.badReplacements) lines.push(`ERROR   ${t} is deprecated, but its dcterms:isReplacedBy target is not a defined term.`);
  for (const t of d.added) lines.push(`added   ${t}`);
  return lines.join('\n');
}

/** True when the diff must fail the check. */
export function diffFails(d: DiffResult, opts: { allowNamespaceChange?: boolean } = {}): boolean {
  return d.removed.length > 0 || d.badReplacements.length > 0 || (d.namespaceChange !== undefined && !opts.allowNamespaceChange);
}
