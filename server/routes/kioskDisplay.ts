import { Router } from 'express';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { DATA_DIR } from '../config.js';
import { atomicWriteFile } from '../lib/atomicWrite.js';

const execFileAsync = promisify(execFile);

export type DisplayAwakeMode = 'auto' | 'on' | 'off';

type DisplayAwakeFile = {
  mode: DisplayAwakeMode;
};

const STORE_PATH = path.join(DATA_DIR, 'display-awake.json');

let inhibited = false;

function isMode(value: unknown): value is DisplayAwakeMode {
  return value === 'auto' || value === 'on' || value === 'off';
}

function loadStore(): DisplayAwakeFile {
  try {
    const raw = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8')) as DisplayAwakeFile;
    if (raw && isMode(raw.mode)) return { mode: raw.mode };
  } catch {
    /* default */
  }
  return { mode: 'auto' };
}

function saveStore(file: DisplayAwakeFile): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  atomicWriteFile(STORE_PATH, `${JSON.stringify(file, null, 2)}\n`);
}

async function runXset(args: string[]): Promise<boolean> {
  const display = process.env.DISPLAY;
  if (!display) {
    console.log('[kiosk-display] DISPLAY unset — skip xset', args.join(' '));
    return false;
  }
  try {
    await execFileAsync('xset', args, {
      env: { ...process.env, DISPLAY: display },
      timeout: 5000,
    });
    return true;
  } catch (err) {
    console.warn(
      '[kiosk-display] xset failed',
      args.join(' '),
      err instanceof Error ? err.message : err
    );
    return false;
  }
}

/** Inhibit screensaver / DPMS blanking. */
async function inhibitDisplay(): Promise<boolean> {
  const a = await runXset(['s', 'off']);
  const b = await runXset(['-dpms']);
  const ok = a && b;
  if (ok) inhibited = true;
  return ok;
}

/** Restore default screensaver / DPMS. */
async function restoreDisplay(): Promise<boolean> {
  const a = await runXset(['s', 'on']);
  const b = await runXset(['+dpms']);
  const ok = a && b;
  if (ok) inhibited = false;
  return ok;
}

/**
 * Apply preference given whether media is actively playing.
 * - auto: inhibit while playing, restore when idle
 * - on: always inhibit
 * - off: always restore
 */
export async function applyDisplayAwake(playing: boolean): Promise<{
  mode: DisplayAwakeMode;
  inhibited: boolean;
  applied: boolean;
}> {
  const { mode } = loadStore();
  const wantInhibit = mode === 'on' || (mode === 'auto' && playing);
  const applied = wantInhibit ? await inhibitDisplay() : await restoreDisplay();
  return { mode, inhibited: wantInhibit && (applied || inhibited), applied };
}

export const kioskDisplayRouter = Router();

kioskDisplayRouter.get('/display-awake', (_req, res) => {
  const { mode } = loadStore();
  res.json({ mode, inhibited });
});

kioskDisplayRouter.put('/display-awake', async (req, res) => {
  const mode = req.body?.mode;
  if (!isMode(mode)) {
    res.status(400).json({ error: 'mode must be auto | on | off' });
    return;
  }
  saveStore({ mode });
  const playing = Boolean(req.body?.playing);
  const result = await applyDisplayAwake(playing);
  res.json(result);
});

kioskDisplayRouter.post('/display-awake/apply', async (req, res) => {
  const playing = Boolean(req.body?.playing);
  const result = await applyDisplayAwake(playing);
  res.json(result);
});
