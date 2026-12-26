/**
 * Regenerates vendor/schemaorg-subclasses.json from an official Schema.org
 * release. Used only for validating graphlist:memberType (Req 6.7); never published.
 *
 * Usage: npx tsx scripts/update-schemaorg.ts <version>
 *   e.g. npx tsx scripts/update-schemaorg.ts 30.1
 */
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

type Node = { '@id': string; '@type'?: string | string[]; 'rdfs:subClassOf'?: { '@id': string } | { '@id': string }[] };

const version = process.argv[2];
if (!version || !/^\d+\.\d+$/.test(version)) {
  console.error('Usage: npx tsx scripts/update-schemaorg.ts <version>, e.g. 30.1');
  process.exit(2);
}

const url = `https://raw.githubusercontent.com/schemaorg/schemaorg/main/data/releases/${version}/schemaorg-current-https.jsonld`;
const res = await fetch(url);
if (!res.ok) {
  console.error(`Could not download ${url}: HTTP ${res.status}`);
  process.exit(1);
}
const graph = ((await res.json()) as { '@graph': Node[] })['@graph'];

const toIri = (id: string) => id.replace(/^schema:/, 'https://schema.org/');
const parents: Record<string, string[]> = {};
for (const node of graph) {
  const types = ([] as string[]).concat(node['@type'] ?? []);
  if (!types.includes('rdfs:Class')) continue;
  // Data types (Text, Number, …) are also rdfs:Class; they are harmless here.
  const supers = ([] as { '@id': string }[]).concat(node['rdfs:subClassOf'] ?? [])
    .map((s) => s['@id'])
    .filter((id) => id.startsWith('schema:'))
    .map(toIri)
    .sort();
  parents[toIri(node['@id'])] = supers;
}

const sorted = Object.fromEntries(Object.entries(parents).sort(([a], [b]) => (a < b ? -1 : 1)));
const out = {
  $comment: 'Direct rdfs:subClassOf parents of every Schema.org class. Validation only; never published.',
  schemaOrgVersion: version,
  source: url,
  classes: sorted,
};

const target = fileURLToPath(new URL('../../vendor/schemaorg-subclasses.json', import.meta.url));
await writeFile(target, JSON.stringify(out, null, 2) + '\n');
console.log(`Wrote ${Object.keys(sorted).length} classes from Schema.org ${version} to ${target}`);
