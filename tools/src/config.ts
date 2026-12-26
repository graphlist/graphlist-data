import { readFile } from 'node:fs/promises';

export type GraphlistConfig = {
  vocabularyNamespace: string;
  ontologyIri: string;
  prefixes: Record<string, string>;
  /** Top-level topics (plural), the first segment of list addresses. */
  topics: string[];
  /** Thing types (singular), the first segment of thing addresses, with their Schema.org classes. */
  entityTypes: Record<string, string[]>;
  /** Site page names that no list or sector slug may use (slug rule 6). */
  reservedNames: string[];
  /** Wikidata properties for the Facts_Cache, per thing type (task 24.2). */
  wikidataFacts: { properties: Record<string, string[]>; qualifiers?: Record<string, string[]>; referencedOnly?: string[] };
  /** IRI prefixes that skos:closeMatch / skos:exactMatch may point into (Req 18.16). */
  classificationSchemes: string[];
  stalenessThresholdDays: number;
  jargonList: string[];
  dataRepositoryVisibility: 'private' | 'public';
  dataRepositoryUrl: string;
  correctionEmail: string;
  titleReviewDate: boolean;
};

/** Reads and sanity-checks config/graphlist.config.json. */
export async function loadConfig(path: string): Promise<GraphlistConfig> {
  const raw = JSON.parse(await readFile(path, 'utf8')) as Partial<GraphlistConfig>;
  const errors: string[] = [];

  if (typeof raw.vocabularyNamespace !== 'string' || !raw.vocabularyNamespace.endsWith('#')) {
    errors.push('vocabularyNamespace must be a string ending in "#"');
  }
  if (raw.prefixes?.['graphlist'] !== raw.vocabularyNamespace) {
    errors.push('prefixes.graphlist must equal vocabularyNamespace');
  }
  const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
  if (!Array.isArray(raw.topics) || raw.topics.length === 0 || !raw.topics.every((t) => typeof t === 'string' && slug.test(t))) {
    errors.push('topics must be a non-empty array of slugs');
  }
  const types = raw.entityTypes && typeof raw.entityTypes === 'object' ? Object.entries(raw.entityTypes) : [];
  if (types.length === 0 || !types.every(([t, classes]) => slug.test(t) && Array.isArray(classes) && classes.length > 0 && classes.every((c) => typeof c === 'string' && c.startsWith('https://schema.org/')))) {
    errors.push('entityTypes must map type slugs to non-empty arrays of Schema.org class IRIs');
  }
  if (!Array.isArray(raw.reservedNames) || !raw.reservedNames.every((t) => typeof t === 'string' && slug.test(t))) {
    errors.push('reservedNames must be an array of slugs');
  }
  const pid = (p: unknown) => typeof p === 'string' && /^P\d+$/.test(p);
  const wf = raw.wikidataFacts;
  if (!wf || typeof wf.properties !== 'object'
    || !Object.entries(wf.properties).every(([t, ps]) => types.some(([type]) => type === t) && Array.isArray(ps) && ps.every(pid))
    || (wf.qualifiers !== undefined && !Object.entries(wf.qualifiers).every(([p, qs]) => pid(p) && Array.isArray(qs) && qs.every(pid)))
    || (wf.referencedOnly !== undefined && !(Array.isArray(wf.referencedOnly) && wf.referencedOnly.every(pid)))) {
    errors.push('wikidataFacts.properties must map thing types to arrays of Wikidata property IDs (P…), and qualifiers property IDs to arrays of IDs');
  }
  if (!Array.isArray(raw.classificationSchemes) || raw.classificationSchemes.length === 0
    || !raw.classificationSchemes.every((s) => typeof s === 'string' && /^https?:\/\/.+[/#]$/.test(s))) {
    errors.push('classificationSchemes must be a non-empty array of http(s) IRI prefixes ending in "/" or "#"');
  }
  const clash = (raw.topics ?? []).filter((t) => types.some(([type]) => type === t));
  if (clash.length > 0) errors.push(`topics and entityTypes must not share names: ${clash.join(', ')}`);
  if (!Number.isInteger(raw.stalenessThresholdDays) || (raw.stalenessThresholdDays ?? 0) <= 0) {
    errors.push('stalenessThresholdDays must be a positive integer');
  }
  if (raw.dataRepositoryVisibility !== 'private' && raw.dataRepositoryVisibility !== 'public') {
    errors.push('dataRepositoryVisibility must be "private" or "public"');
  }
  if (!Array.isArray(raw.jargonList)) {
    errors.push('jargonList must be an array of strings');
  }
  if (errors.length > 0) {
    throw new Error(`Invalid config ${path}:\n  - ${errors.join('\n  - ')}`);
  }
  return raw as GraphlistConfig;
}

/** The Turtle @prefix block injected before every data file (design: "Data Models"). */
export function prefixBlock(cfg: GraphlistConfig): string {
  return Object.entries(cfg.prefixes)
    .map(([p, iri]) => `@prefix ${p}: <${iri}> .`)
    .join('\n') + '\n';
}
