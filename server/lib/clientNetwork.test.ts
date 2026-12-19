import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { clientIpFromRequest, isPrivateLanAddress } from './clientNetwork.ts';

describe('clientNetwork', () => {
  it('isPrivateLanAddress matches RFC1918 / loopback / CGNAT', () => {
    assert.equal(isPrivateLanAddress('nas.example'), true);
    assert.equal(isPrivateLanAddress('127.0.0.1'), true);
    assert.equal(isPrivateLanAddress('100.100.1.1'), true);
    assert.equal(isPrivateLanAddress('1.1.1.1'), false);
  });

  it('clientIpFromRequest prefers first X-Forwarded-For hop', () => {
    assert.equal(
      clientIpFromRequest({
        headers: { 'x-forwarded-for': '8.8.8.8, 192.168.1.1' },
        ip: '127.0.0.1',
      }),
      '8.8.8.8'
    );
    assert.equal(
      clientIpFromRequest({
        headers: {},
        ip: '10.0.0.5',
      }),
      '10.0.0.5'
    );
  });
});
