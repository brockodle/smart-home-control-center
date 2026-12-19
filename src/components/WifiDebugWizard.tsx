import { useCallback, useEffect, useRef, useState } from 'react';
import Button from './Button';
import WizardModal from './WizardModal';
import { api } from '../lib/api';

export type WifiDebugPublic = {
  host: string;
  port: number;
  pairingHost: string;
  pairingPort: number | null;
  pairingCodeSet: boolean;
  updatedAt: string | null;
};

export type WifiDebugDevice = {
  id: string;
  name: string;
  host: string;
  port: number;
  wifiDebug?: WifiDebugPublic;
};

type Draft = {
  host: string;
  port: string;
  pairingHost: string;
  pairingPort: string;
  pairingCode: string;
};

type Props = {
  device: WifiDebugDevice;
  onClose: () => void;
  onApplied?: (next: {
    host: string;
    port: number;
    wifiDebug: WifiDebugPublic;
  }) => void;
};

const STEPS = 4;

function draftFromDevice(device: WifiDebugDevice): Draft {
  const wd = device.wifiDebug;
  return {
    host: wd?.host || device.host || '',
    port: String(wd?.port ?? device.port ?? ''),
    pairingHost: wd?.pairingHost || wd?.host || device.host || '',
    pairingPort: wd?.pairingPort != null ? String(wd.pairingPort) : '',
    pairingCode: '',
  };
}

function isClientLanHost(host: string): boolean {
  const h = host.trim();
  if (!h || /[;&|`$<>\\]/.test(h)) return false;
  if (h === 'localhost') return true;
  if (/^(\d{1,3}\.){3}\d{1,3}$/.test(h)) {
    const parts = h.split('.').map(Number);
    if (parts.some((n) => n > 255)) return false;
    const [a, b] = parts;
    if (a === 10) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 127) return true;
    return false;
  }
  return /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/.test(
    h
  );
}

function parseClientPort(raw: string): number | null {
  const n = Number(String(raw || '').trim());
  if (!Number.isInteger(n) || n < 1 || n > 65535) return null;
  return n;
}

function isClientPairingCode(code: string): boolean {
  return /^\d{4,8}$/.test(code.trim());
}

function oskIsOpen(): boolean {
  return typeof document !== 'undefined' && document.documentElement.classList.contains('osk-open');
}

export default function WifiDebugWizard({ device, onClose, onApplied }: Props) {
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [draft, setDraft] = useState<Draft>(() => draftFromDevice(device));
  const [wifiDebug, setWifiDebug] = useState<WifiDebugPublic | undefined>(device.wifiDebug);
  const [discoverHint, setDiscoverHint] = useState('Waiting for pairing mDNS…');
  /** Once the user types pairing IP/port, mDNS must not touch those inputs. */
  const pairingDirtyRef = useRef(false);
  const pairingPortInputRef = useRef<HTMLInputElement | null>(null);
  const onAppliedRef = useRef(onApplied);
  onAppliedRef.current = onApplied;

  const patch = (p: Partial<Draft>) => setDraft((d) => ({ ...d, ...p }));

  const markPairingDirty = () => {
    pairingDirtyRef.current = true;
  };

  const applyPairingFromWifiDebug = useCallback((wd: WifiDebugPublic) => {
    setDraft((d) => ({
      ...d,
      pairingHost: wd.pairingHost || wd.host || d.pairingHost,
      pairingPort: wd.pairingPort != null ? String(wd.pairingPort) : d.pairingPort,
    }));
  }, []);

  const notifyApplied = useCallback((wd: WifiDebugPublic) => {
    onAppliedRef.current?.({ host: wd.host, port: wd.port, wifiDebug: wd });
  }, []);

  const applyWifiDebug = useCallback(
    (wd: WifiDebugPublic, opts?: { fillPairing?: boolean }) => {
      setWifiDebug(wd);
      setDraft((d) => ({
        ...d,
        host: wd.host || d.host,
        port: String(wd.port ?? d.port),
        ...(opts?.fillPairing
          ? {
              pairingHost: wd.pairingHost || wd.host || d.pairingHost,
              pairingPort: wd.pairingPort != null ? String(wd.pairingPort) : d.pairingPort,
            }
          : null),
      }));
      notifyApplied(wd);
    },
    [notifyApplied]
  );

  const refreshWifiDebug = useCallback(
    async (opts?: { fillPairing?: boolean }) => {
      const r = await api<{ wifiDebug?: WifiDebugPublic }>(
        `/api/android-tv/devices/${encodeURIComponent(device.id)}/wifi-debug`
      );
      if (!r.wifiDebug) return undefined;
      applyWifiDebug(r.wifiDebug, { fillPairing: opts?.fillPairing });
      return r.wifiDebug;
    },
    [applyWifiDebug, device.id]
  );

  const useDiscoveredPairing = () => {
    pairingDirtyRef.current = false;
    void refreshWifiDebug({ fillPairing: true }).then((wd) => {
      if (wd?.pairingPort != null) {
        setDiscoverHint(`Found pairing ${wd.pairingHost}:${wd.pairingPort}`);
      } else {
        setDiscoverHint('Waiting for pairing mDNS… open Pair with pairing code on the TV.');
      }
      window.requestAnimationFrame(() => {
        pairingPortInputRef.current?.focus();
        pairingPortInputRef.current?.select();
      });
    });
  };

  // Step 1: soft auto-fill only — never overwrite dirty or in-progress OSK edits.
  useEffect(() => {
    if (step !== 1) return;
    let cancelled = false;
    const tick = async () => {
      try {
        const r = await api<{ wifiDebug?: WifiDebugPublic }>(
          `/api/android-tv/devices/${encodeURIComponent(device.id)}/wifi-debug`
        );
        if (cancelled || !r.wifiDebug) return;
        const wd = r.wifiDebug;
        setWifiDebug(wd);
        if (!pairingDirtyRef.current && !oskIsOpen()) {
          applyPairingFromWifiDebug(wd);
        }
        if (wd.pairingPort != null) {
          setDiscoverHint(
            pairingDirtyRef.current
              ? `Discovered ${wd.pairingHost}:${wd.pairingPort} (your edits kept)`
              : `Found pairing ${wd.pairingHost}:${wd.pairingPort}`
          );
        } else {
          setDiscoverHint('Waiting for pairing mDNS… open Pair with pairing code on the TV.');
        }
      } catch {
        if (!cancelled) setDiscoverHint('Could not refresh wifi-debug — check Pi LAN.');
      }
    };
    void tick();
    const id = window.setInterval(() => void tick(), 4000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [step, device.id, applyPairingFromWifiDebug]);

  const saveDraft = async () => {
    if (!isClientLanHost(draft.host)) throw new Error('Enter a valid connect IP / hostname');
    if (parseClientPort(draft.port) == null) throw new Error('Enter a valid connect port (1–65535)');
    if (draft.pairingHost.trim() && !isClientLanHost(draft.pairingHost)) {
      throw new Error('Enter a valid pairing IP / hostname');
    }
    if (draft.pairingPort.trim() && parseClientPort(draft.pairingPort) == null) {
      throw new Error('Enter a valid pairing port (1–65535)');
    }
    if (draft.pairingCode.trim() && !isClientPairingCode(draft.pairingCode)) {
      throw new Error('Pairing code must be 4–8 digits');
    }
    const body: Record<string, unknown> = {
      host: draft.host.trim(),
      port: Number(draft.port),
      pairingHost: draft.pairingHost.trim() || draft.host.trim(),
      pairingPort: draft.pairingPort.trim() ? Number(draft.pairingPort) : null,
    };
    if (draft.pairingCode.trim()) body.pairingCode = draft.pairingCode.trim();
    const r = await api<{ wifiDebug?: WifiDebugPublic }>(
      `/api/android-tv/devices/${encodeURIComponent(device.id)}/wifi-debug`,
      { method: 'PUT', body: JSON.stringify(body) }
    );
    if (r.wifiDebug) applyWifiDebug(r.wifiDebug);
  };

  const testConnect = async () => {
    const r = await api<{ state?: string }>(
      `/api/android-tv/devices/${encodeURIComponent(device.id)}/connect`,
      { method: 'POST' }
    );
    setStatus(`Connected (${r.state || 'device'})`);
    await refreshWifiDebug();
  };

  const pairAndVerify = async () => {
    const pairingHost = draft.pairingHost.trim() || draft.host.trim();
    if (!isClientLanHost(pairingHost)) throw new Error('Enter a valid pairing IP / hostname');
    const portNum = parseClientPort(draft.pairingPort);
    if (portNum == null) throw new Error('Enter the pairing port from the TV');
    const code = draft.pairingCode.trim();
    if (!code && !wifiDebug?.pairingCodeSet) throw new Error('Enter the pairing code from the TV');
    if (code && !isClientPairingCode(code)) throw new Error('Pairing code must be 4–8 digits');

    const body: Record<string, unknown> = {
      pairingHost,
      pairingPort: portNum,
    };
    if (code) body.pairingCode = code;

    const r = await api<{ message?: string; wifiDebug?: WifiDebugPublic }>(
      `/api/android-tv/devices/${encodeURIComponent(device.id)}/wifi-debug/pair`,
      { method: 'POST', body: JSON.stringify(body) }
    );
    if (r.wifiDebug) applyWifiDebug(r.wifiDebug);
    setStatus(r.message || 'Paired');
    await testConnect();
  };

  const canNext = (): boolean => {
    if (step === 0) return Boolean(draft.host.trim() && draft.port.trim());
    if (step === 1) return parseClientPort(draft.pairingPort) != null;
    if (step === 2) return Boolean(draft.pairingCode.trim() || wifiDebug?.pairingCodeSet);
    return parseClientPort(draft.pairingPort) != null;
  };

  const onNext = async () => {
    setError('');
    setBusy(true);
    try {
      if (step === 0) {
        await saveDraft();
        try {
          await testConnect();
        } catch (err) {
          setStatus(err instanceof Error ? err.message : String(err));
        }
        setStep(1);
        return;
      }
      if (step === 1) {
        await saveDraft();
        setStep(2);
        return;
      }
      if (step === 2) {
        setStep(3);
        return;
      }
      if (step === 3) {
        await pairAndVerify();
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const nextLabel =
    step === 0 ? 'Save & test' : step === 1 ? 'Next' : step === 2 ? 'Next' : 'Pair & verify';

  const pairingFields = (opts: { showReset: boolean; autofocusPort?: boolean }) => (
    <>
      <div className="health-wifi-debug__grid">
        <label className="health-wifi-debug__field">
          <span>Pairing IP</span>
          <input
            className="cork-input cork-input--compact"
            value={draft.pairingHost}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => {
              markPairingDirty();
              patch({ pairingHost: e.target.value });
            }}
          />
        </label>
        <label className="health-wifi-debug__field">
          <span>Pairing port</span>
          <input
            ref={opts.autofocusPort ? pairingPortInputRef : undefined}
            className="cork-input cork-input--compact"
            value={draft.pairingPort}
            inputMode="numeric"
            autoComplete="off"
            onChange={(e) => {
              markPairingDirty();
              patch({ pairingPort: e.target.value });
            }}
          />
        </label>
      </div>
      {opts.showReset ? (
        <div className="row" style={{ marginTop: 8, gap: 8, flexWrap: 'wrap' }}>
          <Button size="small" disabled={busy} onClick={useDiscoveredPairing}>
            Use discovered
          </Button>
        </div>
      ) : null}
    </>
  );

  return (
    <WizardModal
      title={`Wi-Fi debug · ${device.name}`}
      step={step}
      stepCount={STEPS}
      onClose={onClose}
      onBack={step > 0 ? () => { setError(''); setStep((s) => s - 1); } : undefined}
      onNext={() => void onNext()}
      nextLabel={nextLabel}
      nextDisabled={!canNext() || busy}
      busy={busy}
    >
      {error ? <p className="error">{error}</p> : null}
      {status && !error ? <p className="muted">{status}</p> : null}

      {step === 0 ? (
        <div className="health-wifi-debug">
          <p className="muted health-wifi-debug__hint">
            Confirm connect IP/port. Syno mDNS + Test Connection keep these warm; we pin to 5555
            after a successful connect until the TV reboots.
          </p>
          <div className="health-wifi-debug__grid">
            <label className="health-wifi-debug__field">
              <span>Connect IP</span>
              <input
                className="cork-input cork-input--compact"
                value={draft.host}
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => patch({ host: e.target.value })}
              />
            </label>
            <label className="health-wifi-debug__field">
              <span>Connect port</span>
              <input
                className="cork-input cork-input--compact"
                value={draft.port}
                inputMode="numeric"
                autoComplete="off"
                onChange={(e) => patch({ port: e.target.value })}
              />
            </label>
          </div>
          <div className="row" style={{ marginTop: 8 }}>
            <Button
              size="small"
              disabled={busy}
              onClick={() => {
                void (async () => {
                  setBusy(true);
                  setError('');
                  try {
                    await refreshWifiDebug();
                    setStatus('Refreshed from Pi overlay');
                  } catch (err) {
                    setError(err instanceof Error ? err.message : String(err));
                  } finally {
                    setBusy(false);
                  }
                })();
              }}
            >
              Refresh
            </Button>
          </div>
        </div>
      ) : null}

      {step === 1 ? (
        <div className="health-wifi-debug">
          <p className="muted health-wifi-debug__hint">
            On the TV open <strong>Wireless debugging → Pair device with pairing code</strong>.
            Fields auto-fill from mDNS until you edit them — then your values stick.
          </p>
          <p className="status-card__meta">{discoverHint}</p>
          {pairingFields({ showReset: true, autofocusPort: true })}
        </div>
      ) : null}

      {step === 2 ? (
        <div className="health-wifi-debug">
          <p className="muted health-wifi-debug__hint">
            Enter the 6-digit code shown on the TV. It is stored only on the Pi and cleared after a
            successful pair.
          </p>
          <p className="status-card__meta">
            Pairing endpoint {draft.pairingHost.trim() || '—'}:{draft.pairingPort.trim() || '—'}
          </p>
          <label className="health-wifi-debug__field health-wifi-debug__field--wide">
            <span>Pairing code</span>
            <input
              className="cork-input cork-input--compact"
              type="password"
              value={draft.pairingCode}
              placeholder={
                wifiDebug?.pairingCodeSet ? 'Saved — enter new code to replace' : 'From TV'
              }
              autoComplete="off"
              onChange={(e) => patch({ pairingCode: e.target.value })}
            />
          </label>
        </div>
      ) : null}

      {step === 3 ? (
        <div className="health-wifi-debug">
          <p className="muted health-wifi-debug__hint">
            Confirm pairing endpoint, then Pair & verify (pin connect to 5555 when possible).
          </p>
          <p className="muted health-wifi-debug__hint">
            If ADB reports a protocol fault, reopen <strong>Pair with pairing code</strong> on the
            TV and update the port below (ports change every time).
          </p>
          {pairingFields({ showReset: true, autofocusPort: false })}
          <ul className="muted" style={{ margin: '8px 0 0', paddingLeft: '1.2rem' }}>
            <li>
              Connect {draft.host}:{draft.port}
            </li>
            <li>
              Code{' '}
              {draft.pairingCode.trim()
                ? 'entered'
                : wifiDebug?.pairingCodeSet
                  ? 'saved on Pi'
                  : 'missing'}
            </li>
          </ul>
        </div>
      ) : null}
    </WizardModal>
  );
}
