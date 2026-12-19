import { config } from '../config.js';
import { haHeaders } from './haAuth.js';
import { upstreamJson } from './http.js';

export type HaServiceResult = {
  ok: boolean;
  status: number;
  error?: string;
  data?: unknown;
};

export type AlexaSendDeps = {
  callHa?: (domain: string, service: string, body: Record<string, unknown>) => Promise<HaServiceResult>;
};

async function defaultCallHa(
  domain: string,
  service: string,
  body: Record<string, unknown>
): Promise<HaServiceResult> {
  if (!config.ha.token) {
    return { ok: false, status: 503, error: 'Set HA_TOKEN in .env' };
  }
  const r = await upstreamJson(
    `${config.ha.url}/api/services/${encodeURIComponent(domain)}/${encodeURIComponent(service)}`,
    { method: 'POST', headers: haHeaders(), body: JSON.stringify(body) }
  );
  if (!r.ok) {
    const raw =
      r.error ||
      (typeof r.text === 'string' ? r.text : '') ||
      (typeof r.data === 'string' ? r.data : '') ||
      'Home Assistant request failed';
    const missing =
      r.status === 400 ||
      r.status === 404 ||
      /not found|bad request/i.test(String(raw));
    const hint = missing
      ? ` — install and configure the Home Assistant “${domain}” integration first`
      : '';
    return {
      ok: false,
      status: r.status || 502,
      error: `${domain}.${service} failed (${r.status}): ${String(raw).slice(0, 160)}${hint}`,
      data: r.data,
    };
  }
  return { ok: true, status: r.status, data: r.data };
}

/** Alexa Devices: send_text_command to the configured Echo device_id. */
export async function sendAlexaTextCommand(
  deviceId: string,
  textCommand: string,
  deps: AlexaSendDeps = {}
): Promise<HaServiceResult> {
  const callHa = deps.callHa || defaultCallHa;
  return callHa('alexa_devices', 'send_text_command', {
    device_id: deviceId,
    text_command: textCommand,
  });
}

/** Google Assistant SDK: send_text_command (HA accepts string or list). */
export async function sendGoogleTextCommand(
  command: string,
  deps: AlexaSendDeps = {}
): Promise<HaServiceResult> {
  const callHa = deps.callHa || defaultCallHa;
  // Schema uses ensure_list — send a one-item list for broadest compatibility.
  return callHa('google_assistant_sdk', 'send_text_command', {
    command: [command],
  });
}
