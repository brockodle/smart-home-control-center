import { useRef, useState } from 'react';
import Button from './Button';
import {
  resetHubWallpaper,
  uploadHubWallpaper,
  useHubWindowWallpaper,
} from '../lib/hubWindowWallpaper';
import { withAppBase } from '../lib/appBase';

function previewUrl(url: string): string {
  if (!url) return withAppBase('/hub-window-default.jpg');
  if (url.startsWith('http') || url.startsWith('blob:')) return url;
  const path = url.startsWith('/') ? url : `/${url}`;
  // Settings thumb — same optimize pipeline, smaller width.
  const withW = path.includes('/api/hub-wallpaper/image')
    ? `${path}${path.includes('?') ? '&' : '?'}w=480`
    : path;
  return withAppBase(withW);
}

export default function HubWindowWallpaperControl() {
  const meta = useHubWindowWallpaper();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const shown = previewUrl(meta.url);

  const onPick = async (file: File | null) => {
    if (!file) return;
    setError('');
    setBusy(true);
    try {
      await uploadHubWallpaper(file);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  const onReset = async () => {
    setError('');
    setBusy(true);
    try {
      await resetHubWallpaper();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Reset failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="status-card">
      <div className="status-card__name">Hub window view</div>
      <div className="status-card__meta">
        {meta.isDefault
          ? 'Default forest scene — weather FX paints on the glass'
          : 'Custom photo for this account'}
      </div>
      <div
        className="hub-window-wallpaper__preview"
        style={{ backgroundImage: `url("${shown}")` }}
        aria-hidden
      />
      <input
        ref={inputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/gif"
        hidden
        onChange={(e) => void onPick(e.target.files?.[0] ?? null)}
      />
      <div className="row status-card__actions" role="group" aria-label="Hub window wallpaper">
        <Button size="small" disabled={busy} onClick={() => inputRef.current?.click()}>
          {busy ? '…' : 'Upload'}
        </Button>
        <Button size="small" disabled={busy || meta.isDefault} onClick={() => void onReset()}>
          Reset default
        </Button>
      </div>
      {error ? <p className="error status-card__meta">{error}</p> : null}
    </div>
  );
}
