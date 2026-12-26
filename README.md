# graphlist-data

Data_Repository for the Graphlist (Graphlist). The data is the source of truth for the website at graphlist.net (placeholder domain).

| Folder | Contents |
|---|---|
| `data/topics/` | One file per Topic: `companies.ttl` → `/companies` |
| `data/sectors/` | One file per Sector within a topic: `companies/technology.ttl` → `/companies/technology` |
| `data/categories/` | One file per list, with its Selection, entries and citations: `companies/ai.ttl` → `/companies/ai`; a country version is `companies/ai/de.ttl` → `/companies/ai/de` |
| `data/entities/` | One file per thing, in a folder per type: `company/anthropic.ttl` → `/company/anthropic` |
| `data/curators/` | One file per Curator |
| `ontology/` | The Graphlist vocabulary (not part of the dataset) |
| `shapes/` | SHACL quality rules (not part of the dataset) |
| `config/` | `graphlist.config.json`, the single place for namespaces and settings |
| `facts/` | `wikidata.json`, the facts fetched from Wikidata (CC0) by `npm run graphlist -- facts`. Generated: never edit by hand. Refreshed weekly through a pull request |
| `schemas/` | JSON Schemas for the validation reports |
| `vendor/` | Pinned Schema.org class hierarchy, used only for validation |
| `examples/sparql/` | Example queries shown on the SPARQL form |
| `tools/` | Loader, validator and maintenance commands (`@graphlist/tools`) |

## Setup

Requires Node 24 (see `.nvmrc`).

```sh
cd tools
npm ci
npm test
npm run graphlist -- help
```

Data files don't declare prefixes. The loader adds them from `config/graphlist.config.json`.

Topics (plural) and thing types (singular) are listed in `config/graphlist.config.json`. A file under an unknown topic or type is rejected, and a list slug must not equal a sector slug in the same topic.

## License

See `LICENSE`. Data and vocabulary are CC BY 4.0.

## Changing the data

Every change goes through a pull request into `main`:

1. Create a branch, edit the files under `data/`, and run `npm run graphlist -- validate` in `tools/`.
2. Open a pull request. The **Data checks** workflow validates the data, compares the vocabulary with `main`, runs the example queries, checks the links and posts a summary.
3. Merge when the checks pass. The merge rebuilds https://graphlist.net through the Vercel deploy hook.
