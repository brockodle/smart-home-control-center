import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import Loader from '../../components/Loader';
import ScrollJumpPane from '../../components/ScrollJumpPane';
import HaCameraLive, { detectCameraVendor } from '../../components/HaCameraLive';
import MjpegCameraLive from '../../components/MjpegCameraLive';
import ResponsiveImg from '../../components/ResponsiveImg';
import { withAppBase } from '../../lib/appBase';
import { api } from '../../lib/api';
import { useInteractionPause } from '../../lib/interactionPriority';
import { useListDetailStage } from '../../lib/useListDetailStage';
import { useDetailFabDock } from '../../lib/useDetailFabDock';
import { KIOSK_MQ, MOBILE_MQ, useMediaQuery } from '../../lib/useMediaQuery';
import { isUnavailable, type CameraItem, type HaEntity } from './haTypes';

/** Stem used to match camera ↔ accessory entities (battery, events, volume…). */
function cameraStem(entityId: string): string {
  return entityId
    .replace(/^camera\./, '')
    .replace(/_live_view$/, '')
    .replace(/_last_recording$/, '');
}

function relatedToCamera(cameraId: string, otherId: string): boolean {
  const stem = cameraStem(cameraId);
  const other = otherId.replace(/^(sensor|event|binary_sensor|number|switch|siren|camera)\./, '');
  if (other === stem || other.startsWith(`${stem}_`)) return true;
  // Ring: camera.garage_live_view → sensor.garage_battery (stem=garage)
  // Prefer exact first path segment only when stem has no underscore (garage, side).
  if (!stem.includes('_')) {
    return other === stem || other.startsWith(`${stem}_`);
  }
  return false;
}

function parseBatteryPercent(e: HaEntity | undefined): number | null {
  if (!e || isUnavailable(e)) return null;
  const n = Number(e.state);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function formatEventWhen(e: HaEntity): string {
  const raw = e.state !== 'unknown' && e.state !== 'unavailable' ? e.state : e.last_changed || e.last_updated || '';
  if (!raw) return '—';
  const t = Date.parse(raw);
  if (!Number.isFinite(t)) return raw.slice(0, 19);
  return new Date(t).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export default function CamerasTab({ cameras, accessories, onRefresh }: { cameras: CameraItem[]; accessories: HaEntity[]; onRefresh: () => void }) {
  const isMobile = useMediaQuery(MOBILE_MQ) && !useMediaQuery(KIOSK_MQ);
  const [selectedId, setSelectedId] = useState(cameras[0]?.entity_id || '');
  const { contentId, stageGating } = useListDetailStage(selectedId);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [settleGen, setSettleGen] = useState(0);

  useEffect(() => {
    if (!selectedId && cameras[0]) setSelectedId(cameras[0].entity_id);
    if (selectedId && cameras.length && !cameras.some((c) => c.entity_id === selectedId)) {
      setSelectedId(cameras[0]?.entity_id || '');
    }
  }, [cameras, selectedId]);

  useEffect(() => {
    setDrawerOpen(false);
  }, [selectedId]);

  useEffect(() => {
    if (!contentId || contentId !== selectedId) return;
    setSettleGen((g) => g + 1);
  }, [contentId, selectedId]);

  useInteractionPause(Boolean(selectedId && selectedId !== contentId));

  const detailFabDock = useDetailFabDock({
    enabled: isMobile,
    open: drawerOpen,
    selectedId,
    settleGen,
    rowAttr: 'data-cam-id',
  });

  const related = useMemo(() => {
    if (!contentId) return [] as HaEntity[];
    return accessories.filter((e) => relatedToCamera(contentId, e.entity_id));
  }, [accessories, contentId]);

  const selectedCam = cameras.find((c) => c.entity_id === contentId);
  const railCam = cameras.find((c) => c.entity_id === selectedId);
  const isMjpeg = selectedCam?.kind === 'mjpeg';
  const vendor = selectedCam && !isMjpeg ? detectCameraVendor(selectedCam) : 'generic';

  const events = related.filter((e) => e.domain === 'event' || e.entity_id.includes('last_activity'));
  const volume = related.find((e) => e.domain === 'number' && e.entity_id.includes('volume'));
  const motionSwitch = related.find((e) => e.domain === 'switch' && e.entity_id.includes('motion'));
  const siren = related.find((e) => e.domain === 'siren');
  const lastRecording = related.find((e) => e.domain === 'camera' && e.entity_id.includes('last_recording'));

  const label = (c: CameraItem) => c.name || c.entity_id.replace(/^camera\./, '').replace(/_/g, ' ');
  const vendorLabel = (cam: CameraItem | undefined) => {
    if (!cam) return 'Camera';
    if (cam.kind === 'mjpeg') return 'µStreamer';
    const v = detectCameraVendor(cam);
    return v === 'nest' ? 'Google Nest' : v === 'ring' ? 'Ring' : 'Camera';
  };

  /** Battery badge only for Google Nest cams (Ring garage/side are mains-powered). */
  const batteryFor = (cam: CameraItem): number | null => {
    if (cam.kind === 'mjpeg' || detectCameraVendor(cam) !== 'nest') return null;
    const bats = accessories.filter(
      (e) =>
        e.domain === 'sensor' &&
        relatedToCamera(cam.entity_id, e.entity_id) &&
        (e.entity_id.includes('battery') || e.attributes?.device_class === 'battery')
    );
    return parseBatteryPercent(bats[0]);
  };

  const callService = async (domain: string, service: string, body: Record<string, unknown>) => {
    setBusy(true);
    try {
      await api(`/api/ha/services/${domain}/${service}`, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      onRefresh();
    } finally {
      setBusy(false);
    }
  };

  if (!cameras.length) {
    return <p className="muted">No cameras discovered from Home Assistant.</p>;
  }

  const drawer = (
    <>
      <button
        type="button"
        className={[
          'detail-fab',
          'cam-detail-fab',
          drawerOpen ? 'detail-fab--open cam-detail-fab--open' : 'cam-detail-fab--docked',
          detailFabDock.phaseClass,
        ]
          .filter(Boolean)
          .join(' ')}
        style={drawerOpen ? undefined : detailFabDock.style}
        aria-label={drawerOpen ? 'Close camera controls' : 'Open camera controls'}
        aria-expanded={drawerOpen}
        disabled={!contentId}
        onClick={() => setDrawerOpen((o) => !o)}
      >
        <span className="detail-fab__chevron cam-detail-fab__chevron" aria-hidden />
      </button>
      <aside
        className={`cam-drawer${drawerOpen ? ' cam-drawer--open' : ''}`}
        aria-hidden={!drawerOpen}
      >
        <div className="cam-drawer__inner">
          <ScrollJumpPane className="scroll-jump--fill">
          <h3 className="cam-drawer__title">{contentId && selectedCam ? label(selectedCam) : 'Camera'} controls</h3>
          <p className="muted cam-drawer__vendor">{vendorLabel(selectedCam)}</p>

          <section className="cam-drawer__section">
            <h4>Events / history</h4>
            {isMjpeg ? (
              <p className="muted">Direct stream — no Home Assistant event history.</p>
            ) : events.length ? (
              <ul className="cam-drawer__events">
                {events.map((e) => (
                  <li key={e.entity_id}>
                    <strong>{e.name}</strong>
                    <span className="muted">{formatEventWhen(e)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted">No recent events from Home Assistant.</p>
            )}
            {lastRecording ? (
              <div className="cam-drawer__recording">
                <div className="muted">Last recording</div>
                <ResponsiveImg
                  className="cam-drawer__snap"
                  src={withAppBase(`/api/ha/camera/${encodeURIComponent(lastRecording.entity_id)}/snapshot`)}
                  preset="cameraSnap"
                  alt=""
                />
              </div>
            ) : null}
          </section>

          <section className="cam-drawer__section">
            <h4>Controls</h4>
            {isMjpeg ? (
              <p className="muted">No extra controls for this camera.</p>
            ) : !volume && !motionSwitch && !siren ? (
              <p className="muted">
                {vendor === 'nest'
                  ? 'Google Nest exposes motion/chime events in HA (no mic/volume entities).'
                  : vendor === 'ring'
                    ? 'No extra Ring controls found for this camera.'
                    : 'No extra controls for this camera.'}
              </p>
            ) : null}
            {volume ? (
              <div className="cam-drawer__control">
                <span>Volume {Math.round(Number(volume.state) || 0)}</span>
                <input
                  type="range"
                  min={Number(volume.attributes?.min ?? 0)}
                  max={Number(volume.attributes?.max ?? 11)}
                  step={Number(volume.attributes?.step ?? 1)}
                  value={Number(volume.state) || 0}
                  disabled={busy}
                  onChange={(ev) =>
                    callService('number', 'set_value', {
                      entity_id: volume.entity_id,
                      value: Number(ev.target.value),
                    })
                  }
                />
              </div>
            ) : null}
            {motionSwitch ? (
              <button
                type="button"
                className={`entity-btn ${motionSwitch.state === 'on' ? 'entity-btn--on' : ''}`}
                disabled={busy}
                onClick={() => callService('switch', 'toggle', { entity_id: motionSwitch.entity_id })}
              >
                <strong>Motion detection</strong>
                <div className="muted">{motionSwitch.state}</div>
              </button>
            ) : null}
            {siren ? (
              <button
                type="button"
                className={`entity-btn ${siren.state === 'on' ? 'entity-btn--on' : ''}`}
                disabled={busy}
                onClick={() =>
                  callService('siren', siren.state === 'on' ? 'turn_off' : 'turn_on', {
                    entity_id: siren.entity_id,
                  })
                }
              >
                <strong>Siren</strong>
                <div className="muted">{siren.state}</div>
              </button>
            ) : null}
          </section>
          </ScrollJumpPane>
        </div>
      </aside>
    </>
  );

  return (
    <>
      <div className="cam-layout">
        <aside className="cam-rail">
          <ScrollJumpPane className="scroll-jump--fill">
          {cameras.map((c) => {
            const pct = batteryFor(c);
            return (
              <button
                key={c.entity_id}
                type="button"
                data-cam-id={c.entity_id}
                className={`cam-rail__item ${selectedId === c.entity_id ? 'cam-rail__item--active' : ''}${
                  isUnavailable(c) ? ' cam-rail__item--unavailable' : ''
                }`}
                onClick={() => setSelectedId(c.entity_id)}
              >
                <span className="cam-rail__row">
                  <span
                    className={`dot ${
                      !isUnavailable(c) && (c.state === 'idle' || c.state === 'streaming' || c.state === 'recording')
                        ? 'dot--ok'
                        : 'dot--warn'
                    }`}
                  />
                  <span className="cam-rail__name">{label(c)}</span>
                  {pct != null ? (
                    <span className="cam-rail__batt" title={`Battery ${pct}%`}>
                      <span className="cam-rail__batt-fill" style={{ width: `${pct}%` }} />
                      <span className="cam-rail__batt-label">{pct}%</span>
                    </span>
                  ) : null}
                </span>
                {isUnavailable(c) ? <span className="muted"> · {c.state}</span> : null}
              </button>
            );
          })}
          </ScrollJumpPane>
        </aside>

        <div className="cam-stage">
          <div className="cam-stage__frame">
            {stageGating ? <Loader overlay label="Loading camera…" /> : null}
            {contentId && selectedCam ? (
              selectedCam.kind === 'mjpeg' && selectedCam.lanId ? (
                <MjpegCameraLive
                  key={contentId}
                  cameraId={selectedCam.lanId}
                  label={label(selectedCam)}
                />
              ) : (
                <HaCameraLive
                  key={contentId}
                  entityId={contentId}
                  label={label(selectedCam)}
                  vendor={vendor}
                />
              )
            ) : null}
          </div>
          <div className="cam-stage__label">
            {(() => {
              const shown = railCam || selectedCam;
              if (!shown) return '';
              const tag =
                shown.kind === 'mjpeg'
                  ? ' · µStreamer'
                  : detectCameraVendor(shown) === 'nest'
                    ? ' · Google'
                    : detectCameraVendor(shown) === 'ring'
                      ? ' · Ring'
                      : '';
              return `${label(shown)} · LIVE${tag}`;
            })()}
          </div>
        </div>
      </div>
      {createPortal(drawer, document.body)}
    </>
  );
}
