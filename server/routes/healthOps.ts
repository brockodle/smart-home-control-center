import { Router } from 'express';
import {
  listManagedServicesCatalog,
  rebootHomelabHost,
  restartManagedService,
} from '../lib/homelabOps.js';
import { maintenanceStatusForClient } from '../lib/maintenanceWindow.js';
import { getContainerHealth } from '../lib/homelab.js';

export const healthOpsRouter = Router();

healthOpsRouter.get('/catalog', async (_req, res) => {
  const services = listManagedServicesCatalog();
  let running = new Set<string>();
  try {
    const data = await getContainerHealth();
    running = new Set(data.containers.map((c) => c.name));
  } catch {
    /* ignore */
  }
  res.json({
    services: services.map((s) => ({
      ...s,
      running: running.has(s.container),
    })),
    maintenance: maintenanceStatusForClient(),
  });
});

healthOpsRouter.post('/containers/:id/restart', async (req, res) => {
  if (req.body?.confirm !== true) {
    res.status(400).json({ error: 'Send { "confirm": true } to restart' });
    return;
  }
  try {
    const result = await restartManagedService(String(req.params.id));
    res.json(result);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

healthOpsRouter.post('/host/reboot', async (req, res) => {
  if (req.body?.confirm !== true) {
    res.status(400).json({ error: 'Send { "confirm": true } to reboot' });
    return;
  }
  try {
    const result = await rebootHomelabHost();
    res.json(result);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
