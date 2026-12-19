import { Router } from 'express';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { decoStatus, rebootDeco } from '../lib/deco.js';

const execFileAsync = promisify(execFile);
export const decoRouter = Router();

decoRouter.get('/status', async (_req, res) => {
  res.json(await decoStatus());
});

decoRouter.post('/reboot', async (req, res) => {
  if (req.body?.confirm !== true) {
    res.status(400).json({ error: 'Send { "confirm": true } to reboot' });
    return;
  }
  const result = await rebootDeco();
  res.status(result.ok ? 200 : 502).json(result);
});

decoRouter.post('/speedtest', async (_req, res) => {
  try {
    // Prefer Ookla CLI if installed
    try {
      const { stdout } = await execFileAsync('speedtest', ['--format=json', '--accept-license', '--accept-gdpr'], {
        timeout: 90000,
        maxBuffer: 1024 * 1024,
      });
      const data = JSON.parse(stdout);
      res.json({
        provider: 'ookla',
        downloadMbps: data?.download?.bandwidth ? (data.download.bandwidth * 8) / 1e6 : null,
        uploadMbps: data?.upload?.bandwidth ? (data.upload.bandwidth * 8) / 1e6 : null,
        pingMs: data?.ping?.latency ?? null,
        raw: data,
      });
      return;
    } catch {
      /* fall through */
    }

    const started = Date.now();
    const bytes = 25_000_000;
    const r = await fetch(`https://speed.cloudflare.com/__down?bytes=${bytes}`, {
      signal: AbortSignal.timeout(60000),
    });
    const buf = Buffer.from(await r.arrayBuffer());
    const sec = Math.max(0.001, (Date.now() - started) / 1000);
    const mbps = (buf.length * 8) / sec / 1e6;
    res.json({
      provider: 'cloudflare',
      downloadMbps: Number(mbps.toFixed(1)),
      uploadMbps: null,
      pingMs: null,
      bytes: buf.length,
      seconds: Number(sec.toFixed(2)),
    });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
