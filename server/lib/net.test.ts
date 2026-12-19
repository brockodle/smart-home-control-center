import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isAllowedOrigin, isLanOrigin, isPrivateIp } from './net.ts';

describe('net helpers', () => {
  it('detects private IPs', () => {
    assert.equal(isPrivateIp('127.0.0.1'), true);
    assert.equal(isPrivateIp('::ffff:kiosk.example'), true);
    assert.equal(isPrivateIp('10.0.0.2'), true);
    assert.equal(isPrivateIp('8.8.8.8'), false);
  });

  it('allows LAN origins', () => {
    assert.equal(isLanOrigin('http://kiosk.example:3000'), true);
    assert.equal(isLanOrigin('http://127.0.0.1:3000'), true);
    assert.equal(isLanOrigin('https://cinema.example.com'), false);
  });

  it('allows configured public origins', () => {
    const pubs = ['https://cinema.example.com'];
    assert.equal(isAllowedOrigin('https://cinema.example.com', pubs), true);
    assert.equal(isAllowedOrigin('https://evil.example', pubs), false);
    assert.equal(isAllowedOrigin('http://192.168.1.2:3000', pubs), true);
  });
});
