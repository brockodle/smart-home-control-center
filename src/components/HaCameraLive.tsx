import { useEffect, useRef, useState } from 'react';
import { HaWsClient, sanitizeNestOfferSdp, sanitizeRingAnswerSdp } from '../lib/haWs';

export type CameraVendor = 'nest' | 'ring' | 'generic';

type Props = {
  entityId: string;
  label: string;
  vendor?: CameraVendor;
};

export function detectCameraVendor(entity: {
  entity_id: string;
  attributes?: { brand?: string; model_name?: string };
}): CameraVendor {
  const brand = String(entity.attributes?.brand || '').toLowerCase();
  const model = String(entity.attributes?.model_name || '').toLowerCase();
  const id = entity.entity_id.toLowerCase();
  // Ring first: HA Ring cams are usually camera.<name>_live_view
  if (brand.includes('ring') || id.endsWith('_live_view')) return 'ring';
  if (
    brand.includes('nest') ||
    brand.includes('google') ||
    model.includes('nest') ||
    model.includes('google')
  ) {
    return 'nest';
  }
  return 'generic';
}

export default function HaCameraLive({ entityId, label, vendor = 'generic' }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [status, setStatus] = useState<'connecting' | 'live' | 'error'>('connecting');
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    let pc: RTCPeerConnection | null = null;
    let client: HaWsClient | null = null;
    let offerCmdId: number | null = null;
    let sessionId: string | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;

    const cleanupSession = () => {
      if (offerCmdId != null) client?.clearEventHandler(offerCmdId);
      offerCmdId = null;
      sessionId = null;
      pc?.close();
      pc = null;
      client?.close();
      client = null;
      const el = videoRef.current;
      if (el) el.srcObject = null;
    };

    const scheduleRetry = (reason: string) => {
      if (cancelled) return;
      setStatus('error');
      setError(reason);
      cleanupSession();
      const delay = Math.min(3000 * Math.max(1, attempt + 1), 15000);
      attempt += 1;
      retryTimer = setTimeout(() => {
        retryTimer = null;
        if (!cancelled) void run();
      }, delay);
    };

    const run = async () => {
      cleanupSession();
      if (cancelled) return;
      setStatus('connecting');
      setError('');
      try {
        client = new HaWsClient();
        await client.connect();
        if (cancelled) return;

        const cfg = (await client.sendCommand('camera/webrtc/get_client_config', {
          entity_id: entityId,
        })) as { configuration?: RTCConfiguration };

        pc = new RTCPeerConnection(cfg?.configuration || undefined);
        pc.addTransceiver('audio', { direction: 'recvonly' });
        pc.addTransceiver('video', { direction: 'recvonly' });
        if (vendor === 'nest') {
          pc.createDataChannel('dataSendChannel');
        }

        pc.onconnectionstatechange = () => {
          if (cancelled || !pc) return;
          if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
            scheduleRetry(`connection ${pc.connectionState}`);
          }
        };

        pc.ontrack = (ev) => {
          const el = videoRef.current;
          if (!el) return;
          if (el.srcObject !== ev.streams[0]) {
            el.srcObject = ev.streams[0] || new MediaStream([ev.track]);
          }
          void el.play().catch(() => undefined);
          if (!cancelled) {
            attempt = 0;
            setStatus('live');
            setError('');
          }
        };

        pc.onicecandidate = (ev) => {
          if (!ev.candidate || !sessionId || !client) return;
          void client.sendCandidate(entityId, sessionId, ev.candidate.toJSON()).catch(() => undefined);
        };

        const offer = await pc.createOffer();
        let offerSdp = offer.sdp || '';
        if (vendor === 'nest') {
          offerSdp = sanitizeNestOfferSdp(offerSdp);
        }
        await pc.setLocalDescription({ type: 'offer', sdp: offerSdp });

        const { id, result } = client.sendOffer(entityId, offerSdp, async (event) => {
          if (!event || cancelled || !pc) return;
          if (event.type === 'session' && event.session_id) {
            sessionId = event.session_id;
            return;
          }
          if (event.type === 'answer' && event.answer) {
            const sdp = sanitizeRingAnswerSdp(event.answer);
            try {
              await pc.setRemoteDescription({ type: 'answer', sdp });
            } catch (err) {
              if (!cancelled) {
                scheduleRetry(err instanceof Error ? err.message : String(err));
              }
            }
            return;
          }
          if (event.type === 'candidate' && event.candidate?.candidate) {
            try {
              await pc.addIceCandidate({
                candidate: event.candidate.candidate,
                sdpMid: event.candidate.sdpMid ?? undefined,
                sdpMLineIndex: event.candidate.sdpMLineIndex ?? undefined,
                usernameFragment: event.candidate.usernameFragment ?? undefined,
              });
            } catch {
              /* ignore late candidates */
            }
            return;
          }
          if (event.type === 'error') {
            if (!cancelled) {
              scheduleRetry(event.message || event.code || 'webrtc_failed');
            }
          }
        });
        offerCmdId = id;
        await result;
      } catch (err) {
        if (!cancelled) {
          scheduleRetry(err instanceof Error ? err.message : String(err));
        }
      }
    };

    void run();

    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
      cleanupSession();
    };
  }, [entityId, vendor]);

  return (
    <div className="cam-live">
      <video ref={videoRef} className="cam-live__video" playsInline autoPlay muted />
      {status !== 'live' ? (
        <div className="cam-live__overlay">
          {status === 'connecting'
            ? `Connecting ${label}…`
            : `${error || 'Live view failed'} — retrying…`}
        </div>
      ) : null}
    </div>
  );
}
