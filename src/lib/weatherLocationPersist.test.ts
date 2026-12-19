import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  resolveWeatherLocationPolicy,
  type WeatherLocationPolicy,
} from './weatherNetworkPolicy.ts';

/** Mirrors weatherLocation.shouldPersistWeatherLocation policy gates (no DOM). */
function shouldPersistManual(policy: WeatherLocationPolicy, opts: {
  isKiosk?: boolean;
  connectionType?: 'wifi' | 'ethernet' | 'cellular' | 'unknown';
  onPrivateLan?: boolean | null;
}): boolean {
  if (opts.isKiosk) return true;
  if (policy === 'manual-sticky') return true;
  if (opts.connectionType === 'wifi' || opts.connectionType === 'ethernet') return true;
  if (opts.onPrivateLan === true) return true;
  return false;
}

describe('sticky weather location persist gates', () => {
  it('wifi / ethernet auto policy is manual-sticky', () => {
    assert.equal(
      resolveWeatherLocationPolicy({
        mode: 'auto',
        connectionType: 'wifi',
        onPrivateLan: null,
      }),
      'manual-sticky'
    );
    assert.equal(
      resolveWeatherLocationPolicy({
        mode: 'auto',
        connectionType: 'ethernet',
        onPrivateLan: false,
      }),
      'manual-sticky'
    );
  });

  it('persists manual on wifi sticky, kiosk, and private LAN', () => {
    assert.equal(shouldPersistManual('manual-sticky', { connectionType: 'wifi' }), true);
    assert.equal(shouldPersistManual('device', { isKiosk: true }), true);
    assert.equal(shouldPersistManual('device', { onPrivateLan: true }), true);
    assert.equal(shouldPersistManual('device', { connectionType: 'cellular', onPrivateLan: false }), false);
  });
});
