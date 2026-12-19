import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { shouldReopenDoneTvForComingSoon } from './upNextDoneReopen.js';

describe('shouldReopenDoneTvForComingSoon', () => {
  const futureEpisode = {
    nextDate: '2026-09-01',
    kind: 'episode' as const,
  };
  const futureSeason = {
    nextDate: '2027-01-15',
    kind: 'season' as const,
  };
  const theatrical = {
    nextDate: '2026-09-01',
    kind: 'theatrical' as const,
  };
  const streaming = {
    nextDate: '2026-09-01',
    kind: 'streaming' as const,
  };
  const none = {
    nextDate: null,
    kind: null,
  };

  it('reopens watched TV with a coming-soon episode date', () => {
    assert.equal(
      shouldReopenDoneTvForComingSoon(
        { watched: true, type: 'tv' },
        futureEpisode,
        true
      ),
      true
    );
  });

  it('reopens watched TV with a coming-soon season date', () => {
    assert.equal(
      shouldReopenDoneTvForComingSoon(
        { watched: true, type: 'tv' },
        futureSeason,
        true
      ),
      true
    );
  });

  it('does not reopen watched TV without a future date', () => {
    assert.equal(
      shouldReopenDoneTvForComingSoon({ watched: true, type: 'tv' }, none, false),
      false
    );
  });

  it('does not reopen when coming-soon rules say no (e.g. forceQueue)', () => {
    assert.equal(
      shouldReopenDoneTvForComingSoon(
        { watched: true, type: 'tv' },
        futureEpisode,
        false
      ),
      false
    );
  });

  it('does not reopen watched movies even with theatrical/streaming dates', () => {
    assert.equal(
      shouldReopenDoneTvForComingSoon(
        { watched: true, type: 'movie' },
        theatrical,
        true
      ),
      false
    );
    assert.equal(
      shouldReopenDoneTvForComingSoon(
        { watched: true, type: 'movie' },
        streaming,
        true
      ),
      false
    );
  });

  it('does not reopen unwatched items', () => {
    assert.equal(
      shouldReopenDoneTvForComingSoon(
        { watched: false, type: 'tv' },
        futureEpisode,
        true
      ),
      false
    );
  });

  it('ignores non episode/season schedule kinds on TV', () => {
    assert.equal(
      shouldReopenDoneTvForComingSoon(
        { watched: true, type: 'tv' },
        streaming,
        true
      ),
      false
    );
  });
});
