import assert from 'node:assert/strict';
import { describe, it, beforeEach, afterEach } from 'node:test';
import { getAppBase, withAppBase, PUBLIC_APP_PREFIX } from './appBase.ts';

describe('appBase', () => {
  const originalWindow = globalThis.window;

  afterEach(() => {
    if (originalWindow === undefined) {
      // @ts-expect-error test cleanup
      delete globalThis.window;
    } else {
      globalThis.window = originalWindow;
    }
  });

  beforeEach(() => {
    // @ts-expect-error test stub
    globalThis.window = { location: { pathname: '/' } };
  });

  it('returns empty base at site root', () => {
    // @ts-expect-error test stub
    globalThis.window.location.pathname = '/';
    assert.equal(getAppBase(), '');
    assert.equal(withAppBase('/api/health'), '/api/health');
    assert.equal(withAppBase('/login'), '/login');
  });

  it('detects /picontrol prefix', () => {
    // @ts-expect-error test stub
    globalThis.window.location.pathname = '/picontrol/media/up-next/tv';
    assert.equal(getAppBase(), PUBLIC_APP_PREFIX);
    assert.equal(withAppBase('/api/up-next'), '/picontrol/api/up-next');
    assert.equal(withAppBase('/login'), '/picontrol/login');
  });

  it('does not double-prefix', () => {
    // @ts-expect-error test stub
    globalThis.window.location.pathname = '/picontrol/';
    assert.equal(withAppBase('/picontrol/api/health'), '/picontrol/api/health');
  });
});
