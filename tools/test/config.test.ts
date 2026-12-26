import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { loadConfig, prefixBlock } from '../src/config.ts';

const configPath = fileURLToPath(new URL('../../config/graphlist.config.json', import.meta.url));

describe('config', () => {
  it('loads the repository config', async () => {
    const cfg = await loadConfig(configPath);
    expect(cfg.vocabularyNamespace).toBe('https://graphlist.net/ontology#');
    expect(cfg.stalenessThresholdDays).toBe(180);
    // Public since December 26, 2026: corrections open a pre-filled issue in this repository.
    expect(cfg.dataRepositoryVisibility).toBe('public');
    expect(cfg.dataRepositoryUrl).toBe('https://github.com/graphlist/graphlist-data');
  });

  it('builds a prefix block that declares graphlist: from the single namespace', async () => {
    const cfg = await loadConfig(configPath);
    expect(prefixBlock(cfg)).toContain('@prefix graphlist: <https://graphlist.net/ontology#> .');
  });
});
