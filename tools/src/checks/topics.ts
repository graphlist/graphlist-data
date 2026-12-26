/** Topic-machinery rules (task 24.3): classification links, apps, price model. */
import { type Check, type Finding, NS, iriParts, v, w } from './graph.ts';

/** skos:closeMatch / skos:exactMatch on lists, sectors and topics point only into an allowed scheme (Req 18.16). */
export const classificationScheme: Check = (g, ctx) => {
  const out: Finding[] = [];
  const subjects = ['Category', 'Sector', 'Topic'].flatMap((c) => g.instances(ctx.vocabularyNamespace + c));
  for (const s of [...new Set(subjects)].sort()) {
    for (const p of ['closeMatch', 'exactMatch']) {
      for (const target of g.iris(s, NS.skos + p)) {
        if (!ctx.classificationSchemes.some((prefix) => target.startsWith(prefix))) {
          out.push(v('classification-scheme', `skos:${p} <${target}> is not in an allowed classification (NACE, CPV, ESCO ISCED-F, Library of Congress genre terms, Wikidata). Allowed prefixes are in config classificationSchemes.`, s));
        }
      }
    }
  }
  return out;
};

/** An app should say which company provides it (Req 18.13, warning). */
export const appProvider: Check = (g, ctx) => {
  const { entityType } = iriParts(ctx);
  return g.namedSubjects()
    .filter((s) => entityType(s) === 'app' && g.iris(s, NS.schema + 'provider').length === 0)
    .map((s) => w('app-provider', 'This app has no "Provided by" company (schema:provider). Add the company that makes it, with its own /company page.', s));
};

/** Price model only on apps, always with a checked date that is not in the future (Req 18.10, 18.11). */
export const priceModel: Check = (g, ctx) => {
  const { entityType } = iriParts(ctx);
  const model = ctx.vocabularyNamespace + 'priceModel';
  const checked = ctx.vocabularyNamespace + 'priceModelChecked';
  const out: Finding[] = [];
  const subjects = new Set([...g.quads].filter((q) => q.predicate.value === model || q.predicate.value === checked).map((q) => q.subject.value));
  for (const s of [...subjects].sort()) {
    const hasModel = g.objects(s, model).length > 0;
    const dates = g.objects(s, checked).map((t) => t.value);
    if (entityType(s) !== 'app') out.push(v('price-model', 'A price model may only be stated on an app (/app/{slug}).', s));
    if (hasModel && dates.length === 0) out.push(v('price-model', 'A price model needs the date it was checked on the official website (graphlist:priceModelChecked).', s));
    if (!hasModel && dates.length > 0) out.push(v('price-model', 'graphlist:priceModelChecked is stated without a graphlist:priceModel.', s));
    for (const d of dates) {
      if (d > ctx.buildDate) out.push(v('price-model', `Price model checked date ${d} is later than the build date ${ctx.buildDate}.`, s));
    }
  }
  return out;
};
