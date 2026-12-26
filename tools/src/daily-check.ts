/**
 * Daily check (DAILY-CHECK-PLAN.md): every list, every day.
 *
 * A list passes when, for every pick:
 *   1. every cited source link answers (link-check: no broken, moved, unreachable or manual-check);
 *   2. the thing's Wikidata item exists and is not merged into another;
 *   3. the reason's facts are still in its cited Wikipedia lead;
 *   4. that lead has not newly started to say the thing is defunct, acquired, past tense…
 *
 * Checks 3 and 4 compare against a baseline stored from earlier runs (checks/leads.json),
 * so only real changes are reported: a lead is re-read in depth only when its text changed,
 * and a reason token counts only if it was in the lead when the baseline was taken.
 * Rewording that keeps the facts passes; a fact that disappears from the lead and the whole
 * article fails.
 *
 * Results are written to checks/daily.json; the site shows each list's "Sources verified" date
 * from it. Nothing here changes list content, except mechanical fixes with --fix (a moved link
 * gets its new address, a merged Wikidata item its new ID), which the workflow puts in a pull
 * request for the curator.
 */
import { createHash } from 'node:crypto';
import type { Quad } from 'n3';
import { Graph, NS } from './checks/graph.ts';
import type { LinkFinding } from './link-check.ts';
import type { WikidataFinding } from './wikidata.ts';
import type { Fetch } from './http.ts';

export const WIKI_UA = 'Graphlist-DailyCheck/1.0 (+https://graphlist.net/methodology; hello@graphlist.net)';

export type Entry = { entry: string; entity: string; entityName: string; wikidata?: string; rationale: string; sources: string[] };
/** sources: the list's own "Based on" sources (Selection citations). */
export type List = { path: string; category: string; selection: string; sources: string[]; entries: Entry[] };

export type ProblemKind =
  | 'source-broken' | 'source-moved' | 'source-unreachable' | 'source-manual-check'
  | 'wikidata-missing' | 'wikidata-redirected'
  | 'reason-fact-missing' | 'status-changed' | 'lead-missing';

export type Problem = { kind: ProblemKind; entry?: string; entity?: string; source?: string; target?: string; message: string; fixable: boolean };
export type ListResult = { path: string; status: 'pass' | 'fail'; lastPassed: string | null; problems: Problem[] };

export type DailyReport = {
  schemaVersion: 1;
  report: 'daily-check';
  dataCommit: string;
  runDate: string;
  summary: { lists: number; passed: number; failed: number; problems: number; byKind: Record<string, number> };
  lists: ListResult[];
};

/** Baseline per entry and cited Wikipedia article. */
export type LeadRecord = { article: string; reasonHash: string; leadHash: string; found: string[]; status: string[] };
export type LeadsFile = { schemaVersion: 1; entries: Record<string, LeadRecord> };

const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);

// ------------------------------------------------------------------ lists from the data

/** Every list with its entries, entities, reasons and cited sources. */
export function listsOf(quads: Quad[], ns: string, baseIri: string): List[] {
  const g = new Graph(quads);
  const out: List[] = [];
  for (const selection of g.instances(ns + 'Selection')) {
    const category = g.iris(selection, ns + 'forCategory')[0];
    if (!category) continue;
    const path = category.slice(baseIri.length + 1).replace(/#id$/, '');
    const entries: Entry[] = [];
    for (const entry of g.iris(selection, ns + 'hasEntry').sort()) {
      const entity = g.iris(entry, ns + 'entity')[0];
      if (!entity) continue;
      const wikidata = g.iris(entity, NS.owl + 'sameAs').find((i) => i.startsWith('http://www.wikidata.org/entity/'));
      const sources = g.iris(entry, ns + 'citation').flatMap((c) => g.iris(c, ns + 'source')).sort();
      entries.push({
        entry,
        entity,
        entityName: g.objects(entity, NS.schema + 'name')[0]?.value ?? '',
        ...(wikidata ? { wikidata } : {}),
        rationale: g.objects(entry, ns + 'rationale')[0]?.value ?? '',
        sources,
      });
    }
    const sources = g.iris(selection, ns + 'citation').flatMap((c) => g.iris(c, ns + 'source')).sort();
    out.push({ path, category, selection, sources, entries });
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : 1));
}

// ------------------------------------------------------------------ reason tokens

// Compare without accents, case, dash or apostrophe variants; hyphens count as spaces.
export const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[\u2010-\u2015\u2212-]/g, ' ').replace(/[\u2018\u2019]/g, "'").toLowerCase();
const RANK = /\b(largest|biggest|leading|best|top|most|first|world'?s|number one|oldest|greatest|major)\b/gi;

/** The checkable facts of a reason: numbers, capitalized names (not sentence-initial, not the thing's own name) and ranking words. */
export function reasonTokens(reason: string, ownName: string): string[] {
  const own = norm(ownName);
  const out = new Set<string>();
  for (const m of reason.matchAll(/\d[\d,.]*\d|\d/g)) out.add(m[0].replace(/,/g, '').replace(/\.$/, ''));
  for (const m of reason.matchAll(/(?<![.!?]\s)(?<!^)\b[A-ZÀ-Ý][\p{L}'’.&-]+/gu)) {
    const word = m[0].replace(/[.'’]+$/g, '');
    if (word.length >= 3 && !own.includes(norm(word))) out.add(word);
  }
  for (const m of reason.matchAll(RANK)) out.add(m[0].toLowerCase());
  return [...out].sort();
}

/** Whether `text` contains a token; numbers also match with thousands separators removed. */
export function contains(text: string, token: string): boolean {
  const t = norm(text);
  if (/^\d/.test(token)) return t.replace(/(\d),(?=\d{3})/g, '$1').includes(token) || t.includes(token);
  return t.includes(norm(token));
}

const STATUS: [string, RegExp][] = [
  ['past-tense', /\b(was an?|were an?)\b/i],
  ['defunct', /\b(defunct|ceased operations|shut down|dissolved|liquidat\w+|went bankrupt|bankruptcy)\b/i],
  ['discontinued', /\bdiscontinued\b/i],
  ['acquired', /\b(was acquired|acquired by|was bought by|taken private)\b/i],
  ['merged', /\bmerged (into|with)\b/i],
  ['renamed', /\b(renamed|rebranded)\b/i],
];

/** Status signals in a lead. Past tense only counts in the opening (the definition sentence). */
export function statusOf(lead: string): string[] {
  return STATUS.filter(([name, re]) => re.test(name === 'past-tense' ? lead.slice(0, 250) : lead)).map(([n]) => n);
}

// ------------------------------------------------------------------ Wikipedia leads

export function wikipediaTitle(url: string): string | undefined {
  const m = /^https:\/\/en\.wikipedia\.org\/wiki\/(.+)$/.exec(url);
  if (!m) return undefined;
  try { return decodeURIComponent(m[1]!).replace(/_/g, ' '); } catch { return undefined; }
}

type FetchLeadsOpts = { fetch?: Fetch; delayMs?: number; full?: boolean };

/** Leads (or full articles with full: true) for many titles: 20 per request, paced, with a retry on HTTP 429. */
export async function fetchLeads(titles: string[], opts: FetchLeadsOpts = {}): Promise<Map<string, string | null>> {
  const fetchFn = opts.fetch ?? fetch;
  const delay = opts.delayMs ?? 1000;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const out = new Map<string, string | null>();
  const size = opts.full ? 1 : 20; // the extracts API returns whole articles one at a time
  for (let i = 0; i < titles.length; i += size) {
    const batch = titles.slice(i, i + size);
    const url = `https://en.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&redirects=1&prop=extracts&explaintext=1${opts.full ? '' : '&exintro=1&exlimit=20'}&titles=${encodeURIComponent(batch.join('|'))}`;
    let body: { query?: { pages?: { title: string; missing?: boolean; extract?: string }[]; normalized?: { from: string; to: string }[]; redirects?: { from: string; to: string }[] } } | undefined;
    for (let attempt = 0; attempt < 3 && !body; attempt++) {
      const res = await fetchFn(url, { headers: { 'user-agent': WIKI_UA } });
      if (res.status === 429 || res.status >= 500) { await sleep(60_000); continue; }
      body = await res.json();
    }
    if (!body) throw new Error(`Wikipedia did not answer for ${batch.length} title(s) after 3 attempts.`);
    const alias = new Map<string, string>();
    for (const n of body.query?.normalized ?? []) alias.set(n.from, n.to);
    for (const r of body.query?.redirects ?? []) alias.set(r.from, r.to);
    const page = new Map((body.query?.pages ?? []).map((p) => [p.title, p.missing ? null : (p.extract ?? '')]));
    for (const t of batch) {
      let k = t;
      for (let hops = 0; hops < 3 && alias.has(k); hops++) k = alias.get(k)!;
      out.set(t, page.has(k) ? page.get(k)! : null);
    }
    if (i + size < titles.length) await sleep(delay);
  }
  return out;
}

// ------------------------------------------------------------------ the check

export type DailyInput = {
  lists: List[];
  linkFindings: LinkFinding[];
  wikidataFindings: WikidataFinding[];
  leads: Map<string, string | null>;
  /** Full articles, fetched only for titles whose lead lost a fact. */
  fullArticle: (titles: string[]) => Promise<Map<string, string | null>>;
  previous?: DailyReport;
  baseline?: LeadsFile;
  runDate: string;
  dataCommit: string;
};

const LINK_KIND: Record<string, ProblemKind> = { broken: 'source-broken', moved: 'source-moved', unreachable: 'source-unreachable', 'manual-check': 'source-manual-check' };

export async function dailyCheck(input: DailyInput): Promise<{ report: DailyReport; leads: LeadsFile }> {
  const bySource = new Map<string, LinkFinding>(input.linkFindings.map((f) => [f.source, f]));
  const byEntity = new Map<string, WikidataFinding>();
  for (const f of input.wikidataFindings) if (f.kind !== 'wikidata-label-mismatch') byEntity.set(f.entity, f);
  const prevPassed = new Map((input.previous?.lists ?? []).map((l) => [l.path, l.lastPassed]));
  const oldLeads = input.baseline?.entries ?? {};
  const newLeads: Record<string, LeadRecord> = {};

  // First pass: compare leads with the baseline; collect titles that need the full article.
  type Pending = { list: string; e: Entry; title: string; lead: string; rec: LeadRecord; lost: string[]; newStatus: string[] };
  const pending: Pending[] = [];
  const problems = new Map<string, Problem[]>();
  const add = (path: string, p: Problem) => problems.set(path, [...(problems.get(path) ?? []), p]);

  for (const l of input.lists) {
    for (const s of l.sources) {
      const f = bySource.get(s);
      if (f) add(l.path, { kind: LINK_KIND[f.kind]!, source: s, ...(f.target ? { target: f.target } : {}), message: `List source: ${f.message}`, fixable: f.kind === 'moved' && !!f.target });
    }
    for (const e of l.entries) {
      for (const s of e.sources) {
        const f = bySource.get(s);
        if (f) add(l.path, { kind: LINK_KIND[f.kind]!, entry: e.entry, source: s, ...(f.target ? { target: f.target } : {}), message: f.message, fixable: f.kind === 'moved' && !!f.target });
      }
      const wd = byEntity.get(e.entity);
      // source holds the old Wikidata IRI, so the fix replaces exactly that one.
      if (wd) add(l.path, { kind: wd.kind as ProblemKind, entity: e.entity, source: wd.wikidata, ...(wd.redirectTo ? { target: wd.redirectTo } : {}), message: wd.message, fixable: wd.kind === 'wikidata-redirected' && !!wd.redirectTo });

      for (const s of e.sources) {
        const title = wikipediaTitle(s);
        if (!title) continue;
        const key = `${e.entry} ${title}`;
        const lead = input.leads.get(title);
        if (lead === undefined) continue; // not fetched (e.g. a run limited to some lists)
        if (lead === null) {
          if (!bySource.has(s)) add(l.path, { kind: 'lead-missing', entry: e.entry, source: s, message: `The Wikipedia article "${title}" was not found.`, fixable: false });
          if (oldLeads[key]) newLeads[key] = oldLeads[key]!;
          continue;
        }
        const reasonHash = hash(e.rationale);
        const leadHash = hash(lead);
        const old = oldLeads[key];
        const tokens = reasonTokens(e.rationale, e.entityName);
        if (!old || old.reasonHash !== reasonHash) {
          // New entry or a changed reason: take the baseline now (the curator approved this text).
          newLeads[key] = { article: title, reasonHash, leadHash, found: tokens.filter((t) => contains(lead, t)), status: statusOf(lead) };
          continue;
        }
        if (old.leadHash === leadHash) { newLeads[key] = old; continue; }
        const lost = old.found.filter((t) => !contains(lead, t));
        const newStatus = statusOf(lead).filter((st) => !old.status.includes(st));
        const rec: LeadRecord = { ...old, leadHash, found: old.found.filter((t) => contains(lead, t)), status: statusOf(lead) };
        if (lost.length === 0 && newStatus.length === 0) { newLeads[key] = rec; continue; }
        pending.push({ list: l.path, e, title, lead, rec, lost, newStatus });
      }
    }
  }

  // Second pass: a fact that left the lead may still be in the article body; only then is it gone.
  const needFull = [...new Set(pending.filter((p) => p.lost.length > 0).map((p) => p.title))];
  const full = needFull.length ? await input.fullArticle(needFull) : new Map<string, string | null>();
  for (const p of pending) {
    const key = `${p.e.entry} ${p.title}`;
    const body = full.get(p.title) ?? '';
    const gone = p.lost.filter((t) => !contains(body ?? '', t));
    if (gone.length) add(p.list, { kind: 'reason-fact-missing', entry: p.e.entry, source: `https://en.wikipedia.org/wiki/${encodeURIComponent(p.title.replace(/ /g, '_'))}`, message: `The reason mentions ${gone.map((t) => `"${t}"`).join(', ')}, which the Wikipedia article "${p.title}" no longer contains.`, fixable: false });
    if (p.newStatus.length) add(p.list, { kind: 'status-changed', entry: p.e.entry, message: `The lead of "${p.title}" now says: ${p.newStatus.join(', ')}. Check whether the pick still belongs on the list.`, fixable: false });
    // Keep the old baseline while something is wrong, so the problem is reported again until fixed.
    newLeads[key] = gone.length || p.newStatus.length ? { ...oldLeads[key]! } : p.rec;
  }

  const lists: ListResult[] = input.lists.map((l) => {
    const ps = problems.get(l.path) ?? [];
    return { path: l.path, status: ps.length ? 'fail' : 'pass', lastPassed: ps.length ? (prevPassed.get(l.path) ?? null) : input.runDate, problems: ps };
  });
  const all = lists.flatMap((l) => l.problems);
  const byKind: Record<string, number> = {};
  for (const p of all) byKind[p.kind] = (byKind[p.kind] ?? 0) + 1;
  return {
    report: {
      schemaVersion: 1,
      report: 'daily-check',
      dataCommit: input.dataCommit,
      runDate: input.runDate,
      summary: { lists: lists.length, passed: lists.filter((l) => l.status === 'pass').length, failed: lists.filter((l) => l.status === 'fail').length, problems: all.length, byKind: Object.fromEntries(Object.entries(byKind).sort()) },
      lists,
    },
    leads: { schemaVersion: 1, entries: Object.fromEntries(Object.entries(newLeads).sort(([a], [b]) => (a < b ? -1 : 1))) },
  };
}

// ------------------------------------------------------------------ mechanical fixes

/**
 * Applies the fixable problems to Turtle text: a moved source gets its new address (and, for
 * Wikipedia, the citation title follows the new article name; the citation's accessed date and the
 * list's last-reviewed date become the run date); a merged Wikidata item gets its new ID.
 * Returns the new text, unchanged if nothing applied.
 */
export function applyFixes(turtle: string, problems: Problem[], runDate: string): string {
  let out = turtle;
  let listChanged = false;
  for (const p of problems) {
    if (!p.fixable || !p.target) continue;
    if (p.kind === 'source-moved' && p.source && out.includes(`<${p.source}>`)) {
      const oldTitle = wikipediaTitle(p.source);
      const newTitle = wikipediaTitle(p.target);
      out = out.replace(/(<[^>]+> a graphlist:Citation ;\n)([\s\S]*?\.\n)/g, (block, head: string, rest: string) => {
        if (!rest.includes(`<${p.source}>`)) return block;
        let r = rest.replace(`<${p.source}>`, `<${p.target}>`);
        if (oldTitle && newTitle) r = r.replace(`"${oldTitle} - Wikipedia"`, `"${newTitle} - Wikipedia"`);
        r = r.replace(/graphlist:accessed "\d{4}-\d{2}-\d{2}"/, `graphlist:accessed "${runDate}"`);
        return head + r;
      });
      listChanged = true;
    }
    if (p.kind === 'wikidata-redirected' && p.source) out = out.split(`<${p.source}>`).join(`<${p.target}>`);
  }
  if (listChanged) out = out.replace(/schema:lastReviewed "\d{4}-\d{2}-\d{2}"/, `schema:lastReviewed "${runDate}"`);
  return out;
}

// ------------------------------------------------------------------ issue text

export function summaryMarkdown(r: DailyReport, runUrl?: string): string {
  const failed = r.lists.filter((l) => l.status === 'fail');
  const lines = [
    `# Daily check: ${r.runDate}`,
    '',
    `${r.summary.passed} of ${r.summary.lists} lists passed. ${failed.length ? `${failed.length} need attention (${r.summary.problems} problem(s)).` : 'Nothing needs attention.'}`,
    '',
    'Fixable problems (moved links, merged Wikidata items) are in the pull request from the branch `daily-fixes`. The others need a decision: ask Kiro to draft the fix, then approve it.',
  ];
  for (const l of failed) {
    lines.push('', `## ${l.path}${l.lastPassed ? ` (last passed ${l.lastPassed})` : ''}`, '');
    for (const p of l.problems) lines.push(`- **${p.kind}**${p.fixable ? ' (fix in the pull request)' : ''}: ${p.message}${p.entry ? ` Entry: \`${p.entry.split('#').pop()}\`.` : ''}`);
  }
  if (runUrl) lines.push('', '---', `Run: ${runUrl}`);
  return lines.join('\n') + '\n';
}
