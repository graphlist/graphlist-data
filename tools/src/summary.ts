/**
 * Markdown summary of a Validation_Run, for the pull-request comment and the
 * weekly tracking issue (Req 11.22, 17.5). Reads the JSON reports; any of them
 * may be missing (e.g. when loading failed before validation could run).
 */
export type SummaryInput = {
  validation?: { stage: 'load' | 'validate'; summary?: { violations: number; warnings: number }; errors?: { file: string; line?: number; message: string }[]; findings?: { severity: string; check: string; focusNode?: string; file?: string; message: string }[] };
  link?: { summary: { sourcesChecked: number; wikidataItemsChecked: number; findings: number; byKind: Record<string, number> }; findings: { kind: string; source?: string; entity?: string; message: string }[] };
  staleness?: { thresholdDays: number; summary: { findings: number }; findings: { kind: string; focusNode: string; message: string }[] };
  ontologyDiff?: string;
  examples?: { file: string; title: string; rows: number; error?: string }[];
  dataCommit?: string;
};

const MAX_ROWS = 50;
const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');
const short = (iri?: string) => (iri ? iri.replace(/^https?:\/\/[^/]+/, '') : '');

function table(header: string[], rows: string[][]): string {
  const shown = rows.slice(0, MAX_ROWS);
  const more = rows.length > MAX_ROWS ? `\n\n…and ${rows.length - MAX_ROWS} more (see the JSON report).` : '';
  return [`| ${header.join(' | ')} |`, `| ${header.map(() => '---').join(' | ')} |`, ...shown.map((r) => `| ${r.map(esc).join(' | ')} |`)].join('\n') + more;
}

/** True when the run has something that blocks merging (load error, violation, removed term, failing example). */
export function hasBlockingProblems(i: SummaryInput): boolean {
  if (i.validation?.stage === 'load') return true;
  if ((i.validation?.summary?.violations ?? 0) > 0) return true;
  if (i.ontologyDiff && /^ERROR/m.test(i.ontologyDiff)) return true;
  if (i.examples && (i.examples.length < 4 || i.examples.some((e) => e.error || e.rows === 0))) return true;
  return false;
}

export function summarize(i: SummaryInput, title: string): string {
  const parts: string[] = [`## ${title}`];
  const blocking = hasBlockingProblems(i);
  parts.push(blocking ? '❌ **Blocking problems found.** Fix the errors below before merging.' : '✅ **No blocking problems.** Warnings below are for follow-up and never block publishing.');
  if (i.dataCommit) parts.push(`Data commit: \`${i.dataCommit.slice(0, 12)}\``);

  if (i.validation) {
    if (i.validation.stage === 'load') {
      parts.push('### File errors', table(['File', 'Line', 'Problem'], (i.validation.errors ?? []).map((e) => [e.file, e.line ? String(e.line) : '', e.message])));
    } else {
      const f = i.validation.findings ?? [];
      const errors = f.filter((x) => x.severity === 'violation');
      const warnings = f.filter((x) => x.severity === 'warning');
      parts.push(`### Validation: ${errors.length} error(s), ${warnings.length} warning(s)`);
      if (errors.length) parts.push(table(['Check', 'File', 'Node', 'Problem'], errors.map((x) => [x.check, x.file ?? '', short(x.focusNode), x.message])));
      if (warnings.length) parts.push('<details><summary>Warnings</summary>\n\n' + table(['Check', 'File', 'Node', 'Note'], warnings.map((x) => [x.check, x.file ?? '', short(x.focusNode), x.message])) + '\n\n</details>');
    }
  }

  if (i.ontologyDiff !== undefined) {
    parts.push('### Vocabulary', i.ontologyDiff.trim() ? '```\n' + i.ontologyDiff.trim() + '\n```' : 'No changes to published terms.');
  }

  if (i.examples) {
    const bad = i.examples.filter((e) => e.error || e.rows === 0);
    parts.push(`### Example queries: ${i.examples.length - bad.length} of ${i.examples.length} return results`);
    if (bad.length) parts.push(table(['Query', 'Problem'], bad.map((e) => [e.file, e.error ?? 'returns no results'])));
    if (i.examples.length < 4) parts.push(`At least 4 example queries are required; found ${i.examples.length}.`);
  }

  if (i.link) {
    const s = i.link.summary;
    parts.push(`### Links: ${s.findings} finding(s) from ${s.sourcesChecked} sources and ${s.wikidataItemsChecked} Wikidata items`);
    if (i.link.findings.length) parts.push(table(['Kind', 'Address', 'Note'], i.link.findings.map((x) => [x.kind, x.source ?? short(x.entity), x.message])));
  }

  if (i.staleness) {
    parts.push(`### Staleness: ${i.staleness.summary.findings} item(s) older than ${i.staleness.thresholdDays} days`);
    if (i.staleness.findings.length) parts.push(table(['Kind', 'Node', 'Note'], i.staleness.findings.map((x) => [x.kind, short(x.focusNode), x.message])));
  }
  return parts.join('\n\n') + '\n';
}
