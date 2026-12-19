import { Router } from 'express';
import { findLanCamera, withMjpegBrowserParams } from '../lib/lanCameras.js';

export const lanCamerasRouter = Router();

async function pipeUpstream(upstreamUrl: string, req: import('express').Request, res: import('express').Response) {
  const controller = new AbortController();
  const onClose = () => controller.abort();
  req.on('close', onClose);

  try {
    const upstream = await fetch(upstreamUrl, { signal: controller.signal });
    if (!upstream.ok || !upstream.body) {
      res.status(upstream.status || 502).json({
        error: (await upstream.text().catch(() => '')) || 'upstream_failed',
      });
      return;
    }

    res.status(200);
    res.setHeader(
      'Content-Type',
      upstream.headers.get('content-type') || 'multipart/x-mixed-replace;boundary=boundarydonotcross'
    );
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Connection', 'close');
    res.setHeader('X-Accel-Buffering', 'no');

    const reader = upstream.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!res.write(Buffer.from(value))) {
        await new Promise<void>((resolve) => res.once('drain', resolve));
      }
    }
    res.end();
  } catch (err) {
    if (!res.headersSent) {
      res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
    } else {
      res.end();
    }
  } finally {
    req.off('close', onClose);
  }
}

lanCamerasRouter.get('/:id/stream', async (req, res) => {
  const cam = findLanCamera(req.params.id);
  if (!cam) {
    res.status(404).json({ error: 'camera_not_found' });
    return;
  }
  await pipeUpstream(withMjpegBrowserParams(cam.streamUrl), req, res);
});

lanCamerasRouter.get('/:id/snapshot', async (req, res) => {
  const cam = findLanCamera(req.params.id);
  if (!cam) {
    res.status(404).json({ error: 'camera_not_found' });
    return;
  }
  const snapshotUrl =
    cam.snapshotUrl ||
    (() => {
      try {
        const u = new URL(cam.streamUrl);
        u.pathname = u.pathname.replace(/\/stream\/?$/, '/snapshot');
        u.search = '';
        return u.toString();
      } catch {
        return cam.streamUrl;
      }
    })();

  const controller = new AbortController();
  const onClose = () => controller.abort();
  req.on('close', onClose);
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const upstream = await fetch(snapshotUrl, {
      signal: controller.signal,
    });
    if (!upstream.ok) {
      res.status(upstream.status).json({ error: await upstream.text() });
      return;
    }
    res.status(200);
    res.setHeader('Content-Type', upstream.headers.get('content-type') || 'image/jpeg');
    res.setHeader('Cache-Control', 'private, max-age=5');
    const buf = Buffer.from(await upstream.arrayBuffer());
    res.send(buf);
  } catch (err) {
    if (!res.headersSent) {
      res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
    }
  } finally {
    clearTimeout(timeout);
    req.off('close', onClose);
  }
});
