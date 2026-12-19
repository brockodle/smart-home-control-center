import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  getBrowserConnectionType,
  isPrivateLanAddress,
  isNowPlayingNetworkAllowed,
  resolveWeatherLocationPolicy,
} from './weatherNetworkPolicy.ts';

describe('getBrowserConnectionType', () => {
  it('returns unknown when type is missing (effectiveType alone is ignored)', () => {
    assert.equal(
      getBrowserConnectionType({} as { type?: string }),
      'unknown'
    );
    // @ts-expect-error intentional — prove effectiveType is not read
    assert.equal(getBrowserConnectionType({ effectiveType: '4g' }), 'unknown');
  });

  it('honors wifi / cellular / ethernet when type is set', () => {
    assert.equal(getBrowserConnectionType({ type: 'wifi' }), 'wifi');
    assert.equal(getBrowserConnectionType({ type: 'cellular' }), 'cellular');
    assert.equal(getBrowserConnectionType({ type: 'ethernet' }), 'ethernet');
  });
});

describe('isPrivateLanAddress', () => {
  it('detects loopback, RFC1918, link-local, and CGNAT', () => {
    assert.equal(isPrivateLanAddress('127.0.0.1'), true);
    assert.equal(isPrivateLanAddress('::1'), true);
    assert.equal(isPrivateLanAddress('::ffff:192.168.1.10'), true);
    assert.equal(isPrivateLanAddress('10.0.0.2'), true);
    assert.equal(isPrivateLanAddress('172.16.5.1'), true);
    assert.equal(isPrivateLanAddress('169.254.1.1'), true);
    assert.equal(isPrivateLanAddress('100.64.0.1'), true);
    assert.equal(isPrivateLanAddress('8.8.8.8'), false);
    assert.equal(isPrivateLanAddress('172.32.0.1'), false);
  });
});

describe('resolveWeatherLocationPolicy', () => {
  it('debug roaming / stationary override network signals', () => {
    assert.equal(
      resolveWeatherLocationPolicy({
        mode: 'roaming',
        connectionType: 'wifi',
        onPrivateLan: true,
      }),
      'device'
    );
    assert.equal(
      resolveWeatherLocationPolicy({
        mode: 'stationary',
        connectionType: 'cellular',
        onPrivateLan: false,
      }),
      'manual-sticky'
    );
  });

  it('auto: wifi/ethernet → manual-sticky; cellular → device', () => {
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
        connectionType: 'cellular',
        onPrivateLan: true,
      }),
      'device'
    );
  });

  it('auto: falls back to onPrivateLan then viewport heuristic', () => {
    assert.equal(
      resolveWeatherLocationPolicy({
        mode: 'auto',
        connectionType: 'unknown',
        onPrivateLan: true,
      }),
      'manual-sticky'
    );
    assert.equal(
      resolveWeatherLocationPolicy({
        mode: 'auto',
        connectionType: 'unknown',
        onPrivateLan: false,
      }),
      'device'
    );
    assert.equal(
      resolveWeatherLocationPolicy({
        mode: 'auto',
        connectionType: 'unknown',
        onPrivateLan: null,
        preferRoamingFallback: true,
      }),
      'device'
    );
    assert.equal(
      resolveWeatherLocationPolicy({
        mode: 'auto',
        connectionType: 'unknown',
        onPrivateLan: null,
        preferRoamingFallback: false,
      }),
      'manual-sticky'
    );
  });
});

describe('isNowPlayingNetworkAllowed', () => {
  it('disables on cellular or public network without wifi/ethernet', () => {
    assert.equal(
      isNowPlayingNetworkAllowed({ connectionType: 'cellular', onPrivateLan: true }),
      false
    );
    assert.equal(
      isNowPlayingNetworkAllowed({ connectionType: 'unknown', onPrivateLan: false }),
      false
    );
  });

  it('allows wifi / ethernet even when the server sees a public client IP', () => {
    assert.equal(
      isNowPlayingNetworkAllowed({ connectionType: 'wifi', onPrivateLan: false }),
      true
    );
    assert.equal(
      isNowPlayingNetworkAllowed({ connectionType: 'ethernet', onPrivateLan: false }),
      true
    );
  });

  it('allows private LAN / unknown', () => {
    assert.equal(
      isNowPlayingNetworkAllowed({ connectionType: 'wifi', onPrivateLan: null }),
      true
    );
    assert.equal(
      isNowPlayingNetworkAllowed({ connectionType: 'unknown', onPrivateLan: true }),
      true
    );
    assert.equal(
      isNowPlayingNetworkAllowed({ connectionType: 'unknown', onPrivateLan: null }),
      true
    );
  });
});
