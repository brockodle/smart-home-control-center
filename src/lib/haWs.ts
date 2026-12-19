/**
 * Ring (and some other vendors) answer audio as a=sendrecv when the browser
 * offered a=recvonly. Chromium 143+ rejects that. Normalize to a=sendonly.
 */
export function sanitizeRingAnswerSdp(answer: string): string {
  const lines = answer.split(/\r?\n/);
  let inAudio = false;
  const out: string[] = [];
  for (const line of lines) {
    if (line.startsWith('m=')) {
      inAudio = line.startsWith('m=audio');
    }
    if (inAudio && (line === 'a=sendrecv' || line.startsWith('a=sendrecv'))) {
      out.push('a=sendonly');
      continue;
    }
    out.push(line);
  }
  return out.join('\r\n');
}

/**
 * Google Nest SDM requires offer SDP m-lines in order: audio, video, application.
 * Reorders existing media sections; does not invent missing ones (use createDataChannel).
 * @see https://developers.google.com/nest/device-access/traits/device/camera-live-stream
 */
export function sanitizeNestOfferSdp(offer: string): string {
  const normalized = offer.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');
  const session: string[] = [];
  const mediaBlocks: Array<{ type: string; lines: string[] }> = [];
  let current: { type: string; lines: string[] } | null = null;

  for (const line of lines) {
    if (line.startsWith('m=')) {
      current = { type: line.slice(2).split(' ')[0] || '', lines: [line] };
      mediaBlocks.push(current);
      continue;
    }
    if (current) current.lines.push(line);
    else session.push(line);
  }

  const pick = (type: string) => mediaBlocks.find((b) => b.type === type);
  const audio = pick('audio');
  const video = pick('video');
  const application = pick('application');
  if (!audio || !video || !application) return offer;

  const types = mediaBlocks.map((b) => b.type);
  if (types[0] === 'audio' && types[1] === 'video' && types[2] === 'application') {
    return offer.includes('\r\n') ? offer : offer.replace(/\n/g, '\r\n');
  }

  while (session.length && session[session.length - 1] === '') session.pop();
  const ordered = [...audio.lines, ...video.lines, ...application.lines];
  while (ordered.length && ordered[ordered.length - 1] === '') ordered.pop();
  return [...session, ...ordered, ''].join('\r\n');
}


type HaMsg = {
  id?: number;
  type: string;
  success?: boolean;
  result?: unknown;
  error?: { code?: string; message?: string };
  event?: {
    type?: string;
    session_id?: string;
    answer?: string;
    candidate?: {
      candidate?: string;
      sdpMid?: string | null;
      sdpMLineIndex?: number | null;
      usernameFragment?: string | null;
    };
    code?: string;
    message?: string;
  };
};

type Pending = {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
};

function defaultHaWsUrl(): string {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const path =
    typeof window !== 'undefined' &&
    (window.location.pathname === '/picontrol' || window.location.pathname.startsWith('/picontrol/'))
      ? '/picontrol/api/ha/ws'
      : '/api/ha/ws';
  return `${proto}://${location.host}${path}`;
}

export class HaWsClient {
  private ws: WebSocket | null = null;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private eventHandlers = new Map<number, (event: HaMsg['event']) => void>();
  private ready: Promise<void>;
  private resolveReady!: () => void;
  private rejectReady!: (e: Error) => void;
  private closedByUser = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;

  constructor(private url = defaultHaWsUrl()) {
    this.resetReady();
  }

  private resetReady() {
    this.ready = new Promise((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
  }

  connect() {
    this.closedByUser = false;
    this.openSocket();
    return this.ready;
  }

  private openSocket() {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    this.ws = new WebSocket(this.url);
    this.ws.addEventListener('message', (ev) => this.onMessage(String(ev.data)));
    this.ws.addEventListener('error', () => {
      /* close handler drives reconnect */
    });
    this.ws.addEventListener('close', () => {
      for (const [, p] of this.pending) p.reject(new Error('ha_ws_closed'));
      this.pending.clear();
      this.eventHandlers.clear();
      if (this.closedByUser) return;
      this.scheduleReconnect();
    });
  }

  private scheduleReconnect() {
    if (this.reconnectTimer || this.closedByUser) return;
    // Reject current ready so callers don't hang forever; next connect() gets a fresh promise.
    try {
      this.rejectReady(new Error('ha_ws_closed'));
    } catch {
      /* already settled */
    }
    this.resetReady();
    const delay = Math.min(3000 * Math.max(1, this.reconnectAttempt + 1), 15000);
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.closedByUser) return;
      this.openSocket();
    }, delay);
  }

  close() {
    this.closedByUser = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.ws?.close();
    this.ws = null;
  }

  private onMessage(text: string) {
    let msg: HaMsg;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }

    if (msg.type === 'proxy_ready') {
      this.reconnectAttempt = 0;
      this.resolveReady();
      return;
    }
    if (msg.type === 'proxy_error') {
      this.rejectReady(new Error((msg as { error?: string }).error || 'proxy_error'));
      return;
    }

    if (msg.type === 'event' && msg.id != null && this.eventHandlers.has(msg.id)) {
      this.eventHandlers.get(msg.id)?.(msg.event);
      return;
    }

    if (msg.type === 'result' && msg.id != null && this.pending.has(msg.id)) {
      const p = this.pending.get(msg.id)!;
      this.pending.delete(msg.id);
      if (msg.success) p.resolve(msg.result);
      else p.reject(new Error(msg.error?.message || msg.error?.code || 'ha_command_failed'));
    }
  }

  sendCommand<T = unknown>(type: string, payload: Record<string, unknown> = {}, onEvent?: (event: HaMsg['event']) => void) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('ha_ws_not_open'));
    }
    const id = this.nextId++;
    if (onEvent) this.eventHandlers.set(id, onEvent);
    const result = new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: (v) => resolve(v as T),
        reject,
      });
    });
    this.ws.send(JSON.stringify({ id, type, ...payload }));
    return result.finally(() => {
      // keep event handler until unsubscribe/close for offer sessions
    });
  }

  clearEventHandler(id: number) {
    this.eventHandlers.delete(id);
  }

  /** Returns the command id used for the subscription (offer events). */
  sendOffer(entityId: string, offer: string, onEvent: (event: HaMsg['event']) => void): { id: number; result: Promise<void> } {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error('ha_ws_not_open');
    }
    const id = this.nextId++;
    this.eventHandlers.set(id, onEvent);
    const result = new Promise<void>((resolve, reject) => {
      this.pending.set(id, {
        resolve: () => resolve(),
        reject,
      });
    });
    this.ws.send(JSON.stringify({ id, type: 'camera/webrtc/offer', entity_id: entityId, offer }));
    return { id, result };
  }

  sendCandidate(entityId: string, sessionId: string, candidate: RTCIceCandidateInit) {
    return this.sendCommand('camera/webrtc/candidate', {
      entity_id: entityId,
      session_id: sessionId,
      candidate: {
        candidate: candidate.candidate || '',
        sdpMid: candidate.sdpMid ?? null,
        sdpMLineIndex: candidate.sdpMLineIndex ?? null,
        usernameFragment: candidate.usernameFragment ?? null,
      },
    });
  }
}
