import { Router } from 'express';
import {
  listAutomationAreas,
  listAutomationPresets,
  runAutomationPreset,
} from '../lib/automationCatalog.js';

export const automationsRouter = Router();

automationsRouter.get('/', async (_req, res) => {
  try {
    const [presets, areas] = await Promise.all([
      listAutomationPresets(),
      listAutomationAreas(),
    ]);
    res.json({ presets, areas });
  } catch (err) {
    console.error('Automation list error:', err);
    res.status(502).json({ error: 'Failed to load automations' });
  }
});

automationsRouter.post('/:id/run', async (req, res) => {
  try {
    const areaId = typeof req.body?.areaId === 'string' ? req.body.areaId : undefined;
    const result = await runAutomationPreset(String(req.params.id), { areaId });
    res.json(result);
  } catch (err) {
    console.error('Automation run error:', err);
    res.status(502).json({ applied: false, reason: err instanceof Error ? err.message : String(err) });
  }
});
