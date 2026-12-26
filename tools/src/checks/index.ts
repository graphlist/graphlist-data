/** All custom checks, run after SHACL. Ids match test/fixtures/invalid.ts CHECK_IDS. */
import type { Check } from './graph.ts';
import { categoryCount, citationIri, entityExists, entityOncePerSelection, entryInSelection, entryIri, selectionPerCategory } from './structure.ts';
import { noBlankNodes, noRank, todoTitle, undefinedTerm } from './terms.ts';
import { memberType, orphanEntity, sameAsUnique, slugCollision } from './identity.ts';
import { broaderCycle, dateRules } from './dates-hierarchy.ts';
import { britishSpelling, countryLevel, entityType, legalForm, listSlugWords, reservedSlug } from './addresses.ts';
import { appProvider, classificationScheme, priceModel } from './topics.ts';

export const CHECKS: Record<string, Check> = {
  'category-count': categoryCount,
  'selection-per-category': selectionPerCategory,
  'entry-in-selection': entryInSelection,
  'entry-iri': entryIri,
  'citation-iri': citationIri,
  'entity-exists': entityExists,
  'entity-once-per-selection': entityOncePerSelection,
  'undefined-term': undefinedTerm,
  'no-rank': noRank,
  'no-blank-nodes': noBlankNodes,
  'todo-title': todoTitle,
  'slug-collision': slugCollision,
  'sameas-unique': sameAsUnique,
  'member-type': memberType,
  'orphan-entity': orphanEntity,
  'date-rules': dateRules,
  'broader-cycle': broaderCycle,
  'list-slug-words': listSlugWords,
  'reserved-slug': reservedSlug,
  'country-level': countryLevel,
  'entity-type': entityType,
  'legal-form': legalForm,
  'british-spelling': britishSpelling,
  'classification-scheme': classificationScheme,
  'app-provider': appProvider,
  'price-model': priceModel,
};

export * from './graph.ts';
