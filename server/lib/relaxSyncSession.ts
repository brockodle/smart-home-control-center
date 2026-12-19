import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { config, DATA_DIR } from '../config.js';
import { haHeaders } from './haAuth.js';
import { upstreamJson } from './http.js';

export type RelaxSyncTarget = {
  entityId: string;
  label: string;
  position: number | null;
  driftSec: number | null;
  state: string | null;
};

export type RelaxSyncSession = {
  id: string;
  activity: string;
  areaIds: string[];
  areaLabels: string[];
  leaderEntityId: string;
  targets: string[];
  contentRef:
    | { kind: 'youtube'; videoId: string; title: string }
    | { kind: 'audiobook'; itemId: string };
  startedAt: string;
  lastSyncAt: string | null;
  endedAt: string | null;
};

const PATH = `${DATA_DIR}/relax-sync-session.json`;
const DRIFT_SEC = 2;
const POLL_MS = 5000;
let timer: ReturnType<typeof setInterval> | null = null;

function loadSession(): RelaxSyncSession | null {
  try {
    if (!fs.existsSync(PATH)) return null;
    const raw = JSON.parse(fs.readFileSync(PATH, 'utf8')) as RelaxSyncSession;
    if (raw?.endedAt) return null;
    return raw;
  } catch {
    return null;
  }
}

function saveSession(session: RelaxSyncSession | null) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!session) {
    if (fs.existsSync(PATH)) fs.unlinkSync(PATH);
    return;
  }
  fs.writeFileSync(PATH, `${JSON.stringify(session, null, 2)}\n`, 'utf8');
}

async function fetchPosition(entityId: string): Promise<{
  position: number | null;
  state: string | null;
  title: string | null;
}> {
  const r = await upstreamJson(`${config.ha.url}/api/states/${encodeURIComponent(entityId)}`, {
    headers: haHeaders(),
  });
  const data = r.data as { state?: string; attributes?: Record<string, unknown> } | undefined;
  const pos = data?.attributes?.media_position;
  const position = typeof pos === 'number' && Number.isFinite(pos) ? pos : null;
  const title =
    typeof data?.attributes?.media_title === 'string' ? data.attributes.media_title : null;
  return { position, state: data?.state || null, title };
}

async function seekEntity(entityId: string, position: number) {
  await upstreamJson(`${config.ha.url}/api/services/media_player/media_seek`, {
    method: 'POST',
    headers: haHeaders(),
    body: JSON.stringify({ entity_id: entityId, seek_position: position }),
  });
}

async function stopEntity(entityId: string) {
  await upstreamJson(`${config.ha.url}/api/services/media_player/media_stop`, {
    method: 'POST',
    headers: haHeaders(),
    body: JSON.stringify({ entity_id: entityId }),
  }).catch(() =>
    upstreamJson(`${config.ha.url}/api/services/media_player/turn_off`, {
      method: 'POST',
      headers: haHeaders(),
      body: JSON.stringify({ entity_id: entityId }),
    })
  );
}

function pickLeader(
  rows: Array<{ entityId: string; position: number | null; state: string | null }>
): string {
  const playing = rows.filter(
    (r) => r.state === 'playing' || r.state === 'on' || r.state === 'paused'
  );
  const withPos = playing.filter((r) => r.position != null);
  if (withPos.length) {
    return withPos.sort((a, b) => (b.position || 0) - (a.position || 0))[0].entityId;
  }
  return playing[0]?.entityId || rows[0]?.entityId || '';
}

async function syncTick() {
  const session = loadSession();
  if (!session || !config.ha.token) return;

  const rows = await Promise.all(
    session.targets.map(async (entityId) => {
      const { position, state } = await fetchPosition(entityId);
      return { entityId, position, state };
    })
  );

  const active = rows.filter(
    (r) => r.state === 'playing' || r.state === 'on' || r.state === 'paused'
  );
  if (!active.length) {
    endRelaxSyncSession();
    return;
  }

  const leaderId = pickLeader(rows);
  const leader = rows.find((r) => r.entityId === leaderId);
  const leaderPos = leader?.position;
  if (leaderPos == null) {
    session.leaderEntityId = leaderId;
    session.lastSyncAt = new Date().toISOString();
    saveSession(session);
    return;
  }

  for (const row of rows) {
    if (row.entityId === leaderId) continue;
    if (row.position == null) continue;
    const drift = leaderPos - row.position;
    if (Math.abs(drift) > DRIFT_SEC) {
      try {
        await seekEntity(row.entityId, leaderPos);
      } catch {
        /* ignore per-target seek failures */
      }
    }
  }

  session.leaderEntityId = leaderId;
  session.lastSyncAt = new Date().toISOString();
  saveSession(session);
}

export function createRelaxSyncSession(input: {
  activity: string;
  areaIds: string[];
  areaLabels: string[];
  targets: string[];
  contentRef: RelaxSyncSession['contentRef'];
}): RelaxSyncSession {
  const session: RelaxSyncSession = {
    id: randomUUID(),
    activity: input.activity,
    areaIds: input.areaIds,
    areaLabels: input.areaLabels,
    leaderEntityId: input.targets[0],
    targets: input.targets,
    contentRef: input.contentRef,
    startedAt: new Date().toISOString(),
    lastSyncAt: null,
    endedAt: null,
  };
  saveSession(session);
  startRelaxSyncLoop();
  return session;
}

export function getActiveRelaxSyncSession(): RelaxSyncSession | null {
  return loadSession();
}

export async function getRelaxSyncStatus(): Promise<{
  session: RelaxSyncSession | null;
  targets: RelaxSyncTarget[];
}> {
  const session = loadSession();
  if (!session) return { session: null, targets: [] };

  const targets: RelaxSyncTarget[] = [];
  let leaderPos: number | null = null;
  const leaderRow = await fetchPosition(session.leaderEntityId);
  leaderPos = leaderRow.position;

  for (const entityId of session.targets) {
    const { position, state, title } = await fetchPosition(entityId);
    const drift =
      leaderPos != null && position != null ? leaderPos - position : null;
    targets.push({
      entityId,
      label: title || entityId.replace('media_player.', ''),
      position,
      driftSec: drift,
      state,
    });
  }

  return { session, targets };
}

export async function resyncRelaxSessionNow() {
  await syncTick();
  return getRelaxSyncStatus();
}

export async function endRelaxSyncSession() {
  const session = loadSession();
  if (session && config.ha.token) {
    await Promise.allSettled(session.targets.map((id) => stopEntity(id)));
  }
  if (session) {
    session.endedAt = new Date().toISOString();
    saveSession(null);
  }
  try {
    const { stopRelaxAmbientCycle } = await import('./ambientLighting.js');
    stopRelaxAmbientCycle();
  } catch {
    /* ignore */
  }
  stopRelaxSyncLoop();
}

export function startRelaxSyncLoop() {
  if (timer) return;
  timer = setInterval(() => {
    void syncTick();
  }, POLL_MS);
}

export function stopRelaxSyncLoop() {
  if (timer) clearInterval(timer);
  timer = null;
}
