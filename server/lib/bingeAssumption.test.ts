import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'binge-assumption-'));
process.env.DATA_DIR = tmp;

const {
  clearBingeAssumption,
  isBingeSuggestionDismissed,
  loadBingeAssumption,
  recordBingeDismissal,
  setBingeAssumption,
} = await import('./bingeAssumption.js');

test('dismissed suggestion is not rewritten', () => {
  clearBingeAssumption();
  const assumption = setBingeAssumption({
    entityId: 'media_player.tv',
    seriesKey: 'ghost adventures',
    seriesTitle: 'Ghost Adventures',
    seasonNumber: 27,
    episodeNumber: 4,
    presenceGeneration: 3,
  });
  assert.ok(assumption);
  recordBingeDismissal(assumption!);
  clearBingeAssumption();

  assert.equal(
    isBingeSuggestionDismissed({
      entityId: 'media_player.tv',
      seriesKey: 'ghost adventures',
      seasonNumber: 27,
      episodeNumber: 4,
      presenceGeneration: 3,
    }),
    true
  );

  const again = setBingeAssumption({
    entityId: 'media_player.tv',
    seriesKey: 'ghost adventures',
    seriesTitle: 'Ghost Adventures',
    seasonNumber: 27,
    episodeNumber: 4,
    presenceGeneration: 3,
  });
  assert.equal(again, null);
  assert.equal(loadBingeAssumption(), null);
});

test('different episode can still be suggested after dismiss', () => {
  const next = setBingeAssumption({
    entityId: 'media_player.tv',
    seriesKey: 'ghost adventures',
    seriesTitle: 'Ghost Adventures',
    seasonNumber: 28,
    episodeNumber: 3,
    presenceGeneration: 3,
  });
  assert.ok(next);
  assert.equal(loadBingeAssumption()?.episodeNumber, 3);
});
