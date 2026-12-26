/**
 * Address rules (task 23.2): the slug rules (tasks.md Notes, address decision 3),
 * country codes at the third level, reserved names, and thing types that match
 * their address. Rules 4, 5 and 7 (short, plural, common name) need judgement and
 * are left to review.
 */
import { type Check, type CheckContext, type Finding, RDF_TYPE, NS, iriParts, v, w } from './graph.ts';

const graphlist = (ctx: CheckContext, local: string) => ctx.vocabularyNamespace + local;

/** Categories and Sectors with their address segments, e.g. ["companies", "ai", "de"]. */
function addressed(g: Parameters<Check>[0], ctx: CheckContext, cls: 'Category' | 'Sector'): { iri: string; segments: string[] }[] {
  const { topicPath } = iriParts(ctx);
  return g.instances(graphlist(ctx, cls)).flatMap((iri) => {
    const path = topicPath(iri);
    return path === undefined ? [] : [{ iri, segments: path.split('/') }];
  });
}

const YEAR = /^(19|20)[0-9]{2}$/;
const BANNED_WORDS = new Set(['best', 'top', 'companies']);

/** Rule 3: list slugs never contain "best", "top", a year or "companies". */
export const listSlugWords: Check = (g, ctx) =>
  addressed(g, ctx, 'Category').flatMap(({ iri, segments }) => {
    const bad = segments[1]!.split('-').filter((t) => BANNED_WORDS.has(t) || YEAR.test(t));
    return bad.length === 0 ? [] : [v('list-slug-words', `List slug "${segments[1]}" contains ${bad.map((t) => `"${t}"`).join(', ')}. Keep addresses clean: "best", "top", years and "companies" go in the title, not the slug.`, iri)];
  });

/** Rule 6: list and sector slugs never equal a topic, sector, thing type or site page name. */
export const reservedSlug: Check = (g, ctx) => {
  const sectors = addressed(g, ctx, 'Sector');
  const sectorSlugs = new Set(sectors.map((s) => s.segments[1]!));
  const reserved = (slug: string) =>
    ctx.topics.includes(slug) ? 'a topic' : ctx.entityTypes.includes(slug) ? 'a thing type' : ctx.reservedNames.includes(slug) ? 'a site page name' : undefined;
  const out: Finding[] = [];
  for (const { iri, segments } of sectors) {
    const why = reserved(segments[1]!);
    if (why) out.push(v('reserved-slug', `Sector slug "${segments[1]}" is ${why}; choose another.`, iri));
  }
  for (const { iri, segments } of addressed(g, ctx, 'Category')) {
    const why = reserved(segments[1]!) ?? (sectorSlugs.has(segments[1]!) ? 'a sector slug' : undefined);
    if (why) out.push(v('reserved-slug', `List slug "${segments[1]}" is ${why}; choose another.`, iri));
  }
  return out;
};

/**
 * ISO country codes at the third level only: /{topic}/{slug}/{country} is a country
 * version of /{topic}/{slug}, with a matching graphlist:countryCode and skos:broader.
 */
export const countryLevel: Check = (g, ctx) => {
  const base = ctx.baseIri.replace(/\/$/, '');
  const out: Finding[] = [];
  for (const { iri, segments } of addressed(g, ctx, 'Category')) {
    const codes = g.objects(iri, graphlist(ctx, 'countryCode')).map((t) => t.value);
    if (segments.length === 2) {
      if (codes.length > 0) out.push(v('country-level', `Only a country version (/${segments.join('/')}/${codes[0]}) may have graphlist:countryCode; this is the worldwide list.`, iri));
      continue;
    }
    if (segments[0] === 'places') {
      out.push(v('country-level', 'City lists under /places are not built yet; the third level of a /places address will be a city.', iri));
      continue;
    }
    const code = segments[2]!;
    if (!ctx.countryCodes.has(code)) {
      const hint = code === 'uk' ? ' The United Kingdom is "gb".' : '';
      out.push(v('country-level', `"${code}" is not an ISO 3166-1 alpha-2 country code; the third level of a list address must be one.${hint}`, iri));
    }
    if (codes.length !== 1 || codes[0] !== code) {
      out.push(v('country-level', `A country version needs graphlist:countryCode "${code}", matching its address.`, iri));
    }
    const worldwide = `${base}/${segments[0]}/${segments[1]}#id`;
    if (!g.iris(iri, NS.skos + 'broader').includes(worldwide)) {
      out.push(v('country-level', `A country version needs skos:broader <${worldwide}>, the worldwide list.`, iri));
    }
  }
  return out;
};

/** Steps from `cls` up to `ancestor` in the Schema.org hierarchy, or Infinity. */
function distance(cls: string, ancestor: string, parents: Record<string, string[]>): number {
  let frontier = [cls];
  const seen = new Set<string>();
  for (let d = 0; frontier.length > 0; d++) {
    if (frontier.includes(ancestor)) return d;
    frontier.forEach((c) => seen.add(c));
    frontier = [...new Set(frontier.flatMap((c) => parents[c] ?? []))].filter((c) => !seen.has(c));
  }
  return Infinity;
}

/**
 * Type matches address: a thing lives under the type whose Schema.org class is the
 * closest ancestor of its own type (a CollegeOrUniversity is a university, not a company).
 * Ties are allowed: a LocalBusiness may be a company or a place.
 */
export const entityType: Check = (g, ctx) => {
  const { entityType: typeOf } = iriParts(ctx);
  const out: Finding[] = [];
  for (const iri of g.namedSubjects()) {
    const current = typeOf(iri);
    if (current === undefined) continue;
    const classes = g.iris(iri, RDF_TYPE);
    if (classes.length === 0) continue; // SHACL reports a missing type
    const score = (type: string) => Math.min(...classes.flatMap((c) => (ctx.entityTypeClasses[type] ?? []).map((a) => distance(c, a, ctx.schemaOrgParents))));
    const scores = ctx.entityTypes.map((t) => [t, score(t)] as const);
    const best = Math.min(...scores.map(([, s]) => s));
    const home = scores.filter(([, s]) => s === best && s !== Infinity).map(([t]) => t);
    if (home.length === 0) {
      out.push(v('entity-type', `${classes.map((c) => `<${c}>`).join(', ')} matches no thing type in config (entityTypes).`, iri));
    } else if (!home.includes(current)) {
      out.push(v('entity-type', `A ${classes.map((c) => c.replace(NS.schema, 'schema:')).join(', ')} belongs under /${home.join('/ or /')}/, not /${current}/. Move the file to data/entities/${home[0]}/ and add graphlist:previousType "${current}" if the old address was published.`, iri));
    }
  }
  return out;
};

const LEGAL_FORMS = new Set(['inc', 'incorporated', 'ltd', 'limited', 'llc', 'llp', 'plc', 'corp', 'corporation', 'gmbh', 'ag', 'sa', 'sas', 'sarl', 'srl', 'bv', 'nv', 'oy', 'oyj', 'ab', 'asa', 'kk', 'pty', 'pvt']);

/** Rule 8: thing slugs carry no legal form (Inc., Ltd., AG, plc…). */
export const legalForm: Check = (g, ctx) => {
  const { entitySlug } = iriParts(ctx);
  return g.namedSubjects().flatMap((iri) => {
    const slug = entitySlug(iri);
    const last = slug?.split('-').at(-1);
    return last && slug!.includes('-') && LEGAL_FORMS.has(last)
      ? [v('legal-form', `Thing slug "${slug}" ends in the legal form "${last}"; use the common name without it.`, iri)]
      : [];
  });
};

/** British spellings (slug rule 1), with the American form. Matched against whole hyphen-separated words. */
const BRITISH: [RegExp, (m: string) => string][] = [
  [/^(tyre|tyres)$/, (m) => m.replace('y', 'i')],
  [/^(fibre|theatre|centre|metre|litre|kilometre|calibre|lustre|spectre|sombre)(s?)$/, (m) => m.replace(/re(s?)$/, 'er$1')],
  [/^(colour|flavour|favourite|behaviour|labour|harbour|neighbour|honour|humour|vapour|armour|odour|rumour|parlour)(s?|ed|ing|ite|ites)$/, (m) => m.replace('our', 'or')],
  [/^(aluminium)$/, () => 'aluminum'],
  [/^(jewellery|jeweller|jewellers)$/, (m) => ({ jewellery: 'jewelry', jeweller: 'jeweler', jewellers: 'jewelers' } as Record<string, string>)[m] ?? m],
  [/^(defence|licence|offence|pretence)$/, (m) => m.replace('ence', 'ense')],
  [/^(catalogue|catalogues|analogue)$/, (m) => m.replace(/ue(s?)$/, '$1')],
  [/^(programme|programmes)$/, (m) => m.replace('mme', 'm')],
  [/^(travelling|traveller|travellers|tunnelling|modelling|labelling|fuelling|cancelled|cancelling|counselling|counsellor|counsellors|marshalling|signalling|levelling|jewelling)$/, (m) => m.replace('ll', 'l')],
  [/^(organis|recognis|specialis|optimis|customis|personalis|digitalis|globalis|visualis|utilis|commercialis|industrialis|privatis|standardis|minimis|maximis|prioritis|categoris|summaris|authoris|finalis|monetis|tokenis|capitalis|hospitalis|immunis|sterilis|stabilis|moisturis)(e|es|ed|er|ers|ing|ation|ations)$/, (m) => m.replace(/is(e|es|ed|er|ers|ing|ation|ations)$/, 'iz$1')],
  [/^(analyse|analysed|analyser|analysers|catalyse|paralyse)$/, (m) => m.replace('yse', 'yze')],
  [/^(paediatric|paediatrics|paediatrician|orthopaedic|orthopaedics|anaesthesia|anaesthetic|anaesthetics|haematology|oesophageal|oestrogen|foetal|gynaecology|leukaemia|anaemia|encyclopaedia)$/, (m) => m.replace(/ae|oe/, (x) => x[1]!)],
  [/^(cheque|cheques)$/, (m) => m.replace('que', 'ck')],
  [/^(grey|mould|moulds|plough|pyjamas|aeroplane|aeroplanes|storey|storeys|kerb|draught|sulphur|manoeuvre|ageing|sceptic|sceptical|enrolment|fulfilment|judgement|practise|tonne|tonnes)$/, (m) => ({ grey: 'gray', mould: 'mold', moulds: 'molds', plough: 'plow', pyjamas: 'pajamas', aeroplane: 'airplane', aeroplanes: 'airplanes', storey: 'story', storeys: 'stories', kerb: 'curb', draught: 'draft', sulphur: 'sulfur', manoeuvre: 'maneuver', ageing: 'aging', sceptic: 'skeptic', sceptical: 'skeptical', enrolment: 'enrollment', fulfilment: 'fulfillment', judgement: 'judgment', practise: 'practice', tonne: 'ton', tonnes: 'tons' } as Record<string, string>)[m] ?? m],
];

export function britishWords(slug: string): { word: string; american: string }[] {
  return slug.split('-').flatMap((word) => {
    for (const [re, fix] of BRITISH) if (re.test(word)) return [{ word, american: fix(word) }];
    return [];
  });
}

/**
 * Rule 1: American English. A violation for list and sector slugs; only a warning
 * for thing slugs, which follow the thing's own name (a British company may be
 * called "Colour Works").
 */
export const britishSpelling: Check = (g, ctx) => {
  const { entitySlug } = iriParts(ctx);
  const out: Finding[] = [];
  const report = (iri: string, slug: string, kind: string, f: typeof v) => {
    const found = britishWords(slug);
    if (found.length > 0) out.push(f('british-spelling', `${kind} slug "${slug}" uses British spelling: ${found.map((x) => `"${x.word}" → "${x.american}"`).join(', ')}. Slugs use American English.`, iri));
  };
  for (const { iri, segments } of addressed(g, ctx, 'Category')) report(iri, segments[1]!, 'List', v);
  for (const { iri, segments } of addressed(g, ctx, 'Sector')) report(iri, segments[1]!, 'Sector', v);
  for (const iri of g.namedSubjects()) {
    const slug = entitySlug(iri);
    if (slug) report(iri, slug, 'Thing', w);
  }
  return out;
};
