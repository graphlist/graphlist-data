/**
 * Report writing (Req 11.20): every report is checked against its versioned
 * JSON Schema in schemas/ before it is saved, so consumers (including future
 * fact-checking agents) can rely on the format.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Ajv } from 'ajv';
import addFormatsModule from 'ajv-formats';
import type { LinkFinding } from './link-check.ts';
import type { StalenessFinding } from './staleness.ts';
import type { WikidataFinding } from './wikidata.ts';
import type { DailyReport } from './daily-check.ts';

const addFormats = addFormatsModule as unknown as (ajv: Ajv) => Ajv;

export type LinkReport = {
  schemaVersion: 1;
  report: 'link';
  dataCommit: string;
  runDate: string;
  summary: { sourcesChecked: number; wikidataItemsChecked: number; findings: number; byKind: Record<string, number> };
  findings: (LinkFinding | WikidataFinding)[];
};

export type StalenessReport = {
  schemaVersion: 1;
  report: 'staleness';
  dataCommit: string;
  runDate: string;
  thresholdDays: number;
  summary: { findings: number; byKind: Record<string, number> };
  findings: StalenessFinding[];
};

export function countByKind(findings: { kind: string }[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const f of findings) out[f.kind] = (out[f.kind] ?? 0) + 1;
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** Validates `report` against schemas/{name}.v1.schema.json and writes it. Throws on mismatch. */
export async function writeReport(repoRoot: string, name: 'link-report' | 'staleness-report' | 'daily-check', report: LinkReport | StalenessReport | DailyReport, path: string): Promise<void> {
  const schema = JSON.parse(await readFile(join(repoRoot, `schemas/${name}.v${report.schemaVersion}.schema.json`), 'utf8'));
  const ajv = addFormats(new Ajv({ allErrors: true, strict: true }));
  const valid = ajv.validate(schema, report);
  if (!valid) throw new Error(`${name} does not match its schema: ${ajv.errorsText(ajv.errors)}`);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(report, null, 2) + '\n');
}
