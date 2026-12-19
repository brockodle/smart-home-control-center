import { config } from '../config.js';
import { parseYoutubeVideoId } from '../lib/youtubeClient.js';
import { RokuError } from './rokuErrors.js';
import type {
  RokuActiveApp,
  RokuApp,
  RokuDeviceConfig,
  RokuDeviceInfo,
  RokuMediaPlayerStatus,
} from './rokuTypes.js';

function xmlText(blob: string, tag: string): string | null {
  const re = new RegExp(`<${tag}[^>]*>([^<]*)</${tag}>`, 'i');
  const m = blob.match(re);
  return m?.[1]?.trim() || null;
}

function xmlAttr(blob: string, tag: string, attr: string): string | null {
  const re = new RegExp(`<${tag}\\b[^>]*\\b${attr}="([^"]*)"`, 'i');
  const m = blob.match(re);
  return m?.[1]?.trim() || null;
}

export function parseDeviceInfo(xml: string): RokuDeviceInfo {
  return {
    modelName: xmlText(xml, 'model-name'),
    modelNumber: xmlText(xml, 'model-number'),
    serialNumber: xmlText(xml, 'serial-number'),
    userDeviceName: xmlText(xml, 'user-device-name') || xmlText(xml, 'friendly-device-name'),
    softwareVersion: xmlText(xml, 'software-version'),
    raw: xml,
  };
}

export function parseApps(xml: string): RokuApp[] {
  const out: RokuApp[] = [];
  const re = /<app\b([^>]*)>([^<]*)<\/app>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    const attrs = m[1] || '';
    const name = (m[2] || '').trim();
    const id = /(?:^|\s)id="([^"]*)"/i.exec(attrs)?.[1]?.trim();
    if (!id || !name) continue;
    out.push({
      id,
      name,
      type: /(?:^|\s)type="([^"]*)"/i.exec(attrs)?.[1],
      version: /(?:^|\s)version="([^"]*)"/i.exec(attrs)?.[1],
    });
  }
  return out;
}

export function parseActiveApp(xml: string): RokuActiveApp | null {
  const id = xmlAttr(xml, 'app', 'id');
  const name = xmlText(xml, 'app');
  if (!id && !name) return null;
  return {
    id: id || '',
    name: name || id || '',
    type: xmlAttr(xml, 'app', 'type') || undefined,
  };
}

function youtubeIdFromXml(xml: string): string | null {
  const urlRe = /https?:\/\/[^\s"'<>]+/gi;
  let m: RegExpExecArray | null;
  while ((m = urlRe.exec(xml))) {
    const id = parseYoutubeVideoId(m[0]);
    if (id) return id;
  }
  return null;
}

/** Drop channel/plugin numeric ids (e.g. YouTube 837) — those are not media ids. */
function usablePlayerContentId(raw: string | null, pluginId: string | null): string | null {
  const s = (raw || '').trim();
  if (!s) return null;
  if (pluginId && s === pluginId) return null;
  if (/^\d{1,7}$/.test(s)) return null;
  return s;
}

export function parseMediaPlayer(xml: string): RokuMediaPlayerStatus {
  const state = xmlAttr(xml, 'player', 'state') || xmlText(xml, 'state');
  const error = xmlAttr(xml, 'player', 'error') || null;
  const pluginId = xmlAttr(xml, 'plugin', 'id');
  const title =
    xmlText(xml, 'title') ||
    xmlText(xml, 'content-title') ||
    xmlAttr(xml, 'plugin', 'name') ||
    null;
  const rawContentId =
    xmlText(xml, 'content-id') ||
    xmlText(xml, 'contentid') ||
    xmlAttr(xml, 'plugin', 'contentid') ||
    xmlAttr(xml, 'plugin', 'content-id') ||
    null;
  const contentId =
    parseYoutubeVideoId(rawContentId) ||
    youtubeIdFromXml(xml) ||
    usablePlayerContentId(rawContentId, pluginId);
  const position = xmlText(xml, 'position');
  const duration = xmlText(xml, 'duration') || xmlText(xml, 'runtime');
  const isLive = /^(true|1|yes)$/i.test((xmlText(xml, 'is_live') || '').trim());
  const toMs = (v: string | null) => {
    if (!v) return null;
    const n = Number(String(v).replace(/[^\d.]/g, ''));
    return Number.isFinite(n) ? Math.floor(n) : null;
  };
  return {
    state: state || null,
    error,
    title,
    contentId,
    positionMs: toMs(position),
    durationMs: toMs(duration),
    isLive,
    raw: xml,
  };
}

function baseUrl(device: RokuDeviceConfig): string {
  return `http://${device.host}:${device.port}`;
}

async function ecpFetch(
  device: RokuDeviceConfig,
  pathAndQuery: string,
  method: 'GET' | 'POST' = 'GET'
): Promise<{ status: number; text: string }> {
  const timeoutMs = config.roku?.timeoutMs ?? 5000;
  const url = `${baseUrl(device)}${pathAndQuery.startsWith('/') ? '' : '/'}${pathAndQuery}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method,
      signal: ctrl.signal,
      headers: method === 'POST' ? { 'Content-Length': '0' } : undefined,
      body: method === 'POST' ? '' : undefined,
    });
    const text = await res.text();
    if (res.status === 403 || /not allowed in Limited mode/i.test(text)) {
      throw new RokuError(
        'ROKU_LIMITED_MODE',
        'Roku ECP is in Limited mode. Enable Settings → System → Advanced system settings → Control by mobile apps → Enabled.',
        403
      );
    }
    return { status: res.status, text };
  } catch (err) {
    if (err instanceof RokuError) throw err;
    if (err instanceof Error && err.name === 'AbortError') {
      throw new RokuError('ROKU_TIMEOUT', `Roku at ${device.host}:${device.port} timed out`, 504);
    }
    throw new RokuError(
      'ROKU_UNREACHABLE',
      `Cannot reach Roku at ${device.host}:${device.port}. Check Control by mobile apps and LAN IP.`,
      503
    );
  } finally {
    clearTimeout(timer);
  }
}

export type RokuEcpClient = {
  deviceInfo(device: RokuDeviceConfig): Promise<RokuDeviceInfo>;
  listApps(device: RokuDeviceConfig): Promise<RokuApp[]>;
  activeApp(device: RokuDeviceConfig): Promise<RokuActiveApp | null>;
  mediaPlayer(device: RokuDeviceConfig): Promise<RokuMediaPlayerStatus>;
  keypress(device: RokuDeviceConfig, key: string): Promise<void>;
  launch(
    device: RokuDeviceConfig,
    channelId: string,
    params?: Record<string, string>
  ): Promise<void>;
};

export function createRokuEcpClient(): RokuEcpClient {
  return {
    async deviceInfo(device) {
      const r = await ecpFetch(device, '/query/device-info');
      if (r.status >= 400) {
        throw new RokuError('ROKU_HTTP_ERROR', `device-info failed (${r.status})`, 502);
      }
      return parseDeviceInfo(r.text);
    },

    async listApps(device) {
      const r = await ecpFetch(device, '/query/apps');
      if (r.status >= 400) {
        throw new RokuError('ROKU_HTTP_ERROR', `query/apps failed (${r.status})`, 502);
      }
      return parseApps(r.text);
    },

    async activeApp(device) {
      const r = await ecpFetch(device, '/query/active-app');
      if (r.status >= 400) {
        throw new RokuError('ROKU_HTTP_ERROR', `active-app failed (${r.status})`, 502);
      }
      return parseActiveApp(r.text);
    },

    async mediaPlayer(device) {
      const r = await ecpFetch(device, '/query/media-player');
      if (r.status >= 400) {
        throw new RokuError('ROKU_HTTP_ERROR', `media-player failed (${r.status})`, 502);
      }
      return parseMediaPlayer(r.text);
    },

    async keypress(device, key) {
      if (!/^[A-Za-z0-9_]+$/.test(key)) {
        throw new RokuError('INVALID_REQUEST', 'Invalid Roku key name', 400);
      }
      const r = await ecpFetch(device, `/keypress/${key}`, 'POST');
      if (r.status >= 400) {
        throw new RokuError('ROKU_HTTP_ERROR', `keypress failed (${r.status})`, 502);
      }
    },

    async launch(device, channelId, params) {
      if (!/^[A-Za-z0-9_-]+$/.test(channelId)) {
        throw new RokuError('INVALID_REQUEST', 'Invalid Roku channel id', 400);
      }
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(params || {})) {
        if (v != null && String(v).trim()) qs.set(k, String(v));
      }
      const q = qs.toString();
      const path = `/launch/${channelId}${q ? `?${q}` : ''}`;
      const r = await ecpFetch(device, path, 'POST');
      if (r.status >= 400) {
        throw new RokuError('APP_LAUNCH_FAILED', `launch failed (${r.status})`, 502);
      }
    },
  };
}
