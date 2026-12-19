import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  albumDedupeKey,
  albumTitlesMatch,
  albumYearsCompatible,
  artistNamesMatch,
  dedupeAlbumsByNameYear,
  dedupeTracksByIndexName,
  normalizeMusicPersonName,
  sortTracks,
} from './musicArtistMatch.js';

describe('normalizeMusicPersonName', () => {
  it('strips the / punctuation / case', () => {
    assert.equal(normalizeMusicPersonName('The Aphex Twin'), 'aphex twin');
    assert.equal(normalizeMusicPersonName('  Aphex-Twin '), 'aphex twin');
  });
});

describe('artistNamesMatch', () => {
  it('matches exact and compact forms', () => {
    assert.equal(artistNamesMatch('Aphex Twin', 'Aphex Twin'), true);
    assert.equal(artistNamesMatch('Aphex Twin', 'AphexTwin'), true);
    assert.equal(artistNamesMatch('The Aphex Twin', 'Aphex Twin'), true);
  });

  it('allows slight typos on longer names', () => {
    assert.equal(artistNamesMatch('Aphex Twin', 'Aphex Twim'), true);
  });

  it('does not over-match short or unrelated names', () => {
    assert.equal(artistNamesMatch('AC/DC', 'AC'), false);
    assert.equal(artistNamesMatch('Aphex Twin', 'Twin'), false);
    assert.equal(artistNamesMatch('Aphex Twin', 'Squarepusher'), false);
  });
});

describe('albumTitlesMatch / years', () => {
  it('matches album titles fuzzily', () => {
    assert.equal(albumTitlesMatch('Drukqs', 'Drukqs'), true);
    assert.equal(albumTitlesMatch('Drukqs', 'Syro'), false);
  });

  it('treats missing year as compatible', () => {
    assert.equal(albumYearsCompatible(2018, undefined), true);
    assert.equal(albumYearsCompatible(2018, 2018), true);
    assert.equal(albumYearsCompatible(2018, 2001), false);
  });
});

describe('dedupeAlbumsByNameYear', () => {
  it('prefers the fuller release over a sparse duplicate', () => {
    const items = [
      { Id: 'sparse', Name: 'Drukqs', ProductionYear: 2018, ChildCount: 1 },
      {
        Id: 'full',
        Name: 'Drukqs',
        ProductionYear: 2018,
        ChildCount: 34,
        ImageTags: { Primary: 'x' },
      },
      { Id: 'syro', Name: 'Syro', ProductionYear: 2014, ChildCount: 12 },
    ];
    const out = dedupeAlbumsByNameYear(items);
    assert.equal(out.length, 2);
    assert.equal(out.find((i) => i.Name === 'Drukqs')?.Id, 'full');
    assert.equal(albumDedupeKey(items[0]!), 'drukqs|2018');
  });

  it('merges same title when one year is missing', () => {
    const out = dedupeAlbumsByNameYear([
      { Id: 'a', Name: 'Drukqs', ChildCount: 1 },
      { Id: 'b', Name: 'Drukqs', ProductionYear: 2018, ChildCount: 34 },
    ]);
    assert.equal(out.length, 1);
    assert.equal(out[0]!.Id, 'b');
  });
});

describe('dedupeTracksByIndexName', () => {
  it('collapses duplicate index+name preferring longer runtime', () => {
    const out = dedupeTracksByIndexName([
      { Id: '1', Name: 'Aussois', IndexNumber: 13, RunTimeTicks: 1 },
      { Id: '2', Name: 'Aussois', IndexNumber: 13, RunTimeTicks: 130_000_000 },
      { Id: '3', Name: 'Jynweythek', IndexNumber: 1, RunTimeTicks: 10 },
    ]);
    assert.deepEqual(
      sortTracks(out).map((t) => t.Id),
      ['3', '2']
    );
  });
});
