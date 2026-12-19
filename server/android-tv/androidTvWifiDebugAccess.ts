import { config } from '../config.js';
import { isLanHttpRequest } from '../lib/net.js';

/** Wi-Fi debug edit/pair allowed only on ADB-enabled Pi with a LAN browser. */
export function wifiDebugEditableForRequest(req: {
  get?(name: string): string | undefined;
  headers?: Record<string, string | string[] | undefined>;
  ip?: string;
  socket?: { remoteAddress?: string };
}): boolean {
  return Boolean(config.androidTv.enabled && isLanHttpRequest(req));
}

export function assertLanWifiDebug(
  req: Parameters<typeof wifiDebugEditableForRequest>[0]
): { ok: true } | { ok: false; status: number; error: string; message: string } {
  if (!config.androidTv.enabled) {
    return {
      ok: false,
      status: 403,
      error: 'adb_disabled',
      message: 'Android TV ADB is disabled on this host (use the Pi LAN app).',
    };
  }
  if (!isLanHttpRequest(req)) {
    return {
      ok: false,
      status: 403,
      error: 'lan_only',
      message: 'Wi-Fi debug settings are only editable from a local-network browser on the Pi.',
    };
  }
  return { ok: true };
}
