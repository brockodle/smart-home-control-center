import fs from 'node:fs';
import { DATA_DIR } from '../config.js';

export type MaintenanceWindow = {
  kind: 'container' | 'host';
  target: string;
  label?: string;
  startedAt: string;
  expectedUpAt: string;
  consecutiveOk?: number;
};

const PATH = `${DATA_DIR}/maintenance-window.json`;
const CONTAINER_GRACE_MS = 2 * 60 * 1000;
const HOST_GRACE_MS = 5 * 60 * 1000;
const CLEAR_AFTER_OK = 3;

export function getMaintenanceWindow(): MaintenanceWindow | null {
  try {
    if (!fs.existsSync(PATH)) return null;
    const raw = JSON.parse(fs.readFileSync(PATH, 'utf8')) as MaintenanceWindow;
    if (!raw?.startedAt || !raw?.expectedUpAt) return null;
    return raw;
  } catch {
    return null;
  }
}

export function isMaintenanceActive(now = Date.now()): boolean {
  const w = getMaintenanceWindow();
  if (!w) return false;
  if ((w.consecutiveOk ?? 0) >= CLEAR_AFTER_OK) return false;
  return true;
}

export function startMaintenanceWindow(input: {
  kind: 'container' | 'host';
  target: string;
  label?: string;
}): MaintenanceWindow {
  const now = Date.now();
  const grace = input.kind === 'host' ? HOST_GRACE_MS : CONTAINER_GRACE_MS;
  const window: MaintenanceWindow = {
    kind: input.kind,
    target: input.target,
    label: input.label,
    startedAt: new Date(now).toISOString(),
    expectedUpAt: new Date(now + grace).toISOString(),
    consecutiveOk: 0,
  };
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(PATH, `${JSON.stringify(window, null, 2)}\n`, 'utf8');
  return window;
}

export function noteMaintenanceProbeOk(): MaintenanceWindow | null {
  const w = getMaintenanceWindow();
  if (!w) return null;
  const next = { ...w, consecutiveOk: (w.consecutiveOk ?? 0) + 1 };
  if (next.consecutiveOk >= CLEAR_AFTER_OK) {
    clearMaintenanceWindow();
    return null;
  }
  fs.writeFileSync(PATH, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  return next;
}

export function noteMaintenanceProbeFail(): void {
  const w = getMaintenanceWindow();
  if (!w) return;
  if ((w.consecutiveOk ?? 0) > 0) {
    const next = { ...w, consecutiveOk: 0 };
    fs.writeFileSync(PATH, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  }
}

export function clearMaintenanceWindow(): void {
  try {
    if (fs.existsSync(PATH)) fs.unlinkSync(PATH);
  } catch {
    /* ignore */
  }
}

export function maintenanceStatusForClient() {
  const w = getMaintenanceWindow();
  if (!w) return null;
  return {
    active: isMaintenanceActive(),
    kind: w.kind,
    target: w.target,
    label: w.label || w.target,
    startedAt: w.startedAt,
    expectedUpAt: w.expectedUpAt,
    consecutiveOk: w.consecutiveOk ?? 0,
    clearAfterOk: CLEAR_AFTER_OK,
  };
}
