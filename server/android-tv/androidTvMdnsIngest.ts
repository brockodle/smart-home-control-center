import { readServicesAndroidTv } from './androidTvDeviceRegistry.js';
import { isSafeToken, isValidLanHost, isValidPort } from './androidTvValidation.js';
import {
  getWifiDebugOverlay,
  isValidMdnsName,
  loadWifiDebugFile,
  syncWifiDebugConnectEndpoint,
  toWifiDebugPublic,
  upsertWifiDebug,
  type WifiDebugPublic,
} from './androidTvWifiDebugStore.js';

export type MdnsEndpointIn = {
  host?: string;
  port?: number;
  mdnsName?: string;
};

export type WifiDebugMdnsIngestBody = {
  deviceId?: string;
  connect?: MdnsEndpointIn;
  pairing?: MdnsEndpointIn;
};

export type WifiDebugMdnsIngestResult = {
  ok: true;
  deviceId: string;
  applied: { connect: boolean; pairing: boolean };
  wifiDebug: WifiDebugPublic;
};

export class WifiDebugMdnsIngestError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function normalizeEndpoint(
  raw: MdnsEndpointIn | undefined,
  label: string
): { host: string; port: number; mdnsName?: string } | null {
  if (!raw || typeof raw !== 'object') return null;
  const host = String(raw.host || '').trim();
  const port = Number(raw.port);
  const mdnsName = raw.mdnsName != null ? String(raw.mdnsName).trim() : undefined;
  if (!host && (raw.port == null || raw.port === undefined) && !mdnsName) return null;
  if (!isValidLanHost(host)) {
    throw new WifiDebugMdnsIngestError(400, 'invalid_request', `Invalid ${label} host`);
  }
  if (!isValidPort(port)) {
    throw new WifiDebugMdnsIngestError(400, 'invalid_request', `Invalid ${label} port`);
  }
  if (mdnsName && !isValidMdnsName(mdnsName)) {
    throw new WifiDebugMdnsIngestError(400, 'invalid_request', `Invalid ${label} mdnsName`);
  }
  return { host, port, ...(mdnsName ? { mdnsName } : {}) };
}

/**
 * Resolve which catalog device an mDNS sighting belongs to.
 * Order: explicit deviceId → remembered mdnsName → matching host → single enabled device.
 */
export function resolveMdnsDeviceId(opts: {
  deviceId?: string;
  host?: string;
  mdnsName?: string;
}): string {
  const { devices } = readServicesAndroidTv();
  const enabled = devices.filter((d) => d.enabled);
  if (!enabled.length) {
    throw new WifiDebugMdnsIngestError(503, 'no_devices', 'No Android TV devices configured');
  }

  const explicit = opts.deviceId?.trim();
  if (explicit) {
    if (!isSafeToken(explicit)) {
      throw new WifiDebugMdnsIngestError(400, 'invalid_request', 'Invalid device id');
    }
    const hit = enabled.find((d) => d.id === explicit);
    if (!hit) {
      throw new WifiDebugMdnsIngestError(404, 'device_not_found', `Unknown device “${explicit}”`);
    }
    return hit.id;
  }

  const mdnsName = opts.mdnsName?.trim();
  if (mdnsName && isValidMdnsName(mdnsName)) {
    const file = loadWifiDebugFile();
    const byName = enabled.filter((d) => file.devices[d.id]?.mdnsName === mdnsName);
    if (byName.length === 1) return byName[0].id;
    // Pairing instance names often share a prefix with connect (adb-XXX-pair vs adb-XXX-conn).
    const stem = mdnsName.replace(/-(pair|conn)$/i, '');
    if (stem && stem !== mdnsName) {
      const byStem = enabled.filter((d) => {
        const remembered = file.devices[d.id]?.mdnsName || '';
        return remembered === stem || remembered.startsWith(`${stem}-`);
      });
      if (byStem.length === 1) return byStem[0].id;
    }
  }

  const host = opts.host?.trim();
  if (host && isValidLanHost(host)) {
    const byHost = enabled.filter((d) => {
      const overlay = getWifiDebugOverlay(d.id);
      return d.host === host || overlay?.host === host || overlay?.pairingHost === host;
    });
    if (byHost.length === 1) return byHost[0].id;
  }

  if (enabled.length === 1) return enabled[0].id;

  throw new WifiDebugMdnsIngestError(
    409,
    'ambiguous_device',
    'Multiple Android TVs configured — pass deviceId or ensure mdnsName/host matches one overlay'
  );
}

/** Upsert connect and/or pairing endpoints discovered via mDNS (never pairing code). */
export function ingestWifiDebugMdns(body: WifiDebugMdnsIngestBody): WifiDebugMdnsIngestResult {
  const connect = normalizeEndpoint(body.connect, 'connect');
  const pairing = normalizeEndpoint(body.pairing, 'pairing');
  if (!connect && !pairing) {
    throw new WifiDebugMdnsIngestError(
      400,
      'invalid_request',
      'connect and/or pairing endpoint required'
    );
  }

  const deviceId = resolveMdnsDeviceId({
    deviceId: body.deviceId,
    host: connect?.host || pairing?.host,
    mdnsName: connect?.mdnsName || pairing?.mdnsName,
  });

  const applied = { connect: false, pairing: false };

  if (connect) {
    const prev = getWifiDebugOverlay(deviceId);
    const hostChanged = connect.host !== prev?.host;
    const portChanged = connect.port !== prev?.port;
    const nameChanged = Boolean(connect.mdnsName && connect.mdnsName !== prev?.mdnsName);
    if (hostChanged || portChanged || nameChanged || prev?.host == null || prev?.port == null) {
      syncWifiDebugConnectEndpoint(deviceId, {
        host: connect.host,
        port: connect.port,
        ...(connect.mdnsName ? { mdnsName: connect.mdnsName } : {}),
      });
      applied.connect = true;
    }
  }

  if (pairing) {
    const prev = getWifiDebugOverlay(deviceId);
    if (pairing.host !== prev?.pairingHost || pairing.port !== prev?.pairingPort) {
      upsertWifiDebug(deviceId, {
        pairingHost: pairing.host,
        pairingPort: pairing.port,
      });
      applied.pairing = true;
    }
  }

  const { devices } = readServicesAndroidTv();
  const device = devices.find((d) => d.id === deviceId)!;
  return {
    ok: true,
    deviceId,
    applied,
    wifiDebug: toWifiDebugPublic(deviceId, { host: device.host, port: device.port }),
  };
}
