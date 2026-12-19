import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  appPath,
  pathnameNeedsTrailingSlash,
  pathsEqual,
  stripTrailingSlash,
  withTrailingSlash,
} from './trailingSlash.js';

describe('trailingSlash', () => {
  it('withTrailingSlash / stripTrailingSlash', () => {
    assert.equal(withTrailingSlash('/'), '/');
    assert.equal(withTrailingSlash('/now-playing'), '/now-playing/');
    assert.equal(withTrailingSlash('/now-playing/'), '/now-playing/');
    assert.equal(stripTrailingSlash('/now-playing/'), '/now-playing');
    assert.equal(stripTrailingSlash('/'), '/');
  });

  it('appPath preserves query and hash', () => {
    assert.equal(appPath('/media/jellyfin/music?letter=A'), '/media/jellyfin/music/?letter=A');
    assert.equal(appPath('/smart/controls#top'), '/smart/controls/#top');
    assert.equal(appPath('/'), '/');
  });

  it('pathnameNeedsTrailingSlash', () => {
    assert.equal(pathnameNeedsTrailingSlash('/'), false);
    assert.equal(pathnameNeedsTrailingSlash('/now-playing/'), false);
    assert.equal(pathnameNeedsTrailingSlash('/now-playing'), true);
    assert.equal(pathnameNeedsTrailingSlash('/assets/app.js'), false);
  });

  it('pathsEqual', () => {
    assert.equal(pathsEqual('/photos', '/photos/'), true);
    assert.equal(pathsEqual('/photos/', '/media/'), false);
  });
});
