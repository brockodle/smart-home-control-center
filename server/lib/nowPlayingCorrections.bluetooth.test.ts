import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { castCorrectionKey } from './nowPlayingCorrections.js';
import { audiobookBookFingerprint } from './audiobookIdentity.js';

describe('castCorrectionKey bluetooth scoping', () => {
  const jbl = {
    entityId: 'media_player.jbl_charge_5',
    contentType: 'music',
    title: 'The Shore of the Inland Sea',
    album: 'Jurassic Park',
    artist: 'Michael Crichton',
    durationSec: 15 * 3600 + 10 * 60 + 13,
    deviceName: 'JBL Charge 5 Wi-Fi',
  };

  it('keys BT audiobook casts to entity + book fingerprint', () => {
    const fp = audiobookBookFingerprint(jbl);
    const key = castCorrectionKey(jbl);
    assert.equal(key, `bt:media_player.jbl_charge_5|${fp}`);
    assert.match(key, /^bt:media_player\.jbl_charge_5\|/);
    assert.match(key, /jurassic park/i);
  });

  it('does not reuse Jurassic Park pin for a different book on the same speaker', () => {
    const other = {
      ...jbl,
      title: 'Chapter 1',
      album: 'The Wounded Land',
      artist: 'Stephen R. Donaldson',
      durationSec: 20 * 3600,
    };
    const a = castCorrectionKey(jbl);
    const b = castCorrectionKey(other);
    assert.notEqual(a, b);
  });

  it('keeps official Audible casts on ASIN / album keys, not bt:', () => {
    const key = castCorrectionKey({
      appName: 'Audible for Android on Chromecast',
      contentType: 'music',
      title: 'Chapter 4',
      album: 'Jurassic Park',
      artist: 'Michael Crichton',
      durationSec: 15 * 3600,
      entityId: 'media_player.shape_water',
    });
    assert.ok(!key.startsWith('bt:'));
    assert.match(key, /audible/);
  });

  it('prefers ASIN when media_content_id has one', () => {
    const key = castCorrectionKey({
      ...jbl,
      mediaContentId: 'B002V1AF1Q',
    });
    assert.equal(key, 'asin:B002V1AF1Q');
  });
});
