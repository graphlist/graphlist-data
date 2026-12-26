/** Validation_Run and authoring commands for the `graphlist` CLI (task 18). */
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig } from './config.ts';
import { formatLoadErrors, loadGraphSource } from './loader.ts';
import { checkSources, sourcesOf } from './link-check.ts';
import { checkWikidata } from './wikidata.ts';
import { staleness } from './staleness.ts';
import { countByKind, writeReport } from './reports.ts';
import { cite } from './cite.ts';
import { catFile } from './cat.ts';
import { examplesPass, runExamples } from './examples.ts';
import { hasBlockingProblems, summarize, type SummaryInput } from './summary.ts';
import { loadRepoTurtle } from './loader.ts';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fetchFacts, serializeCache, thingsWithWikidata, type FactsCache } from './facts.ts';

const today = () => new Date().toISOString().slice(0, 10);

function dataCommit(repoRoot: string): string {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot }).toString().trim();
  } catch {
    return 'unknown';
  }
}

async function loadData(repoRoot: string, dataDir: string | undefined) {
  const cfg = await loadConfig(join(repoRoot, 'config/graphlist.config.json'));
  const loaded = await loadGraphSource(dataDir ? resolve(dataDir) : join(repoRoot, 'data'), cfg, new URL(cfg.ontologyIri).origin);
  if (!loaded.ok) {
    console.error(formatLoadErrors(loaded.errors));
    throw new Error('Data files failed to load; run `graphlist validate` for details.');
  }
  return { cfg, quads: loaded.quads };
}

export async function linkCheckCommand(repoRoot: string, args: string[]): Promise<number> {
  const { values } = parseArgs({ args, options: { data: { type: 'string' }, report: { type: 'string' }, 'no-wikidata': { type: 'boolean' } } });
  const { cfg, quads } = await loadData(repoRoot, values.data);
  const links = await checkSources(quads, cfg.vocabularyNamespace);
  const wikidataIds = new Set(quads.filter((q) => q.object.value.startsWith('http://www.wikidata.org/entity/')).map((q) => q.object.value));
  const wd = values['no-wikidata'] ? [] : await checkWikidata(quads);
  const findings = [...links, ...wd];
  const path = resolve(values.report ?? join(repoRoot, 'reports/link-report.json'));
  await writeReport(repoRoot, 'link-report', {
    schemaVersion: 1,
    report: 'link',
    dataCommit: dataCommit(repoRoot),
    runDate: today(),
    summary: {
      sourcesChecked: sourcesOf(quads, cfg.vocabularyNamespace).size,
      wikidataItemsChecked: values['no-wikidata'] ? 0 : wikidataIds.size,
      findings: findings.length,
      byKind: countByKind(findings),
    },
    findings,
  }, path);
  for (const f of findings) console.log(`warning [${f.kind}] ${'source' in f ? f.source : f.entity}: ${f.message}`);
  console.log(`${findings.length} finding(s). Report: ${path}`);
  return 0; // Findings never fail the run (Req 11.16).
}

export async function stalenessCommand(repoRoot: string, args: string[]): Promise<number> {
  const { values } = parseArgs({ args, options: { data: { type: 'string' }, report: { type: 'string' }, 'run-date': { type: 'string' } } });
  const { cfg, quads } = await loadData(repoRoot, values.data);
  const runDate = values['run-date'] ?? today();
  const findings = staleness(quads, cfg.vocabularyNamespace, runDate, cfg.stalenessThresholdDays);
  const path = resolve(values.report ?? join(repoRoot, 'reports/staleness-report.json'));
  await writeReport(repoRoot, 'staleness-report', {
    schemaVersion: 1,
    report: 'staleness',
    dataCommit: dataCommit(repoRoot),
    runDate,
    thresholdDays: cfg.stalenessThresholdDays,
    summary: { findings: findings.length, byKind: countByKind(findings) },
    findings,
  }, path);
  for (const f of findings) console.log(`warning [${f.kind}] ${f.focusNode}: ${f.message}`);
  console.log(`${findings.length} finding(s). Report: ${path}`);
  return 0;
}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** A list's address path: {topic}/{slug} or {topic}/{slug}/{country}. */
const CATEGORY_PATH = /^[a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9]+(?:-[a-z0-9]+)*){1,2}$/;

export async function citeCommand(repoRoot: string, args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { category: { type: 'string' }, entry: { type: 'string' } } });
  const url = positionals[0];
  const path = values.category;
  if (!url || !path || !CATEGORY_PATH.test(path) || (values.entry !== undefined && !SLUG.test(values.entry))) {
    console.error('Usage: graphlist cite <url> --category <topic>/<slug>[/<country>] [--entry <slug>]');
    return 2;
  }
  const rel = `data/categories/${path}.ttl`;
  if (!existsSync(join(repoRoot, rel))) {
    console.error(`No such list file: ${rel}`);
    return 2;
  }
  const r = await cite({ file: join(repoRoot, rel), categoryPath: path, ...(values.entry ? { entrySlug: values.entry } : {}), url, date: today() });
  const subject = values.entry ? `</${path}#entry-${values.entry}>` : `</${path}#selection>`;
  console.log(r.block);
  console.log(`Added #${r.fragment} to ${rel}.`);
  console.log(`Next: add  graphlist:citation </${path}#${r.fragment}>  to ${subject}, review, and commit.`);
  if (r.usedPlaceholder) {
    console.warn('warning: the page title could not be fetched, so the title is "TODO". Replace it before committing; validation refuses "TODO".');
  }
  return 0;
}

export async function catCommand(repoRoot: string, args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { base: { type: 'string' } } });
  if (!positionals[0]) {
    console.error('Usage: graphlist cat <file> [--base <iri>]');
    return 2;
  }
  const cfg = await loadConfig(join(repoRoot, 'config/graphlist.config.json'));
  process.stdout.write(await catFile(resolve(positionals[0]), repoRoot, cfg, values.base));
  return 0;
}

export async function examplesCommand(repoRoot: string, args: string[]): Promise<number> {
  const { values } = parseArgs({ args, options: { data: { type: 'string' }, report: { type: 'string' } } });
  const { cfg, quads } = await loadData(repoRoot, values.data);
  const onto = await loadRepoTurtle(join(repoRoot, 'ontology/graphlist.ttl'), cfg, 'ontology/graphlist.ttl');
  if (!onto.ok) throw new Error('ontology/graphlist.ttl failed to load');
  const results = await runExamples(repoRoot, quads, onto.quads, `${new URL(cfg.ontologyIri).origin}/ontology`);
  const path = resolve(values.report ?? join(repoRoot, 'reports/examples.json'));
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(results, null, 2) + '\n');
  for (const r of results) console.log(`${r.error || r.rows === 0 ? 'ERROR  ' : 'ok     '} ${r.file}: ${r.error ?? `${r.rows} result(s)`}`);
  if (results.length < 4) console.log(`ERROR   at least 4 example queries are required, found ${results.length}`);
  return examplesPass(results) ? 0 : 1;
}

/** Combines whichever reports exist into one Markdown summary (PR comment / tracking issue). */
export async function summaryCommand(repoRoot: string, args: string[]): Promise<number> {
  const { values } = parseArgs({ args, options: { title: { type: 'string' }, dir: { type: 'string' }, out: { type: 'string' }, 'blocking-exit': { type: 'boolean' } } });
  const dir = resolve(values.dir ?? join(repoRoot, 'reports'));
  const read = <T>(name: string): T | undefined => (existsSync(join(dir, name)) ? JSON.parse(readFileSync(join(dir, name), 'utf8')) as T : undefined);
  const input: SummaryInput = {
    ...(read<SummaryInput['validation']>('validation-report.json') ? { validation: read<SummaryInput['validation']>('validation-report.json')! } : {}),
    ...(read<SummaryInput['link']>('link-report.json') ? { link: read<SummaryInput['link']>('link-report.json')! } : {}),
    ...(read<SummaryInput['staleness']>('staleness-report.json') ? { staleness: read<SummaryInput['staleness']>('staleness-report.json')! } : {}),
    ...(read<SummaryInput['examples']>('examples.json') ? { examples: read<SummaryInput['examples']>('examples.json')! } : {}),
    ...(existsSync(join(dir, 'ontology-diff.txt')) ? { ontologyDiff: readFileSync(join(dir, 'ontology-diff.txt'), 'utf8') } : {}),
    dataCommit: dataCommit(repoRoot),
  };
  const md = summarize(input, values.title ?? 'Graphlist data check');
  if (values.out) {
    await mkdir(dirname(resolve(values.out)), { recursive: true });
    await writeFile(resolve(values.out), md);
  } else {
    process.stdout.write(md);
  }
  return values['blocking-exit'] && hasBlockingProblems(input) ? 1 : 0;
}

/** Refreshes the Facts_Cache (facts/wikidata.json) from Wikidata (Req 7.13). */
export async function factsCommand(repoRoot: string, args: string[]): Promise<number> {
  const { values } = parseArgs({ args, options: { data: { type: 'string' }, out: { type: 'string' }, date: { type: 'string' } } });
  const { cfg, quads } = await loadData(repoRoot, values.data);
  const out = resolve(values.out ?? join(repoRoot, 'facts/wikidata.json'));
  const previous = existsSync(out) ? (JSON.parse(readFileSync(out, 'utf8')) as FactsCache) : undefined;
  const things = thingsWithWikidata(quads, new URL(cfg.ontologyIri).origin, Object.keys(cfg.entityTypes));
  const r = await fetchFacts(things, cfg.wikidataFacts, { date: values.date ?? today(), ...(previous ? { previous } : {}) });
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, serializeCache(r.cache));
  for (const m of r.missing) console.log(`warning [wikidata-missing] ${m.path}: Wikidata item ${m.wikidata} does not exist; no facts.`);
  for (const p of r.changed) console.log(`changed  ${p}`);
  console.log(`${Object.keys(r.cache.things).length} thing(s), ${r.changed.length} changed. Wrote ${out}`);
  return 0;
}

/** Number of findings that belong in the weekly tracking issue (link + staleness). */
export function weeklyFindingCount(dir: string): number {
  const read = (name: string) => (existsSync(join(dir, name)) ? (JSON.parse(readFileSync(join(dir, name), 'utf8')) as { summary?: { findings?: number } }).summary?.findings ?? 0 : 0);
  return read('link-report.json') + read('staleness-report.json');
}

/**
 * Daily check of every list (DAILY-CHECK-PLAN.md). Reads the previous run from --previous
 * (default checks/), writes daily.json and leads.json to --out (default checks/). With --fix,
 * applies the mechanical fixes to the data files (moved links, merged Wikidata items) for a
 * pull request. Problems never fail the run; only a tool error exits 1.
 */
export async function dailyCheckCommand(repoRoot: string, args: string[]): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      data: { type: 'string' }, previous: { type: 'string' }, out: { type: 'string' }, 'run-date': { type: 'string' },
      fix: { type: 'boolean' }, summary: { type: 'string' }, 'run-url': { type: 'string' },
    },
  });
  const { listsOf, dailyCheck, fetchLeads, wikipediaTitle, applyFixes, summaryMarkdown } = await import('./daily-check.ts');
  const runDate = values['run-date'] ?? today();
  const dataDir = values.data ? resolve(values.data) : join(repoRoot, 'data');
  const { cfg, quads } = await loadData(repoRoot, values.data);
  const base = new URL(cfg.ontologyIri).origin;
  const lists = listsOf(quads, cfg.vocabularyNamespace, base);
  const prevDir = resolve(values.previous ?? join(repoRoot, 'checks'));
  const outDir = resolve(values.out ?? join(repoRoot, 'checks'));
  const readJson = <T>(file: string): T | undefined => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as T : undefined);

  console.log(`Checking ${lists.length} lists…`);
  const linkFindings = await checkSources(quads, cfg.vocabularyNamespace);
  console.log(`Links: ${linkFindings.length} finding(s).`);
  const wikidataFindings = await checkWikidata(quads);
  const titles = [...new Set(lists.flatMap((l) => l.entries.flatMap((e) => e.sources.map(wikipediaTitle)).filter((t): t is string => !!t)))].sort();
  const leads = await fetchLeads(titles);
  console.log(`Wikipedia: ${titles.length} article(s) read.`);

  const { report, leads: leadsFile } = await dailyCheck({
    lists, linkFindings, wikidataFindings, leads,
    fullArticle: (t) => fetchLeads(t, { full: true }),
    previous: readJson(join(prevDir, 'daily.json')),
    baseline: readJson(join(prevDir, 'leads.json')),
    runDate, dataCommit: dataCommit(repoRoot),
  });
  await writeReport(repoRoot, 'daily-check', report, join(outDir, 'daily.json'));
  await writeFile(join(outDir, 'leads.json'), JSON.stringify(leadsFile, null, 1) + '\n');

  if (values.fix) {
    const fixable = report.lists.flatMap((l) => l.problems.filter((p) => p.fixable).map((p) => ({ l, p })));
    const files = new Map<string, typeof fixable>();
    for (const x of fixable) {
      const file = x.p.kind === 'wikidata-redirected' && x.p.entity
        ? join(dataDir, 'entities', ...new URL(x.p.entity).pathname.slice(1).split('/')) + '.ttl'
        : join(dataDir, 'categories', `${x.l.path}.ttl`);
      files.set(file, [...(files.get(file) ?? []), x]);
    }
    let changed = 0;
    for (const [file, xs] of files) {
      if (!existsSync(file)) { console.warn(`warning: no file for a fix: ${file}`); continue; }
      const before = readFileSync(file, 'utf8');
      const after = applyFixes(before, xs.map((x) => x.p), runDate);
      if (after !== before) { await writeFile(file, after); changed++; }
    }
    console.log(`Fixes: ${changed} file(s) changed.`);
  }
  if (values.summary) {
    await mkdir(dirname(resolve(values.summary)), { recursive: true });
    await writeFile(resolve(values.summary), summaryMarkdown(report, values['run-url']));
  }
  console.log(`${report.summary.passed} of ${report.summary.lists} lists passed; ${report.summary.problems} problem(s). Report: ${join(outDir, 'daily.json')}`);
  return 0;
}
