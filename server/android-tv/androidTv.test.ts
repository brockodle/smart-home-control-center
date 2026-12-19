import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  isValidLanHost,
  isValidPort,
  isSafeToken,
  deviceSerial,
  findHostDeviceSerial,
  getDeviceById,
} from './androidTvDeviceRegistry.js';
import {
  getProvider,
  hostAllowedForProvider,
  packageInstalled,
  PACKAGE_NAME_RE,
  resolveProviderKeyFromName,
} from './androidTvProviderRegistry.js';
import {
  parseAdbDevices,
  intentOutputFailed,
  redactUrl,
  parseAdbMdnsServices,
  pickMdnsConnectPort,
  rankMdnsConnectCandidates,
} from './androidTvAdbService.js';
import { createLaunchCoordinator, clearAndroidTvCaches } from './androidTvLaunchCoordinator.js';
import type { ProcessRunner, ProcessResult } from './processRunner.js';
import type { AndroidTvDeviceConfig } from './androidTvTypes.js';

function mockRunner(handler: (exe: string, args: readonly string[]) => ProcessResult): ProcessRunner {
  return {
    async run(executable, args) {
      return handler(executable, args);
    },
  };
}

describe('androidTvDeviceRegistry validation', () => {
  it('accepts LAN hosts and rejects shell metacharacters', () => {
    assert.equal(isValidLanHost('device.example'), true);
    assert.equal(isValidLanHost('10.0.0.5'), true);
    assert.equal(isValidLanHost('localhost'), true);
    assert.equal(isValidLanHost('device.example;rm'), false);
    assert.equal(isValidLanHost('evil.com$(reboot)'), false);
  });

  it('validates ports', () => {
    assert.equal(isValidPort(37123), true);
    assert.equal(isValidPort(5555), true);
    assert.equal(isValidPort(0), false);
    assert.equal(isValidPort(70000), false);
  });

  it('rejects unsafe tokens', () => {
    assert.equal(isSafeToken('game-room-tv'), true);
    assert.equal(isSafeToken('bad\nid'), false);
    assert.equal(isSafeToken('a;b'), false);
  });

  it('builds device serial', () => {
    const d: AndroidTvDeviceConfig = {
      id: 'game-room-tv',
      name: 'Game Room TV',
      host: 'device.example',
      port: 37123,
      enabled: true,
    };
    assert.equal(deviceSerial(d), 'device.example:37123');
  });
});

describe('androidTvProviderRegistry', () => {
  it('looks up providers by key and display name', () => {
    assert.equal(getProvider('netflix').packageName, 'com.netflix.ninja');
    assert.equal(resolveProviderKeyFromName('Prime Video'), 'prime_video');
    assert.equal(resolveProviderKeyFromName('Disney+'), 'disney_plus');
    assert.equal(resolveProviderKeyFromName('Paramount+'), 'paramount_plus');
    assert.equal(resolveProviderKeyFromName('Peacock'), 'peacock');
    assert.equal(resolveProviderKeyFromName('Apple TV+'), 'apple_tv');
    assert.equal(resolveProviderKeyFromName('Unknown Streamer'), null);
  });

  it('allowlists hosts and packages', () => {
    const netflix = getProvider('netflix');
    assert.equal(hostAllowedForProvider(netflix, 'www.netflix.com'), true);
    assert.equal(hostAllowedForProvider(netflix, 'justwatch.com'), false);
    assert.equal(PACKAGE_NAME_RE.test('com.netflix.ninja'), true);
    assert.equal(PACKAGE_NAME_RE.test('netflix'), false);
  });

  it('matches packages exactly', () => {
    const pm = 'package:com.netflix.ninja\npackage:com.hulu.livingroomplus\n';
    assert.equal(packageInstalled(pm, 'com.netflix.ninja'), true);
    assert.equal(packageInstalled(pm, 'com.netflix'), false);
  });
});

describe('adb parsing', () => {
  it('parses adb devices states', () => {
    const map = parseAdbDevices(
      'List of devices attached\ndevice.example:37123\tdevice\n1.2.3.4:5555\toffline\nx\tunauthorized\n'
    );
    assert.equal(map.get('device.example:37123'), 'device');
    assert.equal(map.get('1.2.3.4:5555'), 'offline');
    assert.equal(map.get('x'), 'unauthorized');
  });

  it('parses mdns services and picks TLS connect port', () => {
    const services = parseAdbMdnsServices(
      [
        'List of discovered mdns services',
        'adb-AAA         _adb._tcp                 device.example:5555',
        'adb-AAA-pair    _adb-tls-pairing._tcp     device.example:37000',
        'adb-AAA-conn    _adb-tls-connect._tcp     device.example:37123',
        'adb-other       _adb-tls-connect._tcp     device.example:40000',
      ].join('\n')
    );
    assert.equal(services.length, 4);
    assert.equal(pickMdnsConnectPort(services, 'device.example'), 37123);
    assert.equal(pickMdnsConnectPort(services, '10.0.0.1'), null);
  });

  it('ranks mdns candidates by remembered name and skips reserved sibling hosts', () => {
    const services = parseAdbMdnsServices(
      [
        'List of discovered mdns services',
        'adb-rivendell-conn  _adb-tls-connect._tcp  device.example:37123',
        'adb-power-conn      _adb-tls-connect._tcp  device.example:40000',
        'adb-spare-conn      _adb-tls-connect._tcp  camera.example:41000',
      ].join('\n')
    );
    const ranked = rankMdnsConnectCandidates(services, {
      preferredHost: 'device.example',
      preferredMdnsName: 'adb-rivendell-conn',
      reservedHosts: new Set(['device.example']),
    });
    assert.equal(ranked[0]?.host, 'device.example');
    assert.equal(ranked[0]?.mdnsName, 'adb-rivendell-conn');
    assert.ok(!ranked.some((c) => c.host === 'device.example'));
    assert.ok(ranked.some((c) => c.host === 'camera.example'));
  });

  it('finds connected serial by host when configured port drifted', () => {
    const map = parseAdbDevices(
      'List of devices attached\ndevice.example:5555\tdevice\n'
    );
    const hit = findHostDeviceSerial(map, 'device.example');
    assert.equal(hit?.port, 5555);
    assert.equal(hit?.state, 'device');
  });

  it('detects intent failures in output', () => {
    assert.equal(intentOutputFailed('', 'Error: Activity not started'), true);
    assert.equal(intentOutputFailed('Starting: Intent', ''), false);
  });

  it('redacts URL query strings', () => {
    assert.equal(redactUrl('https://www.netflix.com/title/1?token=secret'), 'https://www.netflix.com/title/1');
  });
});

describe('launch coordinator fallbacks', () => {
  const noDeepLink = async ({ media }: { media: { provider: string } }) => {
    const key = media.provider === 'hulu' ? 'hulu' : 'netflix';
    const packageName = key === 'hulu' ? 'com.hulu.livingroomplus' : 'com.netflix.ninja';
    return {
      provider: key as 'netflix' | 'hulu',
      packageName,
      displayName: key === 'hulu' ? 'Hulu' : 'Netflix',
      launchUrl: undefined,
      canOpenTitle: false,
      canOpenApp: true,
    };
  };

  function deviceSerialForTests(): string {
    // Honor wifi-debug overlay host/port so local DATA_DIR does not break mocks.
    const d = getDeviceById('game-room-tv');
    return `${d.host}:${d.port}`;
  }

  function baseAdbMock(
    serial: string,
    handlers: (args: readonly string[]) => ProcessResult | null
  ): ProcessRunner {
    return mockRunner((_exe, args) => {
      if (args[0] === 'mdns' || args.includes('mdns')) {
        return {
          exitCode: 0,
          stdout: 'List of discovered mdns services\n',
          stderr: '',
          timedOut: false,
          durationMs: 1,
        };
      }
      const handled = handlers(args);
      if (handled) return handled;
      if (args.includes('version')) {
        return { exitCode: 0, stdout: 'Android Debug Bridge', stderr: '', timedOut: false, durationMs: 1 };
      }
      return { exitCode: 1, stdout: '', stderr: 'unexpected', timedOut: false, durationMs: 1 };
    });
  }

  it('returns PACKAGE_NOT_INSTALLED when app missing', async () => {
    clearAndroidTvCaches();
    const serial = deviceSerialForTests();
    const runner = baseAdbMock(serial, (args) => {
      if (args.includes('devices')) {
        return {
          exitCode: 0,
          stdout: `List of devices attached\n${serial}\tdevice\n`,
          stderr: '',
          timedOut: false,
          durationMs: 1,
        };
      }
      if (args.includes('packages')) {
        return { exitCode: 0, stdout: 'package:com.other.app\n', stderr: '', timedOut: false, durationMs: 1 };
      }
      return null;
    });

    const coord = createLaunchCoordinator({ runner, resolveProviderLaunch: noDeepLink });
    const result = await coord.launch('game-room-tv', {
      mediaId: 'test-1',
      mediaType: 'movie',
      provider: 'netflix',
      title: 'Example',
    });
    assert.equal(result.code, 'PACKAGE_NOT_INSTALLED');
    assert.equal(result.success, false);
    assert.equal(result.playbackConfirmed, false);
  });

  it('falls back to app launch without deep link', async () => {
    clearAndroidTvCaches();
    const serial = deviceSerialForTests();
    const runner = baseAdbMock(serial, (args) => {
      if (args.includes('devices')) {
        return {
          exitCode: 0,
          stdout: `List of devices attached\n${serial}\tdevice\n`,
          stderr: '',
          timedOut: false,
          durationMs: 1,
        };
      }
      if (args.includes('packages')) {
        return {
          exitCode: 0,
          stdout: 'package:com.netflix.ninja\n',
          stderr: '',
          timedOut: false,
          durationMs: 1,
        };
      }
      if (args.includes('monkey')) {
        return {
          exitCode: 0,
          stdout: 'Events injected: 1\n',
          stderr: '',
          timedOut: false,
          durationMs: 1,
        };
      }
      return null;
    });

    const coord = createLaunchCoordinator({ runner, resolveProviderLaunch: noDeepLink });
    const result = await coord.launch('game-room-tv', {
      mediaId: 'test-2',
      mediaType: 'movie',
      provider: 'netflix',
      title: 'Example',
    });
    assert.equal(result.success, true);
    assert.equal(result.code, 'APP_LAUNCHED_WITHOUT_DEEP_LINK');
    assert.equal(result.appOpened, true);
    assert.equal(result.titleOpened, false);
    assert.equal(result.playbackConfirmed, false);
  });

  it('opens title via deep link when launchUrl resolves', async () => {
    clearAndroidTvCaches();
    const serial = deviceSerialForTests();
    const runner = baseAdbMock(serial, (args) => {
      if (args.includes('devices')) {
        return {
          exitCode: 0,
          stdout: `List of devices attached\n${serial}\tdevice\n`,
          stderr: '',
          timedOut: false,
          durationMs: 1,
        };
      }
      if (args.includes('packages')) {
        return {
          exitCode: 0,
          stdout: 'package:com.netflix.ninja\n',
          stderr: '',
          timedOut: false,
          durationMs: 1,
        };
      }
      if (args.includes('start') && args.some((a) => a.includes('VIEW'))) {
        assert.ok(args.includes('--es'));
        assert.ok(args.includes('source'));
        assert.ok(args.includes('30'));
        return { exitCode: 0, stdout: 'Starting: Intent', stderr: '', timedOut: false, durationMs: 1 };
      }
      if (args.includes('monkey')) {
        return { exitCode: 0, stdout: 'Events injected: 1\n', stderr: '', timedOut: false, durationMs: 1 };
      }
      return null;
    });

    const coord = createLaunchCoordinator({
      runner,
      resolveProviderLaunch: async () => ({
        provider: 'netflix',
        packageName: 'com.netflix.ninja',
        displayName: 'Netflix',
        launchUrl: 'https://www.netflix.com/title/80057281',
        canOpenTitle: true,
        canOpenApp: true,
      }),
    });
    const result = await coord.launch('game-room-tv', {
      mediaId: 'test-dl',
      mediaType: 'tv',
      provider: 'netflix',
      title: 'Stranger Things',
      tmdbId: 66732,
    });
    assert.equal(result.success, true);
    assert.equal(result.code, 'TITLE_OPENED');
    assert.equal(result.titleOpened, true);
    assert.equal(result.deepLinkAttempted, true);
  });

  it('reports offline device', async () => {
    clearAndroidTvCaches();
    const serial = deviceSerialForTests();
    const runner = baseAdbMock(serial, (args) => {
      if (args.includes('devices') && !args.includes('connect')) {
        return {
          exitCode: 0,
          stdout: `List of devices attached\n${serial}\toffline\n`,
          stderr: '',
          timedOut: false,
          durationMs: 1,
        };
      }
      if (args.includes('connect')) {
        return {
          exitCode: 0,
          stdout: `connected to ${serial}`,
          stderr: '',
          timedOut: false,
          durationMs: 1,
        };
      }
      return { exitCode: 0, stdout: '', stderr: '', timedOut: false, durationMs: 1 };
    });
    const coord = createLaunchCoordinator({ runner });
    const result = await coord.launch('game-room-tv', {
      mediaId: 'test-3',
      mediaType: 'movie',
      provider: 'netflix',
    });
    assert.equal(result.success, false);
    assert.equal(result.code, 'ADB_DEVICE_OFFLINE');
  });

  it('reports unauthorized device', async () => {
    clearAndroidTvCaches();
    const serial = deviceSerialForTests();
    const runner = baseAdbMock(serial, (args) => {
      if (args.includes('devices')) {
        return {
          exitCode: 0,
          stdout: `List of devices attached\n${serial}\tunauthorized\n`,
          stderr: '',
          timedOut: false,
          durationMs: 1,
        };
      }
      return { exitCode: 0, stdout: '', stderr: '', timedOut: false, durationMs: 1 };
    });
    const coord = createLaunchCoordinator({ runner });
    const result = await coord.launch('game-room-tv', {
      mediaId: 'test-4',
      mediaType: 'movie',
      provider: 'hulu',
    });
    assert.equal(result.code, 'ADB_DEVICE_UNAUTHORIZED');
  });

  it('never uses shell string execution in process runner contract', async () => {
    clearAndroidTvCaches();
    const serial = deviceSerialForTests();
    const calls: string[][] = [];
    const runner = baseAdbMock(serial, (args) => {
      calls.push([...args]);
      if (args.includes('devices')) {
        return {
          exitCode: 0,
          stdout: `List of devices attached\n${serial}\tdevice\n`,
          stderr: '',
          timedOut: false,
          durationMs: 1,
        };
      }
      if (args.includes('packages')) {
        return { exitCode: 0, stdout: 'package:com.netflix.ninja\n', stderr: '', timedOut: false, durationMs: 1 };
      }
      if (args.includes('monkey')) {
        return { exitCode: 0, stdout: 'Events injected: 1\n', stderr: '', timedOut: false, durationMs: 1 };
      }
      return null;
    });
    const coord = createLaunchCoordinator({ runner, resolveProviderLaunch: noDeepLink });
    await coord.launch('game-room-tv', {
      mediaId: 'test-5',
      mediaType: 'movie',
      provider: 'netflix',
    });
    for (const args of calls) {
      assert.equal(args.includes('-c') && args.includes('sh'), false);
      assert.ok(!args.some((a) => a.includes('adb connect')));
    }
  });
});

