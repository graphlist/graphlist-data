/**
 * Shape_Validator (Requirement 11): SHACL Core shapes plus the custom checks in
 * ./checks. Pure with respect to its inputs: the build date is passed in.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Store, type Quad } from 'n3';
import type { Term } from '@rdfjs/types';
import SHACLValidator from 'rdf-validate-shacl';
import { loadConfig, type GraphlistConfig } from './config.ts';
import { loadGraphSource, loadRepoTurtle, type LoadError } from './loader.ts';
import { CHECKS, Graph, NS, RDF_TYPE, type CheckContext, type Finding } from './checks/index.ts';

export type { Finding } from './checks/index.ts';

export type ValidateInput = {
  dataset: Quad[];
  ontology: Quad[];
  shapes: Quad[];
  cfg: GraphlistConfig;
  baseIri: string;
  buildDate: string;
  schemaOrgParents: Record<string, string[]>;
  /** Lowercase ISO 3166-1 alpha-2 codes (vendor/iso3166-alpha2.json). */
  countryCodes: string[];
  /** subject IRI → Graph_Source file, from the loader. */
  subjectFiles?: Map<string, string>;
};

const OWL_TERM_TYPES = new Set([NS.owl + 'Class', NS.owl + 'ObjectProperty', NS.owl + 'DatatypeProperty']);

export function definedTerms(ontology: Quad[], ns: string): Set<string> {
  return new Set(ontology
    .filter((q) => q.predicate.value === RDF_TYPE && OWL_TERM_TYPES.has(q.object.value) && q.subject.value.startsWith(ns))
    .map((q) => q.subject.value));
}

export async function validate(input: ValidateInput): Promise<Finding[]> {
  const ctx: CheckContext = {
    baseIri: input.baseIri,
    vocabularyNamespace: input.cfg.vocabularyNamespace,
    definedTerms: definedTerms(input.ontology, input.cfg.vocabularyNamespace),
    schemaOrgParents: input.schemaOrgParents,
    buildDate: input.buildDate,
    topics: input.cfg.topics,
    entityTypes: Object.keys(input.cfg.entityTypes),
    entityTypeClasses: input.cfg.entityTypes,
    reservedNames: input.cfg.reservedNames,
    countryCodes: new Set(input.countryCodes),
    classificationSchemes: input.cfg.classificationSchemes,
  };
  const compact = compactor(input.cfg);
  const findings = [...(await runShacl(input.dataset, input.shapes, compact))];
  const graph = new Graph(input.dataset);
  for (const [, check] of Object.entries(CHECKS)) findings.push(...check(graph, ctx));

  for (const f of findings) {
    const file = f.focusNode ? input.subjectFiles?.get(f.focusNode) : undefined;
    if (file) f.file = file;
  }
  return sortFindings(dedupe(findings));
}

type ShaclResult = {
  severity: Term;
  focusNode: Term | null;
  sourceShape: Term | null;
  path: Term | null;
  message: Term[];
  sourceConstraintComponent: Term | null;
};

async function runShacl(dataset: Quad[], shapes: Quad[], compact: (iri: string) => string): Promise<Finding[]> {
  const report = await new SHACLValidator(new Store(shapes)).validate(new Store(dataset));
  return (report.results as ShaclResult[]).map((r) => {
    const shape = r.sourceShape?.termType === 'NamedNode' ? compact(r.sourceShape.value)
      : r.path?.termType === 'NamedNode' ? compact(r.path.value) : undefined;
    const component = r.sourceConstraintComponent?.value.split('#').pop()?.replace(/ConstraintComponent$/, '') ?? 'constraint';
    const message = r.message.map((m) => m.value).join(' ') || `Fails sh:${component}${shape ? ` on ${shape}` : ''}.`;
    return {
      severity: r.severity.value.endsWith('#Warning') || r.severity.value.endsWith('#Info') ? 'warning' : 'violation',
      check: 'shacl',
      ...(r.focusNode?.termType === 'NamedNode' ? { focusNode: r.focusNode.value } : {}),
      ...(shape ? { shape } : {}),
      message,
    } satisfies Finding;
  });
}

function compactor(cfg: GraphlistConfig): (iri: string) => string {
  const prefixes = [...Object.entries(cfg.prefixes), ['gls', new URL('shapes#', cfg.ontologyIri).href] as const]
    .sort((a, b) => b[1].length - a[1].length);
  return (iri) => {
    for (const [p, ns] of prefixes) if (iri.startsWith(ns)) return `${p}:${iri.slice(ns.length)}`;
    return `<${iri}>`;
  };
}

const findingKey = (f: Finding) => `${f.severity}\u0000${f.check}\u0000${f.focusNode ?? ''}\u0000${f.shape ?? ''}\u0000${f.message}`;

function dedupe(findings: Finding[]): Finding[] {
  const seen = new Set<string>();
  return findings.filter((f) => (seen.has(findingKey(f)) ? false : (seen.add(findingKey(f)), true)));
}

export function sortFindings(findings: Finding[]): Finding[] {
  const sev = (f: Finding) => (f.severity === 'violation' ? 0 : 1);
  return [...findings].sort((a, b) => sev(a) - sev(b) || (findingKey(a) < findingKey(b) ? -1 : findingKey(a) > findingKey(b) ? 1 : 0));
}

// ------------------------------------------------------------ repository entry point

export type RepositoryValidation =
  | { ok: false; stage: 'load'; errors: LoadError[] }
  | { ok: boolean; stage: 'validate'; findings: Finding[]; quads: Quad[] };

/** Loads and validates a Data_Repository checkout rooted at `repoRoot`. */
export async function validateRepository(opts: { repoRoot: string; dataDir?: string; baseIri?: string; buildDate: string }): Promise<RepositoryValidation> {
  const cfg = await loadConfig(join(opts.repoRoot, 'config/graphlist.config.json'));
  const baseIri = opts.baseIri ?? new URL(cfg.ontologyIri).origin;
  const loaded = await loadGraphSource(opts.dataDir ?? join(opts.repoRoot, 'data'), cfg, baseIri);
  const ontology = await loadRepoTurtle(join(opts.repoRoot, 'ontology/graphlist.ttl'), cfg, 'ontology/graphlist.ttl');
  const shapes = await loadRepoTurtle(join(opts.repoRoot, 'shapes/graphlist-shapes.ttl'), cfg, 'shapes/graphlist-shapes.ttl');
  const errors = [...(loaded.ok ? [] : loaded.errors), ...(ontology.ok ? [] : ontology.errors), ...(shapes.ok ? [] : shapes.errors)];
  if (!loaded.ok || !ontology.ok || !shapes.ok) return { ok: false, stage: 'load', errors };

  const vendor = JSON.parse(await readFile(join(opts.repoRoot, 'vendor/schemaorg-subclasses.json'), 'utf8')) as { classes: Record<string, string[]> };
  const iso = JSON.parse(await readFile(join(opts.repoRoot, 'vendor/iso3166-alpha2.json'), 'utf8')) as { codes: string[] };
  const findings = await validate({
    dataset: loaded.quads,
    ontology: ontology.quads,
    shapes: shapes.quads,
    cfg,
    baseIri,
    buildDate: opts.buildDate,
    schemaOrgParents: vendor.classes,
    countryCodes: iso.codes,
    subjectFiles: loaded.subjectFiles,
  });
  return { ok: !findings.some((f) => f.severity === 'violation'), stage: 'validate', findings, quads: loaded.quads };
}

/** Human-readable report lines. */
export function formatFindings(findings: Finding[]): string {
  return findings.map((f) => {
    const where = [f.file, f.focusNode ? `<${f.focusNode}>` : undefined].filter(Boolean).join(' ');
    return `${f.severity === 'violation' ? 'ERROR  ' : 'warning'} [${f.check}${f.shape ? ` ${f.shape}` : ''}] ${where ? where + ': ' : ''}${f.message}`;
  }).join('\n');
}
