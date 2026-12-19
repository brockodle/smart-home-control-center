import { useEffect, useState } from 'react';
import { withAppBase } from '../lib/appBase';

type Props = {
  cameraId: string;
  label: string;
};

/**
 * µStreamer / mjpg-streamer style live view via same-origin MJPEG proxy.
 * Prefer <img> multipart streams — WebRTC is HA-only in this app.
 *
 * Multipart responses often never fire a terminal onLoad, so we clear the
 * connecting overlay after the first decode opportunity or a short settle.
 */
export default function MjpegCameraLive({ cameraId, label }: Props) {
  const [status, setStatus] = useState<'connecting' | 'live' | 'error'>('connecting');
  const [nonce, setNonce] = useState(0);

  const src = withAppBase(`/api/lan-cameras/${encodeURIComponent(cameraId)}/stream?n=${nonce}`);

  useEffect(() => {
    setStatus('connecting');
    // Multipart MJPEG may never emit load; assume live once bytes should have arrived.
    const settle = setTimeout(() => {
      setStatus((s) => (s === 'connecting' ? 'live' : s));
    }, 1200);
    return () => clearTimeout(settle);
  }, [cameraId, nonce]);

  useEffect(() => {
    if (status !== 'error') return;
    const t = setTimeout(() => setNonce((n) => n + 1), 4000);
    return () => clearTimeout(t);
  }, [status, nonce]);

  return (
    <div className="cam-live">
      <img
        key={src}
        className="cam-live__video"
        src={src}
        alt={`${label} live`}
        onLoad={() => setStatus('live')}
        onError={() => setStatus('error')}
      />
      {status !== 'live' ? (
        <div className="cam-live__overlay">
          {status === 'connecting' ? `Connecting ${label}…` : `Live view failed — retrying…`}
        </div>
      ) : null}
    </div>
  );
}
