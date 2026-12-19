import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isLanHostname, isLanHttpRequest } from '../lib/net.js';
import { isValidPairingCode, toWifiDebugPublic } from './androidTvWifiDebugStore.js';
import { createAndroidTvAdbService } from './androidTvAdbService.js';
import type { ProcessRunner, ProcessResult } from './processRunner.js';

describe('wifi debug pairing code', () => {
  it('accepts 4–8 digit codes only', () => {
    assert.equal(isValidPairingCode('123456'), true);
    assert.equal(isValidPairingCode('1234'), true);
    assert.equal(isValidPairingCode('12345678'), true);
    assert.equal(isValidPairingCode('123'), false);
    assert.equal(isValidPairingCode('abcdef'), false);
    assert.equal(isValidPairingCode('123456;rm'), false);
  });
});

describe('LAN HTTP gate', () => {
  it('accepts RFC1918 and loopback hostnames', () => {
    assert.equal(isLanHostname('camera.example'), true);
    assert.equal(isLanHostname('10.0.0.2'), true);
    assert.equal(isLanHostname('localhost'), true);
    assert.equal(isLanHostname('127.0.0.1'), true);
    assert.equal(isLanHostname('example.com'), false);
    assert.equal(isLanHostname('homelab.example.net'), false);
  });

  it('allows LAN Origin and rejects public Origin', () => {
    assert.equal(
      isLanHttpRequest({
        get: (n) => (n === 'origin' ? 'http://camera.example:3000' : undefined),
        ip: 'device.example',
      }),
      true
    );
    assert.equal(
      isLanHttpRequest({
        get: (n) => (n === 'origin' ? 'https://example.com' : undefined),
        ip: 'device.example',
      }),
      false
    );
  });

  it('rejects public Host when Origin is absent', () => {
    assert.equal(
      isLanHttpRequest({
        get: (n) => (n === 'host' ? 'picontrol.example.com' : undefined),
        ip: 'device.example',
      }),
      false
    );
    assert.equal(
      isLanHttpRequest({
        get: (n) => (n === 'host' ? 'camera.example:3000' : undefined),
        ip: 'device.example',
      }),
      true
    );
  });

  it('rejects non-private client IP even with LAN Origin', () => {
    assert.equal(
      isLanHttpRequest({
        get: (n) => (n === 'origin' ? 'http://camera.example:3000' : undefined),
        ip: '8.8.8.8',
      }),
      false
    );
  });
});

describe('adb pair argv', () => {
  it('runs adb pair with host:port and code as separate argv (no shell)', async () => {
    const seen: Array<readonly string[]> = [];
    const runner: ProcessRunner = {
      async run(_executable, args): Promise<ProcessResult> {
        seen.push([...args]);
        if (args[0] === 'pair') {
          return {
            exitCode: 0,
            stdout: 'Successfully paired to device.example:37123\n',
            stderr: '',
            timedOut: false,
            durationMs: 1,
          };
        }
        return { exitCode: 0, stdout: '', stderr: '', timedOut: false, durationMs: 1 };
      },
    };
    const adb = createAndroidTvAdbService(runner);
    const r = await adb.pair('device.example', 37123, '654321');
    assert.equal(r.ok, true);
    const pairArgs = seen.find((a) => a[0] === 'pair');
    assert.ok(pairArgs);
    assert.deepEqual(pairArgs, ['pair', 'device.example:37123', '654321']);
    assert.equal(pairArgs!.some((a) => a.includes(';') || a.includes('|')), false);
    assert.ok(seen.some((a) => a[0] === 'kill-server'));
  });

  it('retries once after protocol fault then surfaces a clear hint', async () => {
    let pairAttempts = 0;
    const runner: ProcessRunner = {
      async run(_executable, args): Promise<ProcessResult> {
        if (args[0] === 'pair') {
          pairAttempts += 1;
          return {
            exitCode: 1,
            stdout: '',
            stderr: "error: protocol fault (couldn't read status message): Success",
            timedOut: false,
            durationMs: 1,
          };
        }
        return { exitCode: 0, stdout: '', stderr: '', timedOut: false, durationMs: 1 };
      },
    };
    const adb = createAndroidTvAdbService(runner);
    const r = await adb.pair('device.example', 38475, '123456');
    assert.equal(r.ok, false);
    assert.equal(pairAttempts, 2);
    assert.match(r.stderr, /reopen/i);
  });

  it('rejects unsafe pairing host before spawning', async () => {
    let spawned = false;
    const runner: ProcessRunner = {
      async run() {
        spawned = true;
        return {
          exitCode: 0,
          stdout: '',
          stderr: '',
          timedOut: false,
          durationMs: 1,
        };
      },
    };
    const adb = createAndroidTvAdbService(runner);
    await assert.rejects(() => adb.pair('192.168.1.1;reboot', 5555, '123456'));
    assert.equal(spawned, false);
  });
});

describe('wifi debug store mask', () => {
  it('public view never includes pairingCode field', () => {
    // Use an unused device id so a local DATA_DIR overlay cannot override host/port.
    const pub = toWifiDebugPublic('wifi-debug-mask-test-device', {
      host: 'device.example',
      port: 5555,
    });
    assert.equal(pub.host, 'device.example');
    assert.equal(pub.port, 5555);
    assert.equal(pub.pairingCodeSet, false);
    assert.equal('pairingCode' in pub, false);
  });
});
