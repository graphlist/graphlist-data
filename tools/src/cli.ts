#!/usr/bin/env -S npx tsx
/**
 * `graphlist` command-line entry point. More subcommands are added by later tasks:
 * cite (18.5), cat (18.6), link-check (18.1), staleness (18.3).
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { formatLoadErrors } from './loader.ts';
import { formatFindings, validateRepository } from './validate.ts';
import { currentTerms, diffFails, diffTerms, formatDiff, termsAtGitRef, termsAtUrl } from './ontology-diff.ts';
import { catCommand, citeCommand, dailyCheckCommand, examplesCommand, factsCommand, linkCheckCommand, stalenessCommand, summaryCommand } from './commands.ts';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));

const usage = `Usage: graphlist <command> [options]

Commands:
  validate   Load data/ and check it against the shapes and custom rules.
             Exits 1 on any error; warnings do not fail.
               --data <dir>          data directory (default: <repo>/data)
               --base <iri>          Base_IRI (default: origin of the ontology IRI)
               --build-date <date>   YYYY-MM-DD (default: today, UTC)
               --report <file>       JSON report (default: <repo>/reports/validation-report.json)
  ontology-diff
             Fail if a vocabulary term defined in a base version is missing now.
               --base <git-ref>          compare with a Git ref, e.g. origin/main
               --base-url <url>          compare with a deployed /ontology.ttl
               --allow-namespace-change  match terms by local name (only for the
                                         pre-launch domain switch)
  link-check Check every source link and Wikidata item; writes reports/link-report.json.
             Findings are warnings only (exit 0).
               --data <dir>  --report <file>  --no-wikidata
  staleness  List lists and sources older than the staleness threshold;
             writes reports/staleness-report.json (exit 0).
               --data <dir>  --report <file>  --run-date <YYYY-MM-DD>
  cite <url> --category <topic>/<slug>[/<country>] [--entry <slug>]
             Fetch the page title and append a Citation block to
             data/categories/<topic>/<slug>.ttl, e.g. --category companies/ai.
             Then link it from the entry and commit.
  cat <file> [--base <iri>]
             Print a Turtle file with absolute IRIs, e.g. to open it in Protégé.
  examples   Run examples/sparql/*.rq against the data; exit 1 if fewer than 4,
             or any fails or returns nothing.   --data <dir>  --report <file>
  facts      Fetch the Wikidata facts listed in config wikidataFacts for every
             thing into facts/wikidata.json (the Facts_Cache). Commit the file
             through a pull request; builds read it and never call Wikidata.
               --data <dir>  --out <file>  --date <YYYY-MM-DD>
  daily-check
             Check every list: source links, Wikidata items, and each reason's facts
             against its Wikipedia lead (compared with the last run). Writes
             checks/daily.json and checks/leads.json (exit 0; problems never fail).
               --previous <dir>  --out <dir>  --run-date <YYYY-MM-DD>
               --fix             apply moved links and merged Wikidata items to data/
               --summary <file>  Markdown summary for the tracking issue  --run-url <url>
  summary    Combine the reports in reports/ into one Markdown summary.
               --title <text>  --dir <dir>  --out <file>  --blocking-exit
  help       Show this message`;

const [command, ...rest] = process.argv.slice(2);

async function validateCommand(args: string[]): Promise<number> {
  const { values } = parseArgs({
    args,
    options: { data: { type: 'string' }, base: { type: 'string' }, 'build-date': { type: 'string' }, report: { type: 'string' } },
  });
  const buildDate = values['build-date'] ?? new Date().toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(buildDate)) {
    console.error(`--build-date must be YYYY-MM-DD, got "${buildDate}"`);
    return 2;
  }
  const result = await validateRepository({
    repoRoot: REPO_ROOT,
    ...(values.data ? { dataDir: resolve(values.data) } : {}),
    ...(values.base ? { baseIri: values.base } : {}),
    buildDate,
  });
  const reportPath = resolve(values.report ?? `${REPO_ROOT}reports/validation-report.json`);
  await mkdir(dirname(reportPath), { recursive: true });

  if (result.stage === 'load') {
    console.error(formatLoadErrors(result.errors));
    console.error(`\n${result.errors.length} file error(s); validation did not run.`);
    await writeFile(reportPath, JSON.stringify({ schemaVersion: 1, buildDate, stage: 'load', errors: result.errors }, null, 2) + '\n');
    return 1;
  }
  const violations = result.findings.filter((f) => f.severity === 'violation').length;
  const warnings = result.findings.length - violations;
  if (result.findings.length > 0) console.log(formatFindings(result.findings) + '\n');
  console.log(`${violations} error(s), ${warnings} warning(s). Report: ${reportPath}`);
  await writeFile(reportPath, JSON.stringify({ schemaVersion: 1, buildDate, stage: 'validate', summary: { violations, warnings }, findings: result.findings }, null, 2) + '\n');
  return result.ok ? 0 : 1;
}

async function ontologyDiffCommand(args: string[]): Promise<number> {
  const { values } = parseArgs({
    args,
    options: { base: { type: 'string' }, 'base-url': { type: 'string' }, 'allow-namespace-change': { type: 'boolean' } },
  });
  if (!values.base === !values['base-url']) {
    console.error('Give exactly one of --base <git-ref> or --base-url <url>.');
    return 2;
  }
  const current = await currentTerms(REPO_ROOT);
  const base = values.base
    ? await termsAtGitRef(REPO_ROOT, values.base)
    : await termsAtUrl(values['base-url']!, current.namespace);
  if (base === null) {
    if (values['base-url']) {
      console.warn(`warning: could not fetch ${values['base-url']}; skipping the comparison (the pull-request check still applies).`);
    } else {
      console.log(`No ontology at ${values.base}; nothing to compare.`);
    }
    return 0;
  }
  const opts = { allowNamespaceChange: values['allow-namespace-change'] ?? false };
  const diff = diffTerms(base, current, opts);
  const text = formatDiff(diff);
  if (text) console.log(text + '\n');
  const failed = diffFails(diff, opts);
  console.log(`${diff.removed.length} removed, ${diff.added.length} added, ${current.terms.size} terms now.${failed ? ' FAILED.' : ''}`);
  if (diff.namespaceChange && !opts.allowNamespaceChange) {
    console.log('The namespace may change only before the first public deployment; rerun with --allow-namespace-change if that is the case.');
  }
  return failed ? 1 : 0;
}

async function main(): Promise<number> {
  switch (command) {
    case 'validate':
      return validateCommand(rest);
    case 'ontology-diff':
      return ontologyDiffCommand(rest);
    case 'link-check':
      return linkCheckCommand(REPO_ROOT, rest);
    case 'staleness':
      return stalenessCommand(REPO_ROOT, rest);
    case 'cite':
      return citeCommand(REPO_ROOT, rest);
    case 'cat':
      return catCommand(REPO_ROOT, rest);
    case 'examples':
      return examplesCommand(REPO_ROOT, rest);
    case 'summary':
      return summaryCommand(REPO_ROOT, rest);
    case 'facts':
      return factsCommand(REPO_ROOT, rest);
    case 'daily-check':
      return dailyCheckCommand(REPO_ROOT, rest);
    case undefined:
    case 'help':
    case '--help':
      console.log(usage);
      return 0;
    default:
      console.error(`Unknown command: ${command}\n\n${usage}`);
      return 2;
  }
}

process.exitCode = await main();
