import type { ProcessRunner } from './processRunner.js';
import type { AdbDeviceState, AndroidTvDeviceConfig, RemoteAction } from './androidTvTypes.js';
import { REMOTE_KEYCODES } from './androidTvTypes.js';
import { AndroidTvError } from './androidTvErrors.js';
import {
  deviceSerial,
  findHostDeviceSerial,
  readServicesAndroidTv,
  updateDeviceEndpoint,
  updateDevicePort,
} from './androidTvDeviceRegistry.js';
import { assertValidPackageName, packageInstalled } from './androidTvProviderRegistry.js';
import { isValidLanHost, isValidPort } from './androidTvValidation.js';
import { getWifiDebugOverlay, isValidPairingCode } from './androidTvWifiDebugStore.js';
import { config } from '../config.js';

/** Prefer fixed legacy port after a successful wireless connect (stable until TV reboot). */
export const ADB_FIXED_PORT = 5555;

export function parseAdbDevices(stdout: string): Map<string, AdbDeviceState> {
  const map = new Map<string, AdbDeviceState>();
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('List of devices')) continue;
    const parts = trimmed.split(/\s+/);
    if (parts.length < 2) continue;
    const serial = parts[0];
    const stateRaw = parts[1];
    let state: AdbDeviceState = 'unknown';
    if (stateRaw === 'device') state = 'device';
    else if (stateRaw === 'offline') state = 'offline';
    else if (stateRaw === 'unauthorized') state = 'unauthorized';
    else if (stateRaw === 'disconnected') state = 'disconnected';
    map.set(serial, state);
  }
  return map;
}

export type AdbMdnsService = {
  name: string;
  type: string;
  host: string;
  port: number;
};

/** Parse `adb mdns services` rows (TLS connect / legacy _adb._tcp). */
export function parseAdbMdnsServices(stdout: string): AdbMdnsService[] {
  const out: AdbMdnsService[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || /^List of/i.test(trimmed)) continue;
    const m = trimmed.match(/^(\S+)\s+(\S+)\s+(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})\s*$/);
    if (!m) continue;
    const port = Number(m[4]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
    out.push({ name: m[1], type: m[2], host: m[3], port });
  }
  return out;
}

export function pickMdnsConnectPort(services: AdbMdnsService[], host: string): number | null {
  return pickMdnsConnectService(services, host)?.port ?? null;
}

export function isAdbConnectService(service: AdbMdnsService): boolean {
  return (
    service.type.includes('adb-tls-connect') ||
    service.type === '_adb._tcp' ||
    service.type.endsWith('_adb._tcp')
  );
}

export function pickMdnsConnectService(
  services: AdbMdnsService[],
  host: string
): AdbMdnsService | null {
  const forHost = services.filter((s) => s.host === host && isAdbConnectService(s));
  const tls = forHost.find((s) => s.type.includes('adb-tls-connect'));
  if (tls) return tls;
  return forHost[0] ?? null;
}

export type MdnsConnectCandidate = {
  host: string;
  port: number;
  mdnsName: string;
};

/**
 * Rank mDNS connect endpoints for a device whose DHCP IP may have drifted.
 * Prefer: remembered mdns instance → preferred host → other hosts not reserved by sibling TVs.
 */
export function rankMdnsConnectCandidates(
  services: AdbMdnsService[],
  opts: {
    preferredHost?: string;
    preferredMdnsName?: string | null;
    reservedHosts?: ReadonlySet<string>;
  } = {}
): MdnsConnectCandidate[] {
  const reserved = opts.reservedHosts ?? new Set<string>();
  const preferredHost = opts.preferredHost;
  const preferredMdnsName = opts.preferredMdnsName?.trim() || null;
  const byHost = new Map<string, { candidate: MdnsConnectCandidate; tls: boolean }>();

  for (const s of services) {
    if (!isAdbConnectService(s) || !isValidLanHost(s.host) || !isValidPort(s.port)) continue;
    const nextTls = s.type.includes('adb-tls-connect');
    const cur = byHost.get(s.host);
    if (!cur || (nextTls && !cur.tls)) {
      byHost.set(s.host, {
        tls: nextTls,
        candidate: { host: s.host, port: s.port, mdnsName: s.name },
      });
    }
  }

  const candidates = [...byHost.values()]
    .map((x) => x.candidate)
    .filter((c) => {
      if (preferredHost && c.host === preferredHost) return true;
      if (preferredMdnsName && c.mdnsName === preferredMdnsName) return true;
      return !reserved.has(c.host);
    });

  candidates.sort((a, b) => {
    const score = (c: MdnsConnectCandidate) => {
      let n = 0;
      if (preferredMdnsName && c.mdnsName === preferredMdnsName) n += 100;
      if (preferredHost && c.host === preferredHost) n += 50;
      return n;
    };
    return score(b) - score(a);
  });
  return candidates;
}

export function intentOutputFailed(stdout: string, stderr: string): boolean {
  const blob = `${stdout}\n${stderr}`;
  return /Error:|Exception:|unable to resolve Intent|Activity not started/i.test(blob);
}

/** Parse foreground package from `dumpsys window` / activities output. */
export function parseForegroundPackage(blob: string): string | null {
  const patterns = [
    /mCurrentFocus=Window\{\S+\s+u\d+\s+([a-zA-Z][\w]*(?:\.[a-zA-Z][\w]*)+)\//,
    /mFocusedApp=ActivityRecord\{\S+\s+u\d+\s+([a-zA-Z][\w]*(?:\.[a-zA-Z][\w]*)+)\//,
    /topResumedActivity=ActivityRecord\{\S+\s+u\d+\s+([a-zA-Z][\w]*(?:\.[a-zA-Z][\w]*)+)\//,
  ];
  for (const re of patterns) {
    const m = blob.match(re);
    if (m?.[1] && /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/.test(m[1])) {
      return m[1];
    }
  }
  return null;
}

export function redactUrl(url: string): string {
  try {
    const u = new URL(url);
    u.search = '';
    u.hash = '';
    return u.toString();
  } catch {
    return '[invalid-url]';
  }
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function setPortLocal(device: AndroidTvDeviceConfig, port: number) {
  device.port = port;
}

function setHostLocal(device: AndroidTvDeviceConfig, host: string) {
  device.host = host;
}

function persistPort(device: AndroidTvDeviceConfig) {
  updateDevicePort(device.id, device.port);
}

function persistEndpoint(
  device: AndroidTvDeviceConfig,
  extra?: { mdnsName?: string }
) {
  updateDeviceEndpoint(device.id, {
    host: device.host,
    port: device.port,
    ...(extra?.mdnsName ? { mdnsName: extra.mdnsName } : {}),
  });
}

function isUnauthorized(err: unknown): boolean {
  return err instanceof AndroidTvError && err.code === 'ADB_DEVICE_UNAUTHORIZED';
}

export type AndroidTvAdbService = {
  adbAvailable(): Promise<boolean>;
  listDeviceStates(): Promise<Map<string, AdbDeviceState>>;
  connect(device: AndroidTvDeviceConfig): Promise<{ ok: boolean; stdout: string; stderr: string }>;
  ensureConnected(device: AndroidTvDeviceConfig): Promise<AdbDeviceState>;
  /** Wireless debugging: `adb pair host:port code` (argv only, never shell). */
  pair(
    host: string,
    port: number,
    code: string
  ): Promise<{ ok: boolean; stdout: string; stderr: string; timedOut: boolean }>;
  listPackages(device: AndroidTvDeviceConfig): Promise<string>;
  isPackageInstalled(device: AndroidTvDeviceConfig, packageName: string): Promise<boolean>;
  resolveViewActivity(
    device: AndroidTvDeviceConfig,
    url: string,
    packageName?: string
  ): Promise<string>;
  startView(
    device: AndroidTvDeviceConfig,
    url: string,
    packageName?: string
  ): Promise<{ ok: boolean; stdout: string; stderr: string; timedOut: boolean; exitCode: number | null }>;
  startJellyfinItem(
    device: AndroidTvDeviceConfig,
    itemId: string
  ): Promise<{ ok: boolean; stdout: string; stderr: string; timedOut: boolean; exitCode: number | null }>;
  launchLeanbackApp(
    device: AndroidTvDeviceConfig,
    packageName: string
  ): Promise<{ ok: boolean; stdout: string; stderr: string; timedOut: boolean; exitCode: number | null }>;
  /**
   * Soft read of the foreground package. Does not force `adb connect` —
   * returns null when the device is not already online.
   */
  getForegroundPackage(device: AndroidTvDeviceConfig): Promise<string | null>;
  sendRemote(device: AndroidTvDeviceConfig, action: RemoteAction): Promise<void>;
};

export function createAndroidTvAdbService(runner: ProcessRunner): AndroidTvAdbService {
  const adbExe = config.androidTv.adbExecutable;
  const timeoutMs = config.androidTv.timeoutMs;

  async function runAdb(args: readonly string[]) {
    return runner.run(adbExe, args, { timeoutMs });
  }

  async function connectSerial(serial: string) {
    const r = await runAdb(['connect', serial]);
    const blob = `${r.stdout}\n${r.stderr}`;
    const failedText = /failed to connect|unable to connect|no route to host|connection refused|timed out/i.test(
      blob
    );
    return {
      ok: r.exitCode === 0 && !r.timedOut && !failedText,
      stdout: r.stdout,
      stderr: r.stderr,
    };
  }

  async function listStates() {
    const r = await runAdb(['devices']);
    if (r.timedOut) {
      throw new AndroidTvError('ADB_TIMEOUT', 'adb devices timed out', 504);
    }
    if (r.exitCode === null && /ENOENT|not found/i.test(r.stderr)) {
      throw new AndroidTvError('ADB_NOT_INSTALLED', 'adb is not installed on this host', 503);
    }
    return parseAdbDevices(r.stdout);
  }

  async function listMdnsServices(): Promise<AdbMdnsService[]> {
    const r = await runAdb(['mdns', 'services']);
    if (r.timedOut || r.exitCode !== 0) return [];
    return parseAdbMdnsServices(r.stdout);
  }

  function reservedHostsFor(device: AndroidTvDeviceConfig): Set<string> {
    const reserved = new Set<string>();
    for (const d of readServicesAndroidTv().devices) {
      if (d.id === device.id || !d.enabled) continue;
      if (isValidLanHost(d.host)) reserved.add(d.host);
    }
    return reserved;
  }

  async function stateFor(device: AndroidTvDeviceConfig): Promise<AdbDeviceState> {
    const states = await listStates();
    const exact = states.get(deviceSerial(device));
    if (exact === 'device' || exact === 'unauthorized') return exact;
    const hostHit = findHostDeviceSerial(states, device.host);
    if (hostHit?.state === 'device') {
      setPortLocal(device, hostHit.port);
      persistPort(device);
      return 'device';
    }
    if (exact) return exact;
    if (hostHit?.state === 'unauthorized') return 'unauthorized';
    if (hostHit?.state === 'offline') return 'offline';
    return 'disconnected';
  }

  /** After TLS wireless connect, switch adbd to fixed 5555 until the TV reboots. */
  async function tryPinFixedPort(device: AndroidTvDeviceConfig): Promise<boolean> {
    if (device.port === ADB_FIXED_PORT) return true;
    const fromSerial = deviceSerial(device);
    const tcpip = await runAdb(['-s', fromSerial, 'tcpip', String(ADB_FIXED_PORT)]);
    if (tcpip.timedOut || tcpip.exitCode !== 0) return false;
    await sleep(900);
    await runAdb(['disconnect', fromSerial]).catch(() => undefined);
    const fixedSerial = `${device.host}:${ADB_FIXED_PORT}`;
    const conn = await connectSerial(fixedSerial);
    if (!conn.ok) return false;
    await sleep(400);
    const states = await listStates();
    if (states.get(fixedSerial) !== 'device') return false;
    setPortLocal(device, ADB_FIXED_PORT);
    persistPort(device);
    return true;
  }

  async function connectAndVerify(device: AndroidTvDeviceConfig, port: number): Promise<AdbDeviceState> {
    setPortLocal(device, port);
    const serial = deviceSerial(device);
    const conn = await connectSerial(serial);
    if (!conn.ok) {
      const detail = `${conn.stdout}\n${conn.stderr}`.trim().replace(/\s+/g, ' ').slice(0, 200);
      throw new AndroidTvError(
        'ADB_CONNECTION_FAILED',
        detail
          ? `Could not connect to ${device.name} (${serial}): ${detail}`
          : `Could not connect to ${device.name} (${serial}).`,
        503
      );
    }
    await sleep(350);
    const state = await stateFor(device);
    if (state === 'device') {
      persistPort(device);
      await tryPinFixedPort(device);
      const pinned = await stateFor(device);
      return pinned === 'device' ? 'device' : state;
    }
    if (state === 'unauthorized') {
      throw new AndroidTvError(
        'ADB_DEVICE_UNAUTHORIZED',
        `Wireless debugging authorization is required on ${device.name}.`,
        403
      );
    }
    if (state === 'offline') {
      throw new AndroidTvError('ADB_DEVICE_OFFLINE', `${device.name} is offline.`, 503);
    }
    throw new AndroidTvError('ADB_DEVICE_DISCONNECTED', `${device.name} is disconnected.`, 503);
  }

  return {
    async adbAvailable() {
      const r = await runAdb(['version']);
      return r.exitCode === 0 && !r.timedOut;
    },

    async listDeviceStates() {
      return listStates();
    },

    async connect(device) {
      return connectSerial(deviceSerial(device));
    },

    async ensureConnected(device) {
      let state = await stateFor(device);
      if (state === 'device') {
        if (device.port !== ADB_FIXED_PORT) {
          await tryPinFixedPort(device);
          state = await stateFor(device);
        }
        if (state === 'device') return state;
      }

      if (state === 'unauthorized') {
        throw new AndroidTvError(
          'ADB_DEVICE_UNAUTHORIZED',
          `Wireless debugging authorization is required on ${device.name}.`,
          403
        );
      }

      // Stale offline entry — drop and reconnect.
      if (state === 'offline') {
        await runAdb(['disconnect', deviceSerial(device)]).catch(() => undefined);
      }

      const mdnsServices = await listMdnsServices();
      const overlay = getWifiDebugOverlay(device.id);
      const rememberedMdns = overlay?.mdnsName || null;
      const hostService = pickMdnsConnectService(mdnsServices, device.host);

      const portsToTry: number[] = [];
      const pushPort = (p: number | null | undefined) => {
        if (p == null || !Number.isInteger(p) || portsToTry.includes(p)) return;
        portsToTry.push(p);
      };
      pushPort(device.port);
      pushPort(ADB_FIXED_PORT);
      pushPort(hostService?.port ?? null);

      let lastErr: unknown = null;
      for (const port of portsToTry) {
        try {
          const connected = await connectAndVerify(device, port);
          if (hostService?.name) {
            persistEndpoint(device, { mdnsName: hostService.name });
          }
          return connected;
        } catch (err) {
          lastErr = err;
          if (isUnauthorized(err)) throw err;
        }
      }

      // DHCP drift: configured IP is stale — rediscover via mDNS (prefer remembered instance).
      const candidates = rankMdnsConnectCandidates(mdnsServices, {
        preferredHost: device.host,
        preferredMdnsName: rememberedMdns,
        reservedHosts: reservedHostsFor(device),
      }).filter((c) => c.host !== device.host);

      // Without a remembered mDNS name, only auto-adopt when exactly one leftover host
      // (avoids attaching Rivendell to Power Crystal if both IPs moved).
      const rediscover =
        rememberedMdns || candidates.length <= 1
          ? candidates
          : candidates.filter((c) => c.mdnsName === rememberedMdns);

      for (const candidate of rediscover) {
        const previousHost = device.host;
        setHostLocal(device, candidate.host);
        try {
          const connected = await connectAndVerify(device, candidate.port);
          persistEndpoint(device, { mdnsName: candidate.mdnsName });
          return connected;
        } catch (err) {
          setHostLocal(device, previousHost);
          lastErr = err;
          if (isUnauthorized(err)) throw err;
        }
      }

      if (lastErr instanceof AndroidTvError) throw lastErr;
      throw new AndroidTvError(
        'ADB_DEVICE_DISCONNECTED',
        `${device.name} is disconnected. Enable Wireless debugging on the TV; the IP or connection port may have changed.`,
        503
      );
    },

    async listPackages(device) {
      const serial = deviceSerial(device);
      const r = await runAdb(['-s', serial, 'shell', 'pm', 'list', 'packages']);
      if (r.timedOut) throw new AndroidTvError('ADB_TIMEOUT', 'pm list packages timed out', 504);
      if (r.exitCode !== 0) {
        throw new AndroidTvError('ADB_CONNECTION_FAILED', r.stderr || 'pm list packages failed', 503);
      }
      return r.stdout;
    },

    async isPackageInstalled(device, packageName) {
      assertValidPackageName(packageName);
      const out = await this.listPackages(device);
      return packageInstalled(out, packageName);
    },

    async resolveViewActivity(device, url, packageName) {
      const serial = deviceSerial(device);
      const args = [
        '-s',
        serial,
        'shell',
        'cmd',
        'package',
        'resolve-activity',
        '--brief',
        '-a',
        'android.intent.action.VIEW',
        '-d',
        url,
      ];
      if (packageName) {
        assertValidPackageName(packageName);
        args.push(packageName);
      }
      const r = await runAdb(args);
      return `${r.stdout}\n${r.stderr}`;
    },

    async startView(device, url, packageName) {
      const serial = deviceSerial(device);
      const args = [
        '-s',
        serial,
        'shell',
        'am',
        'start',
        '-W',
        '-a',
        'android.intent.action.VIEW',
        '-d',
        url,
      ];
      // Netflix Android TV often needs source=30 extras to open a title page.
      if (packageName === 'com.netflix.ninja') {
        args.push('--es', 'source', '30');
      }
      if (packageName) {
        assertValidPackageName(packageName);
        args.push(packageName);
      }
      const r = await runAdb(args);
      const failed =
        r.timedOut || r.exitCode !== 0 || intentOutputFailed(r.stdout, r.stderr);
      return {
        ok: !failed,
        stdout: r.stdout,
        stderr: r.stderr,
        timedOut: r.timedOut,
        exitCode: r.exitCode,
      };
    },

    async startJellyfinItem(device, itemId) {
      assertValidPackageName('org.jellyfin.androidtv');
      if (!/^[a-zA-Z0-9_-]+$/.test(itemId)) {
        return {
          ok: false,
          stdout: '',
          stderr: 'invalid jellyfin item id',
          timedOut: false,
          exitCode: 1,
        };
      }
      const serial = deviceSerial(device);
      // Documented community pattern: VIEW data = item id → StartupActivity.
      const r = await runAdb([
        '-s',
        serial,
        'shell',
        'am',
        'start',
        '-W',
        '-c',
        'android.intent.category.LEANBACK_LAUNCHER',
        '-a',
        'android.intent.action.VIEW',
        '-d',
        itemId,
        '--es',
        'source',
        '30',
        'org.jellyfin.androidtv/.ui.startup.StartupActivity',
      ]);
      const failed =
        r.timedOut || r.exitCode !== 0 || intentOutputFailed(r.stdout, r.stderr);
      return {
        ok: !failed,
        stdout: r.stdout,
        stderr: r.stderr,
        timedOut: r.timedOut,
        exitCode: r.exitCode,
      };
    },

    async launchLeanbackApp(device, packageName) {
      assertValidPackageName(packageName);
      const serial = deviceSerial(device);
      // Prefer monkey LEANBACK_LAUNCHER (no guessed activity names).
      const r = await runAdb([
        '-s',
        serial,
        'shell',
        'monkey',
        '-p',
        packageName,
        '-c',
        'android.intent.category.LEANBACK_LAUNCHER',
        '1',
      ]);
      const failed =
        r.timedOut ||
        (r.exitCode !== 0 && !/Events injected:\s*1/i.test(r.stdout + r.stderr)) ||
        intentOutputFailed(r.stdout, r.stderr);
      // monkey often prints "Events injected: 1" on success with exit 0
      const ok =
        !r.timedOut &&
        (r.exitCode === 0 || /Events injected:\s*1/i.test(r.stdout)) &&
        !intentOutputFailed(r.stdout, r.stderr);
      return {
        ok: ok && !failed ? true : ok,
        stdout: r.stdout,
        stderr: r.stderr,
        timedOut: r.timedOut,
        exitCode: r.exitCode,
      };
    },

    async pair(host, port, code) {
      if (!isValidLanHost(host) || !isValidPort(port) || !isValidPairingCode(code)) {
        throw new AndroidTvError('INVALID_REQUEST', 'Invalid pairing host, port, or code', 400);
      }
      const target = `${host}:${port}`;
      const pairArgs = ['pair', target, code.trim()] as const;
      const pairTimeout = Math.max(timeoutMs, 20_000);

      const isProtocolFault = (blob: string) =>
        /protocol fault|couldn't read status message/i.test(blob);

      const evaluate = (r: {
        exitCode: number | null;
        stdout: string;
        stderr: string;
        timedOut: boolean;
      }) => {
        const blob = `${r.stdout}\n${r.stderr}`;
        const failedText =
          /failed|error|incorrect|wrong|refused|unable|timeout|timed out|unauthorized/i.test(
            blob
          ) && !/Successfully paired/i.test(blob);
        const ok =
          r.exitCode === 0 &&
          !r.timedOut &&
          !failedText &&
          (/Successfully paired/i.test(blob) || /paired/i.test(blob) || blob.trim() === '');
        return { ok: Boolean(ok), blob, protocolFault: isProtocolFault(blob) };
      };

      // Stale adbd often yields: "protocol fault (couldn't read status message): Success"
      await runner.run(adbExe, ['kill-server'], { timeoutMs: 5_000 }).catch(() => undefined);
      await sleep(350);
      await runner.run(adbExe, ['start-server'], { timeoutMs: 8_000 }).catch(() => undefined);
      await sleep(200);

      let r = await runner.run(adbExe, [...pairArgs], { timeoutMs: pairTimeout });
      let judged = evaluate(r);

      if (!judged.ok && judged.protocolFault) {
        await sleep(500);
        await runner.run(adbExe, ['kill-server'], { timeoutMs: 5_000 }).catch(() => undefined);
        await sleep(350);
        await runner.run(adbExe, ['start-server'], { timeoutMs: 8_000 }).catch(() => undefined);
        await sleep(200);
        r = await runner.run(adbExe, [...pairArgs], { timeoutMs: pairTimeout });
        judged = evaluate(r);
      }

      let stderr = r.stderr;
      if (!judged.ok && judged.protocolFault) {
        stderr = [
          r.stderr.trim(),
          'ADB wireless pairing glitch — on the TV close and reopen “Pair with pairing code”, copy the new IP:port + code, then try again.',
        ]
          .filter(Boolean)
          .join('\n');
      }

      return {
        ok: judged.ok,
        stdout: r.stdout,
        stderr,
        timedOut: r.timedOut,
      };
    },

    async getForegroundPackage(device) {
      const states = await listStates();
      let serial = deviceSerial(device);
      if (states.get(serial) !== 'device') {
        const hostHit = findHostDeviceSerial(states, device.host);
        if (hostHit?.state !== 'device') return null;
        serial = hostHit.serial;
        setPortLocal(device, hostHit.port);
      }
      const r = await runner.run(adbExe, ['-s', serial, 'shell', 'dumpsys', 'window'], {
        timeoutMs: Math.min(timeoutMs, 5_000),
      });
      if (r.timedOut || r.exitCode !== 0) return null;
      return parseForegroundPackage(r.stdout);
    },

    async sendRemote(device, action) {
      const key = REMOTE_KEYCODES[action];
      if (!key) {
        throw new AndroidTvError('INVALID_REQUEST', `Unknown remote action “${action}”`, 400);
      }
      const serial = deviceSerial(device);
      const r = await runAdb(['-s', serial, 'shell', 'input', 'keyevent', key]);
      if (r.timedOut || r.exitCode !== 0) {
        throw new AndroidTvError('INTENT_LAUNCH_FAILED', `Remote action failed (${action})`, 502);
      }
    },
  };
}
