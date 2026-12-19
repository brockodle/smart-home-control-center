import { getContainerHealth, getHostHealth } from './homelab.js';
import {
  getMaintenanceWindow,
  noteMaintenanceProbeFail,
  noteMaintenanceProbeOk,
} from './maintenanceWindow.js';
import { probe } from './http.js';
import { config } from '../config.js';

let timer: ReturnType<typeof setInterval> | null = null;

async function probesHealthy(): Promise<boolean> {
  const [ha, host] = await Promise.all([
    probe(`${config.ha.url}/api/`),
    getHostHealth().then(() => true).catch(() => false),
  ]);
  return Boolean(ha.ok || ha.status === 401) && host;
}

async function containerRunning(target: string): Promise<boolean> {
  try {
    const data = await getContainerHealth();
    const hit = data.containers.find((c) => c.name === target);
    return Boolean(hit && /up/i.test(hit.status));
  } catch {
    return false;
  }
}

async function tick() {
  const w = getMaintenanceWindow();
  if (!w) return;

  let ok = false;
  if (w.kind === 'host') {
    ok = await probesHealthy();
  } else {
    ok = await containerRunning(w.target);
  }

  if (ok) noteMaintenanceProbeOk();
  else noteMaintenanceProbeFail();
}

export function startMaintenanceReconciler() {
  if (timer) return;
  timer = setInterval(() => {
    void tick();
  }, 15000);
}

export function stopMaintenanceReconciler() {
  if (timer) clearInterval(timer);
  timer = null;
}
