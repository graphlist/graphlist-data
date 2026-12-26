/**
 * Builds a fixture data/ directory in a temp folder: the valid set, plus the
 * minimal changes of one invalid fixture (text edits, added files, deleted files).
 */
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const VALID_DIR = fileURLToPath(new URL('./valid', import.meta.url));

/** Fixed build date for deterministic date checks. */
export const FIXTURE_BUILD_DATE = '2026-10-22';
export const FIXTURE_BASE = 'https://graphlist.net';

export type Edit = { file: string; find: string; replace: string };

export type ExpectedFinding = {
  severity: 'violation' | 'warning';
  /** "shacl" or the id of a custom check in tools/src/checks/. */
  check: string;
  /** Relative IRI of the focus node, resolved against FIXTURE_BASE; omitted for dataset-level findings. */
  focus?: string;
};

export type InvalidFixture = {
  name: string;
  /** The requirement(s) the fixture breaks. */
  breaks: string;
  edits?: Edit[];
  files?: Record<string, string>;
  delete?: string[];
  expect: ExpectedFinding[];
};

export async function materialize(fixture?: InvalidFixture): Promise<{ dir: string; cleanup: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), `graphlist-fixture-${fixture?.name ?? 'valid'}-`));
  await cp(VALID_DIR, dir, { recursive: true });

  for (const rel of fixture?.delete ?? []) {
    await rm(join(dir, rel));
  }
  for (const edit of fixture?.edits ?? []) {
    const path = join(dir, edit.file);
    const text = await readFile(path, 'utf8');
    const count = text.split(edit.find).length - 1;
    if (count !== 1) {
      throw new Error(`Fixture "${fixture?.name}": edit target occurs ${count} times in ${edit.file} (must be exactly 1): ${JSON.stringify(edit.find)}`);
    }
    await writeFile(path, text.replace(edit.find, edit.replace));
  }
  for (const [rel, content] of Object.entries(fixture?.files ?? {})) {
    await mkdir(dirname(join(dir, rel)), { recursive: true });
    await writeFile(join(dir, rel), content);
  }
  return { dir, cleanup: () => rm(dir, { recursive: true, force: true }) };
}
