import WebSocket from 'ws';
import { config } from '../config.js';

type HaWsMessage = {
  id?: number;
  type?: string;
  success?: boolean;
  result?: unknown;
  error?: { code?: string; message?: string };
};

let nextId = 1;

/** Run one or more HA websocket commands on a single authenticated connection. */
export async function haWsCommands(
  commands: Array<{ key: string; type: string }>
): Promise<Record<string, unknown>> {
  if (!commands.length) return {};
  if (!config.ha.token) {
    return Object.fromEntries(commands.map((c) => [c.key, []]));
  }

  const haUrl = config.ha.url.replace(/^http/, 'ws') + '/api/websocket';

  return new Promise((resolve, reject) => {
    const ws = new WebSocket(haUrl);
    const pending = new Map<number, string>();
    const results: Record<string, unknown> = {};
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error('HA websocket timeout'));
    }, 12000);

    const finish = (err?: Error) => {
      clearTimeout(timer);
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close();
      }
      if (err) reject(err);
      else resolve(results);
    };

    ws.on('error', (err) => finish(err));

    ws.on('message', (data) => {
      let msg: HaWsMessage;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }

      if (msg.type === 'auth_required') {
        ws.send(JSON.stringify({ type: 'auth', access_token: config.ha.token }));
        return;
      }

      if (msg.type === 'auth_ok') {
        for (const cmd of commands) {
          const id = nextId++;
          pending.set(id, cmd.key);
          ws.send(JSON.stringify({ id, type: cmd.type }));
        }
        return;
      }

      if (msg.type === 'auth_invalid') {
        finish(new Error('HA auth invalid'));
        return;
      }

      if (msg.type === 'result' && msg.id != null) {
        const key = pending.get(msg.id);
        if (key) {
          results[key] = msg.success ? msg.result : [];
          pending.delete(msg.id);
        }
        if (pending.size === 0) finish();
      }
    });
  });
}
