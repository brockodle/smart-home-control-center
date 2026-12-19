import type { Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, WebSocket } from 'ws';
import { config } from './config.js';
import { readAuthToken, verifyAuthToken } from './middleware/requireAuth.js';

/**
 * Authenticated Home Assistant websocket proxy.
 * Browser talks to /api/ha/ws; we inject HA_TOKEN so the client never sees it.
 * Requires a valid app session cookie (or Bearer) before upgrading.
 */
export function attachHaWsProxy(server: Server) {
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    const path = req.url?.split('?')[0] || '';
    if (path !== '/api/ha/ws' && path !== '/picontrol/api/ha/ws') return;

    if (!config.ha.token) {
      rejectUpgrade(socket, 503, 'Service Unavailable');
      return;
    }

    const token = readAuthToken(req);
    const user = token ? verifyAuthToken(token) : null;
    if (!user) {
      rejectUpgrade(socket, 401, 'Unauthorized');
      return;
    }

    wss.handleUpgrade(req, socket, head, (client) => {
      wss.emit('connection', client, req);
    });
  });

  wss.on('connection', (client) => {
    const haUrl = config.ha.url.replace(/^http/, 'ws') + '/api/websocket';
    const upstream = new WebSocket(haUrl);
    let authed = false;
    const pending: string[] = [];

    const closeBoth = () => {
      if (client.readyState === WebSocket.OPEN) client.close();
      if (upstream.readyState === WebSocket.OPEN) upstream.close();
    };

    upstream.on('open', () => {
      /* wait for auth_required */
    });

    upstream.on('message', (data) => {
      const text = typeof data === 'string' ? data : data.toString();
      let msg: { type?: string };
      try {
        msg = JSON.parse(text);
      } catch {
        if (authed && client.readyState === WebSocket.OPEN) client.send(text);
        return;
      }

      if (msg.type === 'auth_required') {
        upstream.send(JSON.stringify({ type: 'auth', access_token: config.ha.token }));
        return;
      }

      if (msg.type === 'auth_ok') {
        authed = true;
        if (client.readyState === WebSocket.OPEN) {
          client.send(JSON.stringify({ type: 'proxy_ready' }));
        }
        for (const p of pending) upstream.send(p);
        pending.length = 0;
        return;
      }

      if (msg.type === 'auth_invalid') {
        if (client.readyState === WebSocket.OPEN) {
          client.send(JSON.stringify({ type: 'proxy_error', error: 'ha_auth_invalid' }));
        }
        closeBoth();
        return;
      }

      if (authed && client.readyState === WebSocket.OPEN) {
        client.send(text);
      }
    });

    upstream.on('error', (err) => {
      if (client.readyState === WebSocket.OPEN) {
        client.send(JSON.stringify({ type: 'proxy_error', error: err.message }));
      }
      closeBoth();
    });

    upstream.on('close', () => {
      if (client.readyState === WebSocket.OPEN) client.close();
    });

    client.on('message', (data) => {
      const text = typeof data === 'string' ? data : data.toString();
      if (!authed) {
        pending.push(text);
        return;
      }
      if (upstream.readyState === WebSocket.OPEN) upstream.send(text);
    });

    client.on('close', () => {
      if (upstream.readyState === WebSocket.OPEN) upstream.close();
    });

    client.on('error', () => closeBoth());
  });
}

function rejectUpgrade(socket: Duplex, status: number, reason: string) {
  socket.write(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\n\r\n`);
  socket.destroy();
}
