import { readFile } from 'node:fs/promises';

export const FACT_KINDS = ['linked', 'text', 'date', 'year', 'count', 'duration', 'area', 'range', 'url'] as const;
export type FactKind = (typeof FACT_KINDS)[number];
export type FactRowSpec = {
  label: string; property: string; kind: FactKind;
  /** range only: the upper-bound property (P1873 maximum number of players). */
  to?: string;
  schema?: string; schemaClass?: string; capitalize?: boolean;
  /** Values whose name matches this pattern (case-insensitive) are left out, e.g. sales certifications listed as awards. */
  exclude?: string;
};
export type FactLinkSpec = { label: string; property: string; url: string; sameAs?: boolean };
export type TypeFactsSpec = { rows: FactRowSpec[]; geo?: string; geoSchema?: boolean; linksHeading?: string; links?: FactLinkSpec[] };

/** Problems in the `facts` block: each type is a thing type, each property is fetched for it. */
export function factsErrors(facts: unknown, types: string[], fetched: Record<string, string[]>): string[] {
  if (facts === undefined) return [];
  if (!facts || typeof facts !== 'object') return ['facts must map thing types to { rows, geo?, linksHeading?, links? }'];
  const errors: string[] = [];
  const name = /^[a-z][A-Za-z]+$/;
  const cls = /^[A-Z][A-Za-z]+$/;
  for (const [type, spec] of Object.entries(facts as Record<string, TypeFactsSpec>)) {
    const at = `facts.${type}`;
    if (!types.includes(type)) { errors.push(`${at}: not a thing type in entityTypes`); continue; }
    const props = fetched[type] ?? [];
    const known = (p: unknown, where: string) => {
      if (typeof p !== 'string' || !props.includes(p)) errors.push(`${where}: ${String(p)} is not in wikidataFacts.properties.${type}`);
    };
    if (!Array.isArray(spec?.rows) || spec.rows.length === 0) { errors.push(`${at}.rows must be a non-empty array`); continue; }
    spec.rows.forEach((r, i) => {
      const w = `${at}.rows[${i}]`;
      if (typeof r.label !== 'string' || r.label.trim() === '') errors.push(`${w}: label is required`);
      known(r.property, w);
      if (!(FACT_KINDS as readonly string[]).includes(r.kind)) errors.push(`${w}: kind must be one of ${FACT_KINDS.join(', ')}`);
      if (r.kind === 'range') known(r.to, `${w}.to`);
      else if (r.to !== undefined) errors.push(`${w}: "to" is only for kind range`);
      if (r.schema !== undefined && !name.test(r.schema)) errors.push(`${w}: schema must be a Schema.org property name like "datePublished"`);
      if (r.schemaClass !== undefined && (r.kind !== 'linked' || !cls.test(r.schemaClass))) errors.push(`${w}: schemaClass must be a Schema.org class name, on linked rows only`);
      if (r.exclude !== undefined) {
        try { new RegExp(r.exclude, 'i'); } catch { errors.push(`${w}: exclude must be a valid regular expression`); }
      }
      // Schema.org has no plain area property on Place; areas stay on the page.
      if (r.kind === 'area' && r.schema !== undefined) errors.push(`${w}: kind area is shown on the page only (no schema)`);
    });
    if (spec.geo !== undefined) known(spec.geo, `${at}.geo`);
    if (spec.geoSchema !== undefined && (typeof spec.geoSchema !== 'boolean' || spec.geo === undefined)) errors.push(`${at}.geoSchema must be true or false, with geo set`);
    const links = spec.links ?? [];
    if (!Array.isArray(links)) { errors.push(`${at}.links must be an array`); continue; }
    if (links.length > 0 && (typeof spec.linksHeading !== 'string' || spec.linksHeading.trim() === '')) errors.push(`${at}.linksHeading is required with links`);
    links.forEach((l, i) => {
      const w = `${at}.links[${i}]`;
      if (typeof l.label !== 'string' || l.label.trim() === '') errors.push(`${w}: label is required`);
      known(l.property, w);
      const geo = l.property === spec.geo;
      if (typeof l.url !== 'string' || !l.url.startsWith('https://')
        || (geo ? !(l.url.includes('$lat') && l.url.includes('$lon')) : !l.url.includes('$1'))) {
        errors.push(`${w}: url must be an https address with ${geo ? '$lat and $lon' : '$1'}`);
      }
    });
  }
  return errors;
}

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
  wikidataFacts: {
    properties: Record<string, string[]>; qualifiers?: Record<string, string[]>; referencedOnly?: string[];
    /** Most values kept per property, in Wikidata's order (a film's cast: the first 8 named). */
    maxValues?: Record<string, number>;
    /** Properties whose linked items (people) also get their Wikidata image (P18). */
    linkedImages?: string[];
    /** Thing properties that name a Commons file (photo, poster); their licenses are looked up. */
    imageProperties?: string[];
  };
  /** Config-driven facts box per thing type, read by the site (see $factsComment in the config). */
  facts?: Record<string, TypeFactsSpec>;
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
  errors.push(...factsErrors(raw.facts, types.map(([t]) => t), wf?.properties ?? {}));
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
