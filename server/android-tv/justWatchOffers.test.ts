import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  clearJustWatchCache,
  normalizeNetflixUrl,
  pickOfferUrlForProvider,
  providerKeyFromJustWatchTechnical,
  unwrapOfferUrl,
  type JustWatchOffer,
} from './justWatchOffers.js';
import { resolveProviderLaunch } from './providerLaunchResolver.js';
import { hostAllowedForProvider, getProvider } from './androidTvProviderRegistry.js';

describe('justWatchOffers helpers', () => {
  it('maps technical names to provider keys and skips amazon channel add-ons', () => {
    assert.equal(providerKeyFromJustWatchTechnical('netflix'), 'netflix');
    assert.equal(providerKeyFromJustWatchTechnical('hulu'), 'hulu');
    assert.equal(providerKeyFromJustWatchTechnical('disneyplus'), 'disney_plus');
    assert.equal(providerKeyFromJustWatchTechnical('max'), 'max');
    assert.equal(providerKeyFromJustWatchTechnical('amazonprime'), 'prime_video');
    assert.equal(providerKeyFromJustWatchTechnical('paramountpluspremium'), 'paramount_plus');
    assert.equal(providerKeyFromJustWatchTechnical('peacock'), 'peacock');
    assert.equal(providerKeyFromJustWatchTechnical('appletvplus'), 'apple_tv');
    assert.equal(providerKeyFromJustWatchTechnical('amazonparamountplus'), null);
    assert.equal(providerKeyFromJustWatchTechnical('appletvparamountplus'), null);
  });

  it('normalizes Netflix watch/title URLs', () => {
    assert.equal(
      normalizeNetflixUrl('https://www.netflix.com/watch/80057281?x=1'),
      'https://www.netflix.com/title/80057281'
    );
    assert.equal(
      normalizeNetflixUrl('https://www.netflix.com/title/80057281'),
      'https://www.netflix.com/title/80057281'
    );
  });

  it('picks flatrate offer URLs preferring /watch/ when requested', () => {
    const offers: JustWatchOffer[] = [
      {
        technicalName: 'hulu',
        clearName: 'Hulu',
        monetizationType: 'FLATRATE',
        standardWebURL: 'https://www.hulu.com/series/the-bear-abc',
      },
      {
        technicalName: 'hulu',
        clearName: 'Hulu',
        monetizationType: 'FLATRATE',
        standardWebURL: 'https://www.hulu.com/watch/60da223c',
      },
      {
        technicalName: 'hulu',
        clearName: 'Hulu',
        monetizationType: 'BUY',
        standardWebURL: 'https://www.hulu.com/watch/buy-me',
      },
    ];
    assert.equal(
      pickOfferUrlForProvider(offers, 'hulu', { preferWatch: true }),
      'https://www.hulu.com/watch/60da223c'
    );
  });

  it('unwraps JustWatch click URLs via Location / embedded r=', async () => {
    const click =
      'https://click.justwatch.com/a?r=' +
      encodeURIComponent('https://www.netflix.com/title/80057281');
    const out = await unwrapOfferUrl(click, async () => {
      return new Response(null, {
        status: 302,
        headers: { Location: 'https://www.netflix.com/title/80057281' },
      });
    });
    assert.equal(out, 'https://www.netflix.com/title/80057281');
  });

  it('rejects justwatch.com as a provider launch host', () => {
    const netflix = getProvider('netflix');
    assert.equal(hostAllowedForProvider(netflix, 'justwatch.com'), false);
    assert.equal(hostAllowedForProvider(netflix, 'www.netflix.com'), true);
  });
});

describe('resolveProviderLaunch deep links', () => {
  it('builds allowlisted launchUrl from mocked JustWatch GraphQL', async () => {
    clearJustWatchCache();
    const fetchImpl: typeof fetch = async (_url, init) => {
      const body = typeof init?.body === 'string' ? init.body : '';
      if (body.includes('popularTitles')) {
        return new Response(
          JSON.stringify({
            data: {
              popularTitles: {
                edges: [
                  {
                    node: {
                      id: 'tm1',
                      objectType: 'MOVIE',
                      content: {
                        title: 'Example',
                        externalIds: { tmdbId: '42' },
                      },
                      offers: [
                        {
                          monetizationType: 'FLATRATE',
                          package: { clearName: 'Hulu', technicalName: 'hulu' },
                          standardWebURL: 'https://www.hulu.com/movie/example-id',
                        },
                      ],
                    },
                  },
                ],
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 500 });
    };

    const resolved = await resolveProviderLaunch({
      media: {
        mediaId: 'x',
        mediaType: 'movie',
        provider: 'hulu',
        title: 'Example',
        tmdbId: 42,
      },
      fetchImpl,
    });
    assert.equal(resolved.canOpenTitle, true);
    assert.equal(resolved.launchUrl, 'https://www.hulu.com/movie/example-id');
  });

  it('falls back softly when JustWatch is offline', async () => {
    clearJustWatchCache();
    const fetchImpl: typeof fetch = async () => {
      throw new Error('network down');
    };
    const resolved = await resolveProviderLaunch({
      media: {
        mediaId: 'x',
        mediaType: 'movie',
        provider: 'netflix',
        title: 'Example',
        tmdbId: 99,
      },
      fetchImpl,
    });
    assert.equal(resolved.canOpenTitle, false);
    assert.equal(resolved.launchUrl, undefined);
    assert.equal(resolved.canOpenApp, true);
  });

  it('builds Netflix URL from externalContentId stub', async () => {
    clearJustWatchCache();
    const resolved = await resolveProviderLaunch({
      media: {
        mediaId: 'x',
        mediaType: 'movie',
        provider: 'netflix',
        title: 'Example',
        providerLink: { provider: 'netflix', externalContentId: '80057281' },
      },
      fetchImpl: async () => {
        throw new Error('should not hit JW');
      },
    });
    assert.equal(resolved.launchUrl, 'https://www.netflix.com/title/80057281');
  });
});
