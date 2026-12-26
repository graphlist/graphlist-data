/** Structural checks on Categories, Selections, entries and citations. */
import { type Check, type Finding, iriParts, v } from './graph.ts';

const Graphlist = (ctx: { vocabularyNamespace: string }, local: string) => ctx.vocabularyNamespace + local;

/** At least 3 Categories (Req 1.12, 11.4). */
export const categoryCount: Check = (g, ctx) => {
  const n = g.instances(Graphlist(ctx, 'Category')).length;
  return n >= 3 ? [] : [v('category-count', `The dataset defines ${n} Categories; at least 3 are required.`)];
};

/** Exactly one Selection per Category (Req 1.13, 11.6). */
export const selectionPerCategory: Check = (g, ctx) =>
  g.instances(Graphlist(ctx, 'Category')).flatMap((cat) => {
    const n = g.subjects(Graphlist(ctx, 'forCategory'), cat).length;
    return n === 1 ? [] : [v('selection-per-category', `This Category has ${n} Selections; exactly one is required.`, cat)];
  });

/** Every entry belongs to exactly one Selection on its own page (Req 3.5, 1.14). */
export const entryInSelection: Check = (g, ctx) => {
  const { page } = iriParts(ctx);
  return g.instances(Graphlist(ctx, 'SelectionEntry')).flatMap((entry) => {
    const owners = g.subjects(Graphlist(ctx, 'hasEntry'), entry);
    if (owners.length !== 1) {
      return [v('entry-in-selection', `This entry is listed by ${owners.length} Selections; it must belong to exactly one (add it to graphlist:hasEntry, or remove it).`, entry)];
    }
    return page(owners[0]!) === page(entry) ? [] : [v('entry-in-selection', `This entry belongs to a Selection on another page (<${owners[0]}>).`, entry)];
  });
};

/** Entry IRIs match their Entity: #entry-{entity slug} (Req 3.5). */
export const entryIri: Check = (g, ctx) => {
  const { entitySlug, fragment } = iriParts(ctx);
  return g.instances(Graphlist(ctx, 'SelectionEntry')).flatMap((entry) => {
    const entities = g.iris(entry, Graphlist(ctx, 'entity'));
    if (entities.length !== 1) return []; // SHACL reports the count
    const slug = entitySlug(entities[0]!);
    if (slug === undefined) return [v('entry-iri', `graphlist:entity must point to a Graphlist Entity (/{type}/{slug}#id, with a type from config such as company or book), not <${entities[0]}>.`, entry)];
    return fragment(entry) === `entry-${slug}` ? [] : [v('entry-iri', `This entry selects "${slug}", so its address must end in #entry-${slug}.`, entry)];
  });
};

/** Citation IRIs: #citation-{entity slug}-{n} on entries, #source-{n} on Selections (Req 5.11). */
export const citationIri: Check = (g, ctx) => {
  const { fragment, page } = iriParts(ctx);
  const out: Finding[] = [];
  for (const sel of g.instances(Graphlist(ctx, 'Selection'))) {
    for (const c of g.iris(sel, Graphlist(ctx, 'citation'))) {
      if (page(c) !== page(sel) || !/^source-[1-9][0-9]*$/.test(fragment(c))) {
        out.push(v('citation-iri', `A list-level citation must be on the same page and end in #source-{n}; got <${c}>.`, sel));
      }
    }
  }
  for (const entry of g.instances(Graphlist(ctx, 'SelectionEntry'))) {
    const slug = fragment(entry).replace(/^entry-/, '');
    for (const c of g.iris(entry, Graphlist(ctx, 'citation'))) {
      if (page(c) !== page(entry) || !new RegExp(`^citation-${slug}-[1-9][0-9]*$`).test(fragment(c))) {
        out.push(v('citation-iri', `This entry's citations must be on the same page and end in #citation-${slug}-{n}; got <${c}>.`, entry));
      }
    }
  }
  return out;
};

/** Every selected Entity is described in the Graph_Source (Req 11.8). */
export const entityExists: Check = (g, ctx) =>
  g.instances(Graphlist(ctx, 'SelectionEntry')).flatMap((entry) =>
    g.iris(entry, Graphlist(ctx, 'entity'))
      .filter((e) => !g.isDescribed(e))
      .map((e) => v('entity-exists', `The selected Entity <${e}> has no description; add data/entities/{type}/{slug}.ttl.`, entry)));

/** An Entity appears at most once per Selection (Req 8.15, 11.7). */
export const entityOncePerSelection: Check = (g, ctx) =>
  g.instances(Graphlist(ctx, 'Selection')).flatMap((sel) => {
    const seen = new Map<string, number>();
    for (const entry of g.iris(sel, Graphlist(ctx, 'hasEntry'))) {
      for (const e of g.iris(entry, Graphlist(ctx, 'entity'))) seen.set(e, (seen.get(e) ?? 0) + 1);
    }
    return [...seen].filter(([, n]) => n > 1).map(([e, n]) => v('entity-once-per-selection', `<${e}> is selected ${n} times in this Selection.`, sel));
  });
