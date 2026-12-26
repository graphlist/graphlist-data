/** Shared types and a small indexed view of the dataset for the custom checks. */
import type { Quad, Term } from 'n3';

export const NS = {
  rdf: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#',
  owl: 'http://www.w3.org/2002/07/owl#',
  skos: 'http://www.w3.org/2004/02/skos/core#',
  schema: 'https://schema.org/',
  dcterms: 'http://purl.org/dc/terms/',
  prov: 'http://www.w3.org/ns/prov#',
  xsd: 'http://www.w3.org/2001/XMLSchema#',
};
export const RDF_TYPE = NS.rdf + 'type';

export type Severity = 'violation' | 'warning';

export type Finding = {
  severity: Severity;
  /** "shacl" or the id of a custom check. */
  check: string;
  /** IRI of the node the finding is about; absent for dataset-level findings. */
  focusNode?: string;
  /** The SHACL shape or property path that failed (SHACL findings only). */
  shape?: string;
  message: string;
  /** Graph_Source file describing the focus node, when known. */
  file?: string;
};

export type CheckContext = {
  baseIri: string;
  vocabularyNamespace: string;
  /** Terms defined by the Ontology_Document (full IRIs). */
  definedTerms: Set<string>;
  /** Direct Schema.org parents per class, from vendor/schemaorg-subclasses.json. */
  schemaOrgParents: Record<string, string[]>;
  /** YYYY-MM-DD; passed in so checks never read the clock. */
  buildDate: string;
  /** Configured topics (plural), the first segment of list addresses. */
  topics: string[];
  /** Configured thing types (singular), the first segment of thing addresses. */
  entityTypes: string[];
  /** Thing type → the Schema.org classes it stands for. */
  entityTypeClasses: Record<string, string[]>;
  /** Site page names no list or sector slug may use. */
  reservedNames: string[];
  /** Lowercase ISO 3166-1 alpha-2 codes, from vendor/iso3166-alpha2.json. */
  countryCodes: Set<string>;
  /** IRI prefixes allowed for skos:closeMatch / skos:exactMatch (Req 18.16). */
  classificationSchemes: string[];
};

export type Check = (g: Graph, ctx: CheckContext) => Finding[];

/** Indexed, read-only view over the dataset quads. */
export class Graph {
  readonly quads: Quad[];
  private bySubject = new Map<string, Quad[]>();
  private byObject = new Map<string, Quad[]>();

  constructor(quads: Quad[]) {
    this.quads = quads;
    for (const q of quads) {
      push(this.bySubject, key(q.subject), q);
      push(this.byObject, key(q.object), q);
    }
  }

  /** Objects of (subject, predicate). */
  objects(subject: string, predicate: string): Term[] {
    return (this.bySubject.get('N:' + subject) ?? []).filter((q) => q.predicate.value === predicate).map((q) => q.object);
  }

  /** IRI values of (subject, predicate). */
  iris(subject: string, predicate: string): string[] {
    return this.objects(subject, predicate).filter((t) => t.termType === 'NamedNode').map((t) => t.value);
  }

  /** Subjects of (predicate, object IRI). */
  subjects(predicate: string, object: string): string[] {
    return (this.byObject.get('N:' + object) ?? []).filter((q) => q.predicate.value === predicate && q.subject.termType === 'NamedNode').map((q) => q.subject.value);
  }

  /** Named subjects typed with the given class. */
  instances(cls: string): string[] {
    return [...new Set(this.subjects(RDF_TYPE, cls))].sort();
  }

  /** True if any quad has this IRI as its subject. */
  isDescribed(iri: string): boolean {
    return this.bySubject.has('N:' + iri);
  }

  quadsAbout(term: Term): Quad[] {
    return this.bySubject.get(key(term)) ?? [];
  }

  quadsReferencing(term: Term): Quad[] {
    return this.byObject.get(key(term)) ?? [];
  }

  /** All distinct named subjects. */
  namedSubjects(): string[] {
    return [...this.bySubject.keys()].filter((k) => k.startsWith('N:')).map((k) => k.slice(2)).sort();
  }
}

function key(t: Term): string {
  return t.termType === 'NamedNode' ? 'N:' + t.value : t.termType === 'BlankNode' ? 'B:' + t.value : 'L:' + t.value;
}

function push<K, V>(m: Map<K, V[]>, k: K, v: V) {
  const list = m.get(k);
  if (list) list.push(v);
  else m.set(k, [v]);
}

/**
 * Address helpers for Graphlist IRIs (design: "IRI scheme"). Lists, sectors and topics
 * live under a plural topic (/companies/ai, /companies/ai/de, /companies/technology,
 * /companies); things under a singular type (/company/anthropic).
 */
export function iriParts(ctx: Pick<CheckContext, 'baseIri' | 'topics' | 'entityTypes'>) {
  const base = escape(ctx.baseIri.replace(/\/$/, ''));
  const slug = '[a-z0-9]+(?:-[a-z0-9]+)*';
  const alt = (xs: string[]) => xs.map(escape).join('|') || '(?!)';
  const topicPath = new RegExp(`^${base}/((?:${alt(ctx.topics)})(?:/${slug}){0,2})#id$`);
  const entity = new RegExp(`^${base}/((?:${alt(ctx.entityTypes)}))/(${slug})#id$`);
  return {
    /** "companies/ai" or "companies/ai/de" for a list, sector or topic IRI ending in #id. */
    topicPath: (iri: string) => topicPath.exec(iri)?.[1],
    /** The slug of a thing IRI (/company/anthropic#id → anthropic). */
    entitySlug: (iri: string) => entity.exec(iri)?.[2],
    /** The type segment of a thing IRI (/company/anthropic#id → company). */
    entityType: (iri: string) => entity.exec(iri)?.[1],
    page: (iri: string) => iri.split('#')[0] ?? iri,
    fragment: (iri: string) => (iri.includes('#') ? iri.slice(iri.indexOf('#') + 1) : ''),
  };
}

function escape(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export const v = (check: string, message: string, focusNode?: string): Finding => ({ severity: 'violation', check, message, ...(focusNode ? { focusNode } : {}) });
export const w = (check: string, message: string, focusNode?: string): Finding => ({ severity: 'warning', check, message, ...(focusNode ? { focusNode } : {}) });
