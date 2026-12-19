import { execFile } from 'node:child_process';
import os from 'node:os';
import { promisify } from 'node:util';
import { config } from '../config.js';

const execFileAsync = promisify(execFile);

type CacheEntry<T> = { at: number; data: T };
const cache = new Map<string, CacheEntry<unknown>>();
const CACHE_MS = 8000;

export function invalidateHomelabCache() {
  cache.clear();
}

/** When the app runs on the NAS itself, skip SSH and run docker/host probes locally. */
function isLocalHomelab(): boolean {
  const h = (config.homelab.sshHost || '').trim().toLowerCase();
  return !h || h === 'local' || h === 'localhost' || h === '127.0.0.1';
}

function homelabLabel(): string {
  if (isLocalHomelab()) return os.hostname() || 'local';
  return config.homelab.sshHost;
}

export async function runOnHomelab(command: string): Promise<string> {
  if (isLocalHomelab()) {
    const { stdout } = await execFileAsync('bash', ['-lc', command], {
      timeout: 20000,
      maxBuffer: 2 * 1024 * 1024,
    });
    return stdout;
  }
  const args = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8'];
  const identity = (config.homelab.sshIdentity || '').trim();
  if (identity) {
    args.push('-i', identity, '-o', 'IdentitiesOnly=yes');
  }
  args.push(config.homelab.sshHost, command);
  const { stdout } = await execFileAsync('ssh', args, {
    timeout: 20000,
    maxBuffer: 2 * 1024 * 1024,
  });
  return stdout;
}

function getCached<T>(key: string): T | null {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_MS) {
    cache.delete(key);
    return null;
  }
  return hit.data as T;
}

function setCached<T>(key: string, data: T) {
  cache.set(key, { at: Date.now(), data });
}

function parseCpuPercent(raw: string): number {
  const n = Number(String(raw || '0').replace(/%/g, '').trim());
  return Number.isFinite(n) ? n : 0;
}

export async function getHostHealth() {
  const cached = getCached<ReturnType<typeof Object>>('host');
  if (cached) return cached;

  // Sample /proc/stat twice (~1s). Include all jiffies — omitting iowait/irq/softirq
  // from the denominator falsely reports ~50%+ CPU during disk waits (idle barely moves).
  // Gauge = compute busy only (excludes idle + iowait) so Media I/O is not "CPU capacity".
  const script = [
    'echo CPU=$(grep -c ^processor /proc/cpuinfo)',
    "echo LOAD=$(cut -d' ' -f1-3 /proc/loadavg)",
    "echo MEM=$(free -m | awk '/Mem:/{printf \"%s %s %.1f\", $2,$3,($3/$2)*100}')",
    "echo DISK=$(df -PB1 / | awk 'NR==2{printf \"%s %s %.1f\", $2,$3,($3/$2)*100}')",
    "echo UPTIME=$(cut -d. -f1 /proc/uptime)",
    "read -r _ u1 n1 s1 i1 w1 q1 soft1 st1 _ < /proc/stat",
    'sleep 1',
    "read -r _ u2 n2 s2 i2 w2 q2 soft2 st2 _ < /proc/stat",
    't1=$((u1+n1+s1+i1+w1+q1+soft1+st1)); t2=$((u2+n2+s2+i2+w2+q2+soft2+st2))',
    'dt=$((t2-t1)); didle=$(( (i2+w2)-(i1+w1) ))',
    'if [ "$dt" -gt 0 ]; then echo CPUPCT=$(awk -v dt="$dt" -v di="$didle" \'BEGIN{printf "%.1f", (1-di/dt)*100}\'); else echo CPUPCT=0; fi',
  ].join('; ');

  const out = await runOnHomelab(script);
  const map: Record<string, string> = {};
  for (const line of out.split('\n')) {
    const i = line.indexOf('=');
    if (i > 0) map[line.slice(0, i)] = line.slice(i + 1).trim();
  }

  const [memTotal, memUsed, memPct] = (map.MEM || '').split(/\s+/);
  const [diskTotal, diskUsed, diskPct] = (map.DISK || '').split(/\s+/);

  const data = {
    host: homelabLabel(),
    cpus: Number(map.CPU || 0),
    cpuPercent: Number(map.CPUPCT || 0),
    load: (map.LOAD || '').split(/\s+/).map(Number),
    memory: {
      totalMb: Number(memTotal || 0),
      usedMb: Number(memUsed || 0),
      usedPercent: Number(memPct || 0),
    },
    disk: {
      totalBytes: Number(diskTotal || 0),
      usedBytes: Number(diskUsed || 0),
      usedPercent: Number(diskPct || 0),
    },
    uptimeSec: Number(map.UPTIME || 0),
  };
  setCached('host', data);
  return data;
}

export type ContainerHealthRow = {
  name: string;
  cpu: string;
  cpuRaw: string;
  memUsage: string;
  memPercent: string;
  netIO: string;
  blockIO: string;
  status: string;
};

export type ContainerHealthResult = {
  containers: ContainerHealthRow[];
  count: number;
  hostCpus: number;
};

export async function getContainerHealth(): Promise<ContainerHealthResult> {
  const cached = getCached<ContainerHealthResult>('containers');
  if (cached) return cached;

  const [statsOut, psOut, host] = await Promise.all([
    runOnHomelab("docker stats --no-stream --format '{{json .}}'"),
    runOnHomelab("docker ps -a --format '{{json .}}'"),
    getHostHealth().catch(() => ({ cpus: 0 })),
  ]);

  const cores = Math.max(1, Number((host as { cpus?: number }).cpus || 1));

  const stats = statsOut
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, string>);

  const ps = psOut
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, string>);

  const statusByName = new Map(ps.map((p) => [p.Names, p.Status]));

  const containers = stats
    .map((s) => {
      const cpuRaw = parseCpuPercent(s.CPUPerc || '0%');
      const cpuHost = cpuRaw / cores;
      return {
        name: s.Name || s.Names,
        /** Percent of total host CPU (normalized by core count). */
        cpu: `${cpuHost.toFixed(1)}%`,
        /** Raw Docker CPUPerc (can exceed 100% on multi-core). */
        cpuRaw: s.CPUPerc || '0%',
        memUsage: s.MemUsage || '',
        memPercent: s.MemPerc || '0%',
        netIO: s.NetIO || '',
        blockIO: s.BlockIO || '',
        status: statusByName.get(s.Name) || statusByName.get(s.Names || '') || '',
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  const data = { containers, count: containers.length, hostCpus: cores };
  setCached('containers', data);
  return data;
}
