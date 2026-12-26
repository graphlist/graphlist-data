/**
 * Staleness_Reporter (Req 11.17–11.19): Selections not reviewed, and Citations
 * not accessed, within Staleness_Threshold days of the run date.
 */
import type { Quad } from 'n3';

const LAST_REVIEWED = 'https://schema.org/lastReviewed';

export type StalenessFinding = {
  kind: 'selection-stale' | 'citation-stale' | 'price-model-stale';
  severity: 'warning';
  focusNode: string;
  date: string;
  ageDays: number;
  message: string;
};

const DAY = 86_400_000;
const days = (from: string, to: string) => Math.floor((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);

export function staleness(quads: Quad[], vocabularyNamespace: string, runDate: string, thresholdDays: number): StalenessFinding[] {
  const out: StalenessFinding[] = [];
  for (const q of quads) {
    const kind = q.predicate.value === LAST_REVIEWED ? 'selection-stale'
      : q.predicate.value === vocabularyNamespace + 'accessed' ? 'citation-stale'
      : q.predicate.value === vocabularyNamespace + 'priceModelChecked' ? 'price-model-stale'
      : undefined;
    if (!kind) continue;
    const age = days(q.object.value, runDate);
    if (!(age > thresholdDays)) continue;
    const what = { 'selection-stale': 'List last reviewed', 'citation-stale': 'Source last checked', 'price-model-stale': 'Price model last checked' }[kind];
    out.push({
      kind,
      severity: 'warning',
      focusNode: q.subject.value,
      date: q.object.value,
      ageDays: age,
      message: `${what} ${q.object.value}, ${age} days ago (threshold ${thresholdDays}).`,
    });
  }
  return out.sort((a, b) => b.ageDays - a.ageDays || (a.focusNode < b.focusNode ? -1 : 1));
}
