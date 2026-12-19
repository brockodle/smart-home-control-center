import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isFirefoxAndroid } from './firefoxAndroid';

describe('isFirefoxAndroid', () => {
  it('matches Firefox on Android / Pixel', () => {
    assert.equal(
      isFirefoxAndroid(
        'Mozilla/5.0 (Android 14; Mobile; rv:125.0) Gecko/125.0 Firefox/125.0'
      ),
      true
    );
  });

  it('rejects Chrome on Android', () => {
    assert.equal(
      isFirefoxAndroid(
        'Mozilla/5.0 (Linux; Android 14; Pixel 8a) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36'
      ),
      false
    );
  });

  it('rejects desktop Firefox', () => {
    assert.equal(
      isFirefoxAndroid('Mozilla/5.0 (X11; Linux x86_64; rv:125.0) Gecko/20100101 Firefox/125.0'),
      false
    );
  });
});
