import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  __setCorrectionsPathForTests,
  castCorrectionKey,
  findPinnedAbsOverrideForAudibleCast,
  setOverride,
} from './nowPlayingCorrections.js';

describe('findPinnedAbsOverrideForAudibleCast rediscovery', () => {
  let tmpDir = '';
  let tmpFile = '';

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'np-corr-pin-'));
    tmpFile = path.join(tmpDir, 'now-playing-corrections.json');
    __setCorrectionsPathForTests(tmpFile);
  });

  after(() => {
    __setCorrectionsPathForTests(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const entityId = 'media_player.jbl_charge_5';
  const absItemId = 'lib-infinite-extent-001';
  const book = {
    title: 'The Infinite Extent',
    album: 'The Infinite Extent',
    artist: 'Dennis E. Taylor',
    durationSec: 11 * 3600 + 20 * 60,
    deviceName: 'JBL Charge 5 Wi-Fi',
    entityId,
    contentType: 'music',
  };

  it('rediscovers Correct dual-write abs: when live bt: fingerprint duration drifts', () => {
    const sessionKey = castCorrectionKey(book);
    setOverride(sessionKey, {
      type: 'audiobook',
      absItemId,
      title: 'The Infinite Extent',
      contentFingerprint: `abs:${absItemId}`,
    });

    const drifted = {
      ...book,
      // Chapter/track title + different duration bucket → different bt: key
      title: 'The Infinite Extent',
      durationSec: 11 * 3600 + 45 * 60,
    };
    const driftedKey = castCorrectionKey(drifted);
    assert.notEqual(driftedKey, sessionKey);

    const pin = findPinnedAbsOverrideForAudibleCast(drifted);
    assert.ok(pin);
    assert.equal(pin!.absItemId, absItemId);
  });

  it('binds ASIN-less Liberated Correct pin via title match on the same speaker', () => {
    const sessionKey = castCorrectionKey(book);
    setOverride(sessionKey, {
      type: 'audiobook',
      absItemId,
      title: 'The Infinite Extent',
      // No audibleAsin — Liberated shelf item
      contentFingerprint: `abs:${absItemId}`,
    });

    const live = {
      ...book,
      title: 'The Infinite Extent',
      album: 'The Infinite Extent',
      // Fingerprint drifted enough that session key no longer matches
      durationSec: 10 * 3600,
    };
    assert.notEqual(castCorrectionKey(live), sessionKey);

    const pin = findPinnedAbsOverrideForAudibleCast(live);
    assert.ok(pin);
    assert.equal(pin!.absItemId, absItemId);
    assert.ok(!pin!.audibleAsin);
  });

  it('does not reuse a Correct pin for a different book on the same speaker', () => {
    const sessionKey = castCorrectionKey(book);
    setOverride(sessionKey, {
      type: 'audiobook',
      absItemId,
      title: 'The Infinite Extent',
      contentFingerprint: `abs:${absItemId}`,
    });

    const other = {
      ...book,
      title: 'Project Hail Mary',
      album: 'Project Hail Mary',
      artist: 'Andy Weir',
      durationSec: 16 * 3600,
    };
    const pin = findPinnedAbsOverrideForAudibleCast(other);
    assert.equal(pin, null);
  });
});
