# Validation fixtures

**Fictional test data.** Names, sources (`example.org`) and Wikidata IDs (`Q99…`) are made up and must never be published.

- `valid/` is a complete dataset that passes every rule with no warnings:
  - 2 topics (`companies`, `books`) and 1 sector (`companies/technology`)
  - 3 categories: AI Companies (`companies/ai`: 6 entries, 2 "Based on" sources, in the technology sector), European Tech Companies (`companies/european-tech`: 5), Programming Books (`books/programming`: 5)
  - 14 entities (9 under `entities/company/`, 5 under `entities/book/`) and 2 curators (one person, one software agent)
  - **Edge cases:** an entity in two categories (`angstrom-labs`), a subclass member type (`cobalt-cloud` is a `schema:Corporation`), a previous slug (`zeta-systems`), and names with diacritics and lowercase starts for collation tests
- `invalid.ts` lists one broken variant per validation rule. Each variant is a minimal change to `valid/`: text edits, added files or deleted files. It records the requirement it breaks and the findings the validator must report.
- `materialize.ts` builds a variant in a temporary folder.

**Adding a rule:** add a fixture to `invalid.ts`, using a check id from `CHECK_IDS`. Each edit's `find` text must occur exactly once in its file, or the fixture fails to build.
