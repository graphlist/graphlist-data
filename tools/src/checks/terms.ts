/** Checks on the vocabulary and term usage. */
import type { Term } from 'n3';
import { type Check, type Finding, NS, v } from './graph.ts';

/** Every graphlist: IRI used in the data is defined by the ontology (Req 11.10). */
export const undefinedTerm: Check = (g, ctx) => {
  const seen = new Set<string>();
  const out: Finding[] = [];
  for (const q of g.quads) {
    for (const t of [q.predicate, q.object] as Term[]) {
      if (t.termType !== 'NamedNode' || !t.value.startsWith(ctx.vocabularyNamespace) || ctx.definedTerms.has(t.value)) continue;
      const k = `${q.subject.value} ${t.value}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(v('undefined-term', `<${t.value}> is not defined in the vocabulary (typo?).`, q.subject.termType === 'NamedNode' ? q.subject.value : undefined));
    }
  }
  return out;
};

const RANK_LIKE = /^(rank|ranking|position|score|order|rating)$/i;

/** No rank-like property anywhere in the data (Req 6.4, 8.16). */
export const noRank: Check = (g) => {
  const seen = new Set<string>();
  return g.quads.flatMap((q) => {
    const local = q.predicate.value.split(/[#/]/).pop() ?? '';
    const k = `${q.subject.value} ${q.predicate.value}`;
    if (!RANK_LIKE.test(local) || seen.has(k)) return [];
    seen.add(k);
    return [v('no-rank', `Selections are unordered; <${q.predicate.value}> expresses a rank or position and is not allowed.`, q.subject.termType === 'NamedNode' ? q.subject.value : undefined)];
  });
};

/** No blank nodes (Req 5.10). Reported once per blank node, at its nearest named ancestor. */
export const noBlankNodes: Check = (g) => {
  const blanks = new Map<string, Term>();
  for (const q of g.quads) {
    for (const t of [q.subject, q.object] as Term[]) if (t.termType === 'BlankNode') blanks.set(t.value, t);
  }
  return [...blanks.values()].map((b) => {
    const ancestor = namedAncestor(g, b, new Set());
    return v('no-blank-nodes', 'Anonymous [ … ] nodes are not allowed; give the node its own address.', ancestor);
  }).filter((f, i, all) => all.findIndex((x) => x.focusNode === f.focusNode) === i);
};

function namedAncestor(g: Parameters<Check>[0], t: Term, visited: Set<string>): string | undefined {
  if (t.termType === 'NamedNode') return t.value;
  if (visited.has(t.value)) return undefined;
  visited.add(t.value);
  for (const q of g.quadsReferencing(t)) {
    const found = namedAncestor(g, q.subject, visited);
    if (found) return found;
  }
  return undefined;
}

/** The `graphlist cite` placeholder title is never published (Req 8.12, 8.13). */
export const todoTitle: Check = (g, ctx) =>
  g.instances(ctx.vocabularyNamespace + 'Citation').flatMap((c) =>
    g.objects(c, NS.dcterms + 'title').some((t) => t.value.trim().toUpperCase() === 'TODO')
      ? [v('todo-title', 'Citation title is still the "TODO" placeholder; replace it with the source\'s real title.', c)]
      : []);
