/**
 * `graphlist cite` (Req 8.13): fetch a source's title and append a ready-to-review
 * Citation block, with the next free IRI and today's date, to a category file.
 * If the title can't be fetched, the block gets the "TODO" placeholder, which
 * the validator refuses to publish.
 */
import { appendFile, readFile } from 'node:fs/promises';
import { USER_AGENT, type Fetch } from './http.ts';

export const TODO_TITLE = 'TODO';

/** Decodes the few HTML entities that commonly appear in titles. */
function decodeEntities(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
}

/** og:title, else <title>, from an HTML document. */
export function extractTitle(html: string): string | undefined {
  const og = /<meta[^>]+property=["']og:title["'][^>]*content=["']([^"']+)["']/i.exec(html)
    ?? /<meta[^>]+content=["']([^"']+)["'][^>]*property=["']og:title["']/i.exec(html);
  const title = og?.[1] ?? /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1];
  const clean = title ? decodeEntities(title).replace(/\s+/g, ' ').trim() : '';
  return clean || undefined;
}

export async function fetchTitle(url: string, opts: { fetch?: Fetch; timeoutMs?: number } = {}): Promise<string | undefined> {
  try {
    const res = await (opts.fetch ?? fetch)(url, {
      headers: { 'user-agent': USER_AGENT, accept: 'text/html,application/xhtml+xml' },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
    });
    if (!res.ok) return undefined;
    return extractTitle((await res.text()).slice(0, 512 * 1024));
  } catch {
    return undefined;
  }
}

/** Next free citation IRI fragment in a category file: citation-{entry}-{n} or source-{n}. */
export function nextFragment(fileText: string, entrySlug?: string): string {
  const prefix = entrySlug ? `citation-${entrySlug}-` : 'source-';
  const re = new RegExp(`#${prefix.replace(/-/g, '\\-')}(\\d+)>`, 'g');
  let max = 0;
  for (const m of fileText.matchAll(re)) max = Math.max(max, Number(m[1]));
  return `${prefix}${max + 1}`;
}

/** Escapes a value for a Turtle "…" string literal. */
function turtleString(s: string): string {
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r')}"`;
}

/** `categoryPath` is the list's address path, e.g. "companies/ai" or "companies/ai/de". */
export function citationBlock(opts: { categoryPath: string; fragment: string; url: string; title: string; date: string }): string {
  return `
</${opts.categoryPath}#${opts.fragment}> a graphlist:Citation ;
    graphlist:source <${opts.url}> ;
    dcterms:title ${turtleString(opts.title)} ;
    graphlist:accessed "${opts.date}"^^xsd:date .
`;
}

export type CiteResult = { fragment: string; title: string; usedPlaceholder: boolean; block: string };

export async function cite(opts: { file: string; categoryPath: string; entrySlug?: string; url: string; date: string; fetch?: Fetch }): Promise<CiteResult> {
  const u = new URL(opts.url);
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error(`Only http(s) sources can be cited, got ${opts.url}`);
  if (/[<>"{}|\\^`\s]/.test(opts.url)) throw new Error(`The URL contains characters that are not allowed in an IRI: ${opts.url}`);
  const text = await readFile(opts.file, 'utf8');
  const fragment = nextFragment(text, opts.entrySlug);
  const fetched = await fetchTitle(opts.url, opts.fetch ? { fetch: opts.fetch } : {});
  const title = fetched ?? TODO_TITLE;
  const block = citationBlock({ categoryPath: opts.categoryPath, fragment, url: opts.url, title, date: opts.date });
  await appendFile(opts.file, block);
  return { fragment, title, usedPlaceholder: fetched === undefined, block };
}
