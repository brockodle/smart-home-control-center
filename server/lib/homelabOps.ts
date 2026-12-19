import { invalidateHomelabCache, runOnHomelab } from './homelab.js';
import { readHomelabManagedServices } from './servicesConfig.js';
import { startMaintenanceWindow } from './maintenanceWindow.js';

function findManagedService(idOrContainer: string) {
  const key = idOrContainer.trim().toLowerCase();
  return readHomelabManagedServices().find(
    (s) => s.id.toLowerCase() === key || s.container.toLowerCase() === key
  );
}

/** Validate restart command is allowlisted docker restart only. */
function assertSafeRestartCommand(cmd: string, container: string): string {
  const expected = `docker restart ${container}`;
  if (cmd.trim() !== expected) {
    throw new Error(`Unsafe restart command for ${container}`);
  }
  return expected;
}

export async function restartManagedService(idOrContainer: string) {
  const svc = findManagedService(idOrContainer);
  if (!svc) {
    throw new Error(`Service "${idOrContainer}" is not in the homelab allowlist`);
  }
  const cmd = assertSafeRestartCommand(svc.restart, svc.container);
  startMaintenanceWindow({
    kind: 'container',
    target: svc.container,
    label: svc.label,
  });
  invalidateHomelabCache();
  const out = await runOnHomelab(cmd);
  return { ok: true, service: svc, output: out.trim() };
}

export async function rebootHomelabHost() {
  startMaintenanceWindow({
    kind: 'host',
    target: 'host',
    label: 'NAS',
  });
  invalidateHomelabCache();
  try {
    const out = await runOnHomelab(
      'sudo -n /sbin/shutdown -r +1 "touchscreen-home reboot" 2>&1 || sudo -n shutdown -r +1 "touchscreen-home reboot" 2>&1'
    );
    return {
      ok: true,
      message: 'Host reboot scheduled in 1 minute',
      output: out.trim(),
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/password|sudo/i.test(msg)) {
      throw new Error(
        'NAS reboot requires passwordless sudo for shutdown. Run scripts/setup-nas-reboot-sudo.sh on the NAS.'
      );
    }
    throw err;
  }
}

export function listManagedServicesCatalog() {
  return readHomelabManagedServices();
}
