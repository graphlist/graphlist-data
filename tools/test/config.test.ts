import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { factsErrors, loadConfig, prefixBlock } from '../src/config.ts';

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

  it('has a config-driven facts box for album, board-game, event, play, place, podcast and university, each fetching what it shows', async () => {
    const cfg = await loadConfig(configPath);
    expect(Object.keys(cfg.facts ?? {}).sort()).toEqual(['album', 'board-game', 'event', 'place', 'play', 'podcast', 'university']);
    expect(cfg.topics).toContain('theater');
    expect(cfg.facts!.place!.geo).toBe('P625');
  });

  it('reports facts rows and links that do not fit', () => {
    const fetched = { album: ['P175', 'P436'], place: ['P625'] };
    const ok = { album: { rows: [{ label: 'Artist', property: 'P175', kind: 'linked', schema: 'byArtist' }], linksHeading: 'Find this album', links: [{ label: 'MusicBrainz', property: 'P436', url: 'https://musicbrainz.org/release-group/$1' }] } };
    expect(factsErrors(ok, ['album', 'place'], fetched)).toEqual([]);
    expect(factsErrors(undefined, ['album'], fetched)).toEqual([]);
    const bad = {
      song: { rows: [{ label: 'X', property: 'P1', kind: 'text' }] },
      album: {
        rows: [
          { label: '', property: 'P999', kind: 'colour', schema: 'By Artist' },
          { label: 'Genre', property: 'P175', kind: 'text', schemaClass: 'Thing', to: 'P436' },
        ],
        links: [{ label: 'MB', property: 'P436', url: 'http://musicbrainz.org/' }],
      },
      place: { rows: [{ label: 'Where', property: 'P625', kind: 'text' }], geo: 'P625', linksHeading: 'Map', links: [{ label: 'OSM', property: 'P625', url: 'https://www.openstreetmap.org/$1' }] },
    };
    expect(factsErrors({ album: { rows: [{ label: 'Awards', property: 'P175', kind: 'text', exclude: '(gold' }] } }, ['album'], fetched))
      .toEqual(['facts.album.rows[0]: exclude must be a valid regular expression']);
    const errors = factsErrors(bad, ['album', 'place'], fetched);
    expect(errors).toEqual([
      'facts.song: not a thing type in entityTypes',
      'facts.album.rows[0]: label is required',
      'facts.album.rows[0]: P999 is not in wikidataFacts.properties.album',
      'facts.album.rows[0]: kind must be one of linked, text, date, year, count, duration, area, range, url',
      'facts.album.rows[0]: schema must be a Schema.org property name like "datePublished"',
      'facts.album.rows[1]: "to" is only for kind range',
      'facts.album.rows[1]: schemaClass must be a Schema.org class name, on linked rows only',
      'facts.album.linksHeading is required with links',
      'facts.album.links[0]: url must be an https address with $1',
      'facts.place.links[0]: url must be an https address with $lat and $lon',
    ]);
  });
});
