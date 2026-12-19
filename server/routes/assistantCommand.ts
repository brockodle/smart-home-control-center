import { Router } from 'express';
import { runAssistantCommand } from '../lib/assistantCommandService.js';

export const assistantCommandRouter = Router();

assistantCommandRouter.post('/', async (req, res) => {
  const result = await runAssistantCommand({
    destination: req.body?.destination,
    command: req.body?.command,
  });
  if (!result.ok) {
    res.status(result.status).json({
      ok: false,
      code: result.code,
      error: result.error,
      destination: result.destination,
    });
    return;
  }
  res.status(200).json({
    ok: true,
    code: result.code,
    destination: result.destination,
  });
});
