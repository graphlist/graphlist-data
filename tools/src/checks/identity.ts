/** Identity checks: slugs, external identifiers, member types, orphans. */
import { type Check, type Finding, NS, RDF_TYPE, iriParts, v, w } from './graph.ts';

/**
 * Previous addresses (graphlist:previousSlug, graphlist:previousType on things, graphlist:previousTopic on lists) never
 * collide with another resource's current or previous address (Req 3.17, 11.9).
 * Addresses are compared as paths: "companies/ai", "companies/ai/de", "company/acme".
 */
export const slugCollision: Check = (g, ctx) => {
  const { topicPath, entitySlug, entityType } = iriParts(ctx);
  const graphlist = (l: string) => ctx.vocabularyNamespace + l;
  const out: Finding[] = [];
  const kindOf = new Map<string, string>();
  for (const [cls, kind] of [['Category', 'Category'], ['Sector', 'Sector']] as const) {
    for (const r of g.instances(graphlist(cls))) if (topicPath(r) !== undefined) kindOf.set(r, kind);
  }
  for (const s of g.namedSubjects()) if (entitySlug(s) !== undefined) kindOf.set(s, 'Entity');
  const pathOf = (r: string) => topicPath(r) ?? `${entityType(r)}/${entitySlug(r)}`;

  const current = new Map([...kindOf.keys()].map((r) => [pathOf(r), r]));
  const previous = new Map<string, string[]>();
  for (const r of kindOf.keys()) {
    const segments = pathOf(r).split('/');
    const slugs = [segments.at(-1)!, ...g.objects(r, graphlist('previousSlug')).map((p) => p.value)];
    // Things may have had another type, lists another topic (graphlist:previousTopic).
    const types = kindOf.get(r) === 'Entity' ? [segments[0]!, ...g.objects(r, graphlist('previousType')).map((t) => t.value)]
      : kindOf.get(r) === 'Category' ? [segments[0]!, ...g.objects(r, graphlist('previousTopic')).map((t) => t.value)] : [segments[0]!];
    // Every combination of a current-or-previous type and slug, except current + current.
    types.forEach((type, ti) => slugs.forEach((slug, si) => {
      if (ti === 0 && si === 0) return;
      const old = [type, ...segments.slice(1, -1), slug].join('/');
      previous.set(old, [...new Set([...(previous.get(old) ?? []), r])]);
    }));
  }
  for (const [path, owners] of previous) {
    for (const r of owners) {
      const kind = kindOf.get(r)!;
      const holder = current.get(path);
      if (holder === r) out.push(v('slug-collision', `Previous address "/${path}" is this ${kind}'s own current address.`, r));
      else if (holder) out.push(v('slug-collision', `Previous address "/${path}" is the current address of <${holder}>; the redirect would hide that ${kindOf.get(holder)}.`, r));
      if (owners.length > 1) out.push(v('slug-collision', `Previous address "/${path}" is also claimed by ${owners.filter((o) => o !== r).map((o) => `<${o}>`).join(', ')}.`, r));
    }
  }
  return out;
};

/** No two Entities share an owl:sameAs target (Req 7.5). */
export const sameAsUnique: Check = (g) => {
  const byTarget = new Map<string, string[]>();
  for (const q of g.quads) {
    if (q.predicate.value !== NS.owl + 'sameAs' || q.subject.termType !== 'NamedNode') continue;
    byTarget.set(q.object.value, [...new Set([...(byTarget.get(q.object.value) ?? []), q.subject.value])]);
  }
  return [...byTarget].filter(([, owners]) => owners.length > 1).flatMap(([target, owners]) =>
    owners.map((o) => v('sameas-unique', `<${target}> is also claimed by ${owners.filter((x) => x !== o).map((x) => `<${x}>`).join(', ')}; these are probably duplicates.`, o)));
};

/** Selected Entities have the Category's member type or a Schema.org subclass of it (Req 6.7). */
export const memberType: Check = (g, ctx) => {
  const graphlist = (l: string) => ctx.vocabularyNamespace + l;
  const out: Finding[] = [];
  for (const cat of g.instances(graphlist('Category'))) {
    for (const m of g.iris(cat, graphlist('memberType'))) {
      if (!(m in ctx.schemaOrgParents)) out.push(v('member-type', `graphlist:memberType <${m}> is not a Schema.org class.`, cat));
    }
  }
  for (const sel of g.instances(graphlist('Selection'))) {
    const required = g.iris(sel, graphlist('forCategory')).flatMap((c) => g.iris(c, graphlist('memberType')));
    if (required.length !== 1) continue; // SHACL reports the count
    const m = required[0]!;
    for (const entry of g.iris(sel, graphlist('hasEntry'))) {
      for (const e of g.iris(entry, graphlist('entity'))) {
        const types = g.iris(e, RDF_TYPE);
        if (types.length === 0) continue; // entity-exists / SHACL report this
        if (!types.some((t) => isSubclassOf(t, m, ctx.schemaOrgParents))) {
          out.push(v('member-type', `This list requires <${m}>, but <${e}> is ${types.map((t) => `<${t}>`).join(', ')}.`, entry));
        }
      }
    }
  }
  return out;
};

export function isSubclassOf(cls: string, ancestor: string, parents: Record<string, string[]>): boolean {
  const queue = [cls];
  const seen = new Set<string>();
  while (queue.length > 0) {
    const c = queue.shift()!;
    if (c === ancestor) return true;
    if (seen.has(c)) continue;
    seen.add(c);
    queue.push(...(parents[c] ?? []));
  }
  return false;
}

/**
 * Things not used by any entry (Req 3.19, warning). A person is published as the
 * author of a listed book, never as a pick, so it counts as used when a thing
 * names it with schema:author (Req 18.15).
 */
export const orphanEntity: Check = (g, ctx) => {
  const { entitySlug, entityType } = iriParts(ctx);
  const out: Finding[] = [];
  for (const s of g.namedSubjects()) {
    if (entitySlug(s) === undefined) continue;
    if (entityType(s) === 'person') {
      if (g.subjects(NS.schema + 'author', s).length === 0) {
        out.push(w('orphan-entity', 'This person is not the author of any thing on Graphlist. Remove its file, or link a book to it with schema:author.', s));
      }
    } else if (g.subjects(ctx.vocabularyNamespace + 'entity', s).length === 0) {
      out.push(w('orphan-entity', 'This Entity is not in any list. Remove its file, or add it to a Selection.', s));
    }
  }
  return out;
};
