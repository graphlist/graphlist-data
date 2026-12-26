/** Date rules and the SKOS hierarchy. */
import { type Check, type Finding, NS, v } from './graph.ts';

/** No date after the build date; last review not before creation (Req 8.6, 8.14). */
export const dateRules: Check = (g, ctx) => {
  const out: Finding[] = [];
  const datePredicates = [NS.dcterms + 'created', NS.schema + 'lastReviewed', ctx.vocabularyNamespace + 'accessed'];
  for (const q of g.quads) {
    if (!datePredicates.includes(q.predicate.value) || q.object.termType !== 'Literal') continue;
    if (q.object.value > ctx.buildDate) {
      out.push(v('date-rules', `${q.predicate.value.split(/[#/]/).pop()} ${q.object.value} is later than the build date ${ctx.buildDate}.`, q.subject.value));
    }
  }
  for (const sel of g.instances(ctx.vocabularyNamespace + 'Selection')) {
    const created = g.objects(sel, NS.dcterms + 'created')[0]?.value;
    const reviewed = g.objects(sel, NS.schema + 'lastReviewed')[0]?.value;
    if (created && reviewed && reviewed < created) {
      out.push(v('date-rules', `Last reviewed (${reviewed}) is earlier than created (${created}).`, sel));
    }
  }
  return out;
};

/** skos:broader must not form cycles (Req 13.4). Every Category on a cycle is reported. */
export const broaderCycle: Check = (g, ctx) => {
  const cats = g.instances(ctx.vocabularyNamespace + 'Category');
  const parents = new Map(cats.map((c) => [c, g.iris(c, NS.skos + 'broader')]));
  const onCycle = new Set<string>();
  for (const start of cats) {
    // Is `start` reachable from its own parents?
    const stack = [...(parents.get(start) ?? [])];
    const seen = new Set<string>();
    while (stack.length > 0) {
      const c = stack.pop()!;
      if (c === start) { onCycle.add(start); break; }
      if (seen.has(c)) continue;
      seen.add(c);
      stack.push(...(parents.get(c) ?? []));
    }
  }
  return [...onCycle].sort().map((c) => v('broader-cycle', 'skos:broader links form a loop through this Category; a parent cannot also be its descendant.', c));
};
