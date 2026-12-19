import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { itemMatchesProviders, readProviderId } from './jellyfinItems.js';

describe('readProviderId', () => {
  it('reads common key variants', () => {
    assert.equal(readProviderId({ Tmdb: '123' }, 'tmdb'), '123');
    assert.equal(readProviderId({ MovieDb: '99' }, 'tmdb'), '99');
    assert.equal(readProviderId({ Tvdb: '55' }, 'tvdb'), '55');
    assert.equal(readProviderId({}, 'tmdb'), null);
  });
});

describe('itemMatchesProviders', () => {
  it('accepts exact TMDB matches only', () => {
    assert.equal(
      itemMatchesProviders({ ProviderIds: { Tmdb: '239770' } }, { tmdbId: '239770' }),
      true
    );
    assert.equal(
      itemMatchesProviders({ ProviderIds: { Tmdb: '1' } }, { tmdbId: '239770' }),
      false
    );
  });

  it('rejects items with missing provider ids even if title is present', () => {
    assert.equal(
      itemMatchesProviders(
        { Name: 'Doctor Who', ProviderIds: {} },
        { tmdbId: '239770', title: 'Doctor Who' }
      ),
      false
    );
  });

  it('rejects unrelated series that would previously win as items[0]', () => {
    assert.equal(
      itemMatchesProviders(
        { Name: '2 Stupid Dogs', ProviderIds: { Tmdb: '859' } },
        { tmdbId: '239770', title: 'Doctor Who' }
      ),
      false
    );
  });

  it('matches TVDB when TMDB is absent on the item', () => {
    assert.equal(
      itemMatchesProviders({ ProviderIds: { Tvdb: '78804' } }, { tvdbId: '78804', tmdbId: '1' }),
      true
    );
  });
});
