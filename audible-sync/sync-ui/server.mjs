import express from 'express';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();

/** Allow LAN hub / kiosk origins to call the sync API. */
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  }
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
});

app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const PORT = Number(process.env.PORT || 13379);
const LIBATION_CONTAINER = process.env.LIBATION_CONTAINER || 'libation';
const CONFIG_DIR = process.env.LIBATION_CONFIG_DIR || '/config';
// Official image stages runtime files here; prefer mounted /config when seeded.
const LIBATION_FILES = process.env.LIBATION_FILES_DIR || '/config';
const BOOKS_DIR = process.env.LIBATION_BOOKS_DIR || '/data';
const STAGING_DIR = path.join(BOOKS_DIR, '.staging');
const ABS_URL = (process.env.ABS_URL || 'http://nas.example:13378').replace(/\/$/, '');
const ABS_API_KEY = process.env.ABS_API_KEY || '';
/** Audible CDN rejects generic browser UAs; this one works for Adrm AAX. */
const AUDIBLE_DOWNLOAD_UA = 'Audible/671 CFNetwork/1410.0.3 Darwin/22.6.0';

/** @type {{
  account: string;
  locale: string;
  loginUrl: string;
  startedAt: number;
  child: import('node:child_process').ChildProcessWithoutNullStreams;
  output: string;
} | null} */
let pendingLogin = null;
/** @type {{
 *  running: boolean,
 *  kind: string,
 *  log: string[],
 *  startedAt: number | null,
 *  finishedAt: number | null,
 *  code: number | null,
 *  progress: { done: number, total: number, current: string, label: string, trackFromLog: boolean },
 * }} */
let job = emptyJob('');

function emptyProgress() {
  return {
    done: 0,
    total: 0,
    current: '',
    label: '',
    trackFromLog: false,
    downloadPct: null,
    succeededAsins: [],
    failedAsins: [],
  };
}

function emptyJob(kind) {
  return {
    running: false,
    kind: kind || '',
    log: [],
    startedAt: null,
    finishedAt: null,
    code: null,
    progress: emptyProgress(),
  };
}

function startJob(kind, progress = {}) {
  job = {
    running: true,
    kind,
    log: [],
    startedAt: Date.now(),
    finishedAt: null,
    code: null,
    progress: { ...emptyProgress(), ...progress },
  };
}

function jobProgressPayload() {
  const p = job.progress || emptyProgress();
  const total = Math.max(0, Number(p.total) || 0);
  const done = Math.max(0, Number(p.done) || 0);
  const capped = total > 0 ? Math.min(done, total) : done;
  const downloadPct =
    typeof p.downloadPct === 'number' && Number.isFinite(p.downloadPct)
      ? Math.max(0, Math.min(100, Math.round(p.downloadPct)))
      : null;
  const pct =
    downloadPct != null
      ? downloadPct
      : total > 0
        ? Math.min(100, Math.round((capped / total) * 100))
        : null;
  return {
    done: capped,
    total,
    pct,
    current: p.current || '',
    label: p.label || '',
    succeededAsins: Array.isArray(p.succeededAsins) ? p.succeededAsins.map(String) : [],
    failedAsins: Array.isArray(p.failedAsins) ? p.failedAsins.map(String) : [],
  };
}

function noteProgressFromLine(line) {
  const p = job.progress;
  if (!p?.trackFromLog) return;
  const begin = line.match(/DownloadDecryptBook\s+Begin:.*?\[([^\]]+)\]\s*(.*)$/i);
  if (begin) {
    p.current = begin[1].trim();
    p.label = (begin[2] || '').trim() || p.current;
    return;
  }
  if (/DownloadDecryptBook\s+Completed:/i.test(line)) {
    p.done = Math.min((p.total || Number.MAX_SAFE_INTEGER), (p.done || 0) + 1);
    return;
  }
  // "Completed" is logged before decrypt; roll back when decrypt fails.
  if (/decrypt failed/i.test(line)) {
    p.done = Math.max(0, (p.done || 0) - 1);
  }
}

function clearAsinInProgress(asin) {
  const id = String(asin || '').trim();
  if (!id) return;
  try {
    const dip = path.join(CONFIG_DIR, 'in-progress', 'DownloadsInProgress');
    for (const ext of ['.aaxc', '.json', '.key', '.voucher']) {
      const f = path.join(dip, `${id}${ext}`);
      if (fs.existsSync(f)) fs.unlinkSync(f);
    }
  } catch (err) {
    pushLog(`Cleanup warning (${id}): ${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    const locPath = path.join(CONFIG_DIR, 'FileLocationsV2.json');
    if (!fs.existsSync(locPath)) return;
    const data = JSON.parse(fs.readFileSync(locPath, 'utf8'));
    const dict = data?.Dictionary;
    if (dict && typeof dict === 'object' && dict[id]) {
      delete dict[id];
      fs.writeFileSync(locPath, JSON.stringify(data, null, 2));
      pushLog(`Cleared FileLocations entry for ${id}`);
    }
  } catch (err) {
    pushLog(`FileLocations cleanup warning: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function pushLog(line) {
  const raw = String(line);
  for (const part of raw.split(/\r?\n/)) {
    const s = part.trimEnd();
    if (!s) continue;
    job.log.push(s);
    if (job.log.length > 400) job.log.splice(0, job.log.length - 400);
    noteProgressFromLine(s);
    console.log(`[job] ${s}`);
  }
}

function dockerExec(args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', ['exec', ...(opts.interactive ? ['-i'] : []), LIBATION_CONTAINER, ...args], {
      env: process.env,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (b) => {
      const t = b.toString();
      stdout += t;
      if (opts.onStdout) opts.onStdout(t);
    });
    child.stderr.on('data', (b) => {
      const t = b.toString();
      stderr += t;
      if (opts.onStderr) opts.onStderr(t);
    });
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ code: code ?? 1, stdout, stderr });
    });
    if (opts.stdin != null) {
      child.stdin.write(String(opts.stdin));
      child.stdin.end();
    }
  });
}

function libationCli(cliArgs, opts = {}) {
  return dockerExec(
    ['LibationCli', ...cliArgs, '--libationFiles', LIBATION_FILES],
    opts
  );
}

async function ensureSettings() {
  const settingsPath = path.join(CONFIG_DIR, 'Settings.json');
  const inProgressDir = path.join(CONFIG_DIR, 'in-progress');
  try {
    fs.mkdirSync(inProgressDir, { recursive: true });
  } catch {
    /* ignore */
  }
  const defaults = {
    ImportEpisodes: false,
    DownloadMyBooks: true,
    DownloadPdfOnlyWhenBookDownloaded: true,
    TokenStorageMethod: 'Plaintext',
    // LibationCli uses --libationFiles /config (not the image entrypoint), so Books must be set here.
    Books: BOOKS_DIR,
    // Must be on a persistent volume — /tmp caused Decrypt failed after AAXC download.
    InProgress: '/config/in-progress',
    // Widevine/CENC path currently yields empty aaxc + decrypt fail in this Docker setup.
    // Adrm AAX licenses + curl/ffmpeg liberate reliably.
    UseWidevine: false,
    Request_xHE_AAC: false,
  };
  let settings = { ...defaults };
  if (fs.existsSync(settingsPath)) {
    try {
      settings = { ...defaults, ...JSON.parse(fs.readFileSync(settingsPath, 'utf8')) };
    } catch {
      /* keep defaults */
    }
  }
  // Always enforce books path for docker-exec CLI (entrypoint only patches /config-internal).
  settings.Books = BOOKS_DIR;
  settings.InProgress = '/config/in-progress';
  settings.UseWidevine = false;
  settings.Request_xHE_AAC = false;
  settings.TokenStorageMethod = settings.TokenStorageMethod || 'Plaintext';
  fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2));
}

function runLocal(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { env: process.env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (b) => {
      const t = b.toString();
      stdout += t;
      if (opts.onStdout) opts.onStdout(t);
    });
    child.stderr.on('data', (b) => {
      const t = b.toString();
      stderr += t;
      if (opts.onStderr) opts.onStderr(t);
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

function safeFsName(name) {
  return String(name || 'Audiobook')
    .replace(/[/\\?%*:|"<>]/g, ' - ')
    .replace(/\s+/g, ' ')
    .replace(/\.+$/g, '')
    .trim()
    .slice(0, 160) || 'Audiobook';
}

function shortTitle(title) {
  const t = String(title || '').trim();
  if (!t) return 'Audiobook';
  const cut = t.split(':')[0].trim();
  return cut || t;
}

function parseJsonBlob(text) {
  const raw = String(text || '');
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('No JSON object in command output');
  return JSON.parse(raw.slice(start, end + 1));
}

async function getAdrmLicense(asin) {
  const r = await libationCli(['get-license', asin, '-o', 'UseWidevine=false']);
  if (r.code !== 0) {
    throw new Error(r.stderr || r.stdout || `get-license exit ${r.code}`);
  }
  const license = parseJsonBlob(`${r.stdout || ''}\n${r.stderr || ''}`);
  if (String(license.DrmType || '') !== 'Adrm') {
    throw new Error(`Expected Adrm license, got ${license.DrmType || 'unknown'}`);
  }
  const url = license?.ContentMetadata?.content_url?.offline_url;
  const key = license?.DecryptionKeys?.[0]?.KeyPart1;
  const iv = license?.DecryptionKeys?.[0]?.KeyPart2;
  if (!url || !key || !iv) throw new Error('Adrm license missing url or decryption keys');
  const expectedBytes = Number(license?.ContentMetadata?.content_reference?.content_size_in_bytes) || 0;
  return { license, url, key, iv, expectedBytes };
}

async function downloadAax(url, destPath, expectedBytes = 0) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  try {
    if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
  } catch {
    /* ignore */
  }
  return new Promise((resolve, reject) => {
    const child = spawn(
      'curl',
      [
        '-4',
        '-L',
        '--fail',
        '--retry',
        '3',
        '--retry-delay',
        '2',
        '-A',
        AUDIBLE_DOWNLOAD_UA,
        '-o',
        destPath,
        url,
      ],
      { env: process.env }
    );
    const timer = setInterval(() => {
      try {
        if (!fs.existsSync(destPath) || !expectedBytes) return;
        const sz = fs.statSync(destPath).size;
        const pct = Math.min(84, Math.round((sz / expectedBytes) * 84));
        job.progress.downloadPct = pct;
      } catch {
        /* ignore */
      }
    }, 1000);
    child.on('error', (err) => {
      clearInterval(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearInterval(timer);
      if (code === 0) {
        try {
          const sz = fs.statSync(destPath).size;
          if (sz < 1024) {
            reject(new Error(`Downloaded file too small (${sz} bytes)`));
            return;
          }
        } catch (err) {
          reject(err);
          return;
        }
        resolve({ code: 0 });
        return;
      }
      reject(new Error(`curl download failed (exit ${code})`));
    });
  });
}

async function decryptAaxToM4b(aaxPath, key, iv, m4bPath) {
  fs.mkdirSync(path.dirname(m4bPath), { recursive: true });
  const r = await runLocal('ffmpeg', [
    '-y',
    '-hide_banner',
    '-audible_key',
    key,
    '-audible_iv',
    iv,
    '-i',
    aaxPath,
    '-c',
    'copy',
    m4bPath,
  ]);
  if (r.code !== 0) {
    throw new Error((r.stderr || r.stdout || 'ffmpeg decrypt failed').slice(-800));
  }
  const sz = fs.statSync(m4bPath).size;
  if (sz < 1024) throw new Error(`Decrypted m4b too small (${sz} bytes)`);
}

/**
 * Reliable liberate: Libation get-license (Adrm) → curl AAX → ffmpeg decrypt → /data.
 * Bypasses Libation's NetworkFileStream downloader, which was finishing in seconds
 * with 0-byte .aaxc files and "Decrypt failed".
 */
async function liberateAsinReliable(asin, titleHint = '') {
  const id = String(asin || '').trim();
  if (!id) throw new Error('asin required');
  clearAsinInProgress(id);
  await ensureSettings();

  const title = String(titleHint || id).trim() || id;
  job.progress.current = id;
  job.progress.label = title;
  job.progress.downloadPct = 2;

  pushLog(`Fetching Adrm license for ${id}…`);
  const { url, key, iv, expectedBytes } = await getAdrmLicense(id);
  pushLog(
    `License ok — downloading ${expectedBytes ? `${Math.round(expectedBytes / 1e6)}MB` : 'AAX'}…`
  );

  const staging = path.join(STAGING_DIR, `${id}.aax`);
  job.progress.label = `Downloading ${title}`;
  await downloadAax(url, staging, expectedBytes);

  job.progress.downloadPct = 88;
  job.progress.label = `Decrypting ${title}`;
  pushLog(`Decrypting ${id} with ffmpeg…`);

  const folderName = `${safeFsName(shortTitle(title))} [${id}]`;
  const fileName = `${safeFsName(title)} [${id}].m4b`;
  const outDir = path.join(BOOKS_DIR, folderName);
  const outFile = path.join(outDir, fileName);
  await decryptAaxToM4b(staging, key, iv, outFile);

  job.progress.downloadPct = 94;
  job.progress.label = `Cover art · ${title}`;
  let coverPath = await downloadCoverJpg(id, outDir);
  if (!coverPath) {
    pushLog(`Amazon cover missing for ${id} — trying embedded art…`);
    coverPath = await extractEmbeddedCover(outFile, outDir);
  }
  if (coverPath) pushLog(`Cover saved ${coverPath}`);
  else pushLog(`WARNING: no cover art for ${id}`);

  try {
    fs.unlinkSync(staging);
  } catch {
    /* ignore */
  }
  // Prefer host-user ownership for files written as root inside audible-sync.
  try {
    const uid = Number(process.env.BOOKS_CHOWN_UID || 1000);
    const gid = Number(process.env.BOOKS_CHOWN_GID || 1000);
    if (Number.isFinite(uid) && Number.isFinite(gid)) {
      fs.chownSync(outDir, uid, gid);
      fs.chownSync(outFile, uid, gid);
      if (coverPath) fs.chownSync(coverPath, uid, gid);
    }
  } catch {
    /* ignore */
  }
  clearAsinInProgress(id);
  job.progress.downloadPct = 98;
  pushLog(`Wrote ${outFile}`);
  return outFile;
}

async function listBareAccounts() {
  const r = await libationCli(['list-accounts', '--bare']);
  if (r.code !== 0) return { ok: false, accounts: [], error: r.stderr || r.stdout };
  const text = r.stdout.trim();
  if (!text || /no accounts configured/i.test(text)) return { ok: true, accounts: [] };
  const accounts = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .filter((line) => !/no accounts/i.test(line))
    .map((line) => {
      const parts = line.split('\t');
      return {
        account: parts[0] || line,
        name: parts[1] || '',
        locale: parts[2] || '',
        scanLibrary: /yes|true|1/i.test(parts[3] || ''),
        ok: /yes|true|1/i.test(parts[4] || ''),
      };
    });
  return { ok: true, accounts };
}

/** Scan only authenticated accounts (avoids failing the whole job on junk accounts). */
async function scanAuthenticatedAccounts(preferredAccount) {
  const listed = await listBareAccounts();
  const authed = listed.accounts.filter((a) => a.ok);
  const targets = preferredAccount
    ? authed.filter((a) => a.account === preferredAccount)
    : authed;
  if (!targets.length) {
    pushLog('No authenticated Audible accounts to scan');
    return { code: 1 };
  }
  const ids = targets.map((a) => a.account);
  pushLog(`Scanning: ${ids.join(', ')}`);
  return libationCli(['scan', ...ids], { onStdout: pushLog, onStderr: pushLog });
}

app.get('/api/status', async (_req, res) => {
  let accounts = [];
  let accountsError = '';
  try {
    const r = await libationCli(['list-accounts', '--bare']);
    if (r.code === 0) {
      const text = r.stdout.trim();
      if (!text || /no accounts configured/i.test(text)) {
        accounts = [];
      } else {
        accounts = text
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean)
          .filter((line) => !/no accounts/i.test(line))
          .map((line) => {
            // bare: AccountId \t Name \t Locale \t Scan library \t Authenticated
            const parts = line.split('\t');
            return {
              raw: line,
              account: parts[0] || line,
              name: parts[1] || '',
              locale: parts[2] || '',
              scanLibrary: /yes|true|1/i.test(parts[3] || ''),
              ok: /yes|true|1/i.test(parts[4] || ''),
            };
          });
      }
    } else {
      accountsError = r.stderr || r.stdout || `exit ${r.code}`;
    }
  } catch (err) {
    accountsError = err instanceof Error ? err.message : String(err);
  }

  let absOk = false;
  let absLibraries = [];
  if (ABS_API_KEY) {
    try {
      const r = await fetch(`${ABS_URL}/api/libraries`, {
        headers: { Authorization: `Bearer ${ABS_API_KEY}` },
      });
      absOk = r.ok;
      if (r.ok) {
        const data = await r.json();
        absLibraries = data.libraries || [];
      }
    } catch {
      absOk = false;
    }
  }

  const logTail = job.log.slice(-80);
  const decryptFailedAsins = [];
  for (const line of logTail) {
    const m = String(line).match(/decrypt failed for\s+([A-Z0-9]+)/i);
    if (m?.[1]) decryptFailedAsins.push(m[1].toUpperCase());
  }
  const hadDecryptFail = logTail.some((l) => /decrypt failed/i.test(String(l)));

  res.json({
    libationContainer: LIBATION_CONTAINER,
    booksPath: process.env.BOOKS_HOST_PATH || '/home/operator/Audiobooks',
    absUrl: ABS_URL,
    absConfigured: Boolean(ABS_API_KEY),
    absOk,
    absLibraries: absLibraries.map((l) => ({ id: l.id, name: l.name })),
    accounts,
    accountsError,
    pendingLogin: pendingLogin
      ? { account: pendingLogin.account, locale: pendingLogin.locale, loginUrl: pendingLogin.loginUrl }
      : null,
    job: {
      running: job.running,
      kind: job.kind,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
      code: job.code,
      ok: !job.running && job.code === 0,
      failed: !job.running && job.code != null && job.code !== 0,
      decryptFailed: hadDecryptFail,
      decryptFailedAsins: [...new Set(decryptFailedAsins)],
      progress: jobProgressPayload(),
      logTail,
    },
  });
});

function killPendingLogin(reason = '') {
  if (!pendingLogin?.child) {
    pendingLogin = null;
    return;
  }
  try {
    pendingLogin.child.kill('SIGTERM');
  } catch {
    /* ignore */
  }
  if (reason) pushLog(reason);
  pendingLogin = null;
}

/** Start Audible external login; keep the Libation process waiting for the paste URL. */
app.post('/api/login/start', async (req, res) => {
  const account = String(req.body?.account || '').trim();
  const locale = String(req.body?.locale || 'us').trim().toLowerCase() || 'us';
  if (!account || !account.includes('@')) {
    res.status(400).json({ error: 'Audible/Amazon email required' });
    return;
  }
  if (job.running && job.kind !== 'login-wait') {
    res.status(409).json({ error: 'Another job is running' });
    return;
  }

  killPendingLogin('Restarting login — previous session discarded');
  await ensureSettings();
  startJob('login-start', { label: 'Waiting for Audible login…' });
  pushLog(`Starting login-external for ${account} (${locale})…`);

  try {
    // Same OAuth session must stay alive until Finish login — PKCE challenge is in-process.
    // script allocates a TTY so Libation prints the URL; docker -i lets us paste later.
    const cli =
      `LibationCli login-external --libationFiles ${LIBATION_FILES} ` +
      `--account ${JSON.stringify(account)} --locale ${JSON.stringify(locale)}`;
    const child = spawn(
      'docker',
      ['exec', '-i', LIBATION_CONTAINER, 'script', '-q', '-c', cli, '/dev/null'],
      { env: process.env, stdio: ['pipe', 'pipe', 'pipe'] }
    );

    let buf = '';
    let loginUrl = '';
    const urlRe = /https?:\/\/[^\s"'<>]+/g;

    const gotUrl = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        try {
          child.kill('SIGTERM');
        } catch {
          /* ignore */
        }
        reject(new Error('Timed out waiting for Audible login URL (60s)'));
      }, 60000);

      const onChunk = (b) => {
        const t = b.toString();
        buf += t;
        pushLog(t);
        if (loginUrl) return;
        const matches = buf.match(urlRe) || [];
        for (const m of matches) {
          if (/amazon|audible|openid|oauth|ap\/signin/i.test(m)) {
            loginUrl = m.replace(/[.,;)\]]+$/, '');
            clearTimeout(timer);
            resolve(true);
            return;
          }
        }
      };

      child.stdout.on('data', onChunk);
      child.stderr.on('data', onChunk);
      child.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (loginUrl && pendingLogin?.child === child) {
          // Finished after paste — handled in /api/login/complete
          return;
        }
        if (!loginUrl) reject(new Error(`Login process exited before URL (code ${code}).\n${buf.slice(0, 800)}`));
      });
    });

    if (!gotUrl || !loginUrl) {
      try {
        child.kill('SIGTERM');
      } catch {
        /* ignore */
      }
      throw new Error('Failed to capture login URL');
    }

    pendingLogin = {
      account,
      locale,
      loginUrl,
      startedAt: Date.now(),
      child,
      output: buf,
    };
    // Stay in wait state until Finish login feeds stdin.
    job.kind = 'login-wait';
    job.running = true;
    pushLog('Login URL ready — open it, then Finish login with the redirect URL (do not Start login again).');
    res.json({ ok: true, loginUrl, account, locale });
  } catch (err) {
    killPendingLogin();
    job.running = false;
    job.finishedAt = Date.now();
    job.code = 1;
    pushLog(err instanceof Error ? err.message : String(err));
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

/** Finish login by pasting the redirect URL into the waiting Libation session. */
app.post('/api/login/complete', async (req, res) => {
  const responseUrl = String(req.body?.responseUrl || '').trim();
  if (!responseUrl.startsWith('http')) {
    res.status(400).json({ error: 'Paste the full redirect URL from the browser address bar' });
    return;
  }
  if (!pendingLogin?.child || !pendingLogin.child.stdin) {
    res.status(400).json({
      error:
        'No active login session. Click Start login again, open that exact link, then Finish with the redirect URL.',
    });
    return;
  }
  if (job.kind === 'login-complete') {
    res.status(409).json({ error: 'Login already completing' });
    return;
  }

  const { account, locale, child } = pendingLogin;
  job.kind = 'login-complete';
  job.running = true;
  pushLog(`Completing login for ${account}…`);

  try {
    const done = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('Timed out waiting for login to finish (90s)'));
      }, 90000);

      let out = pendingLogin?.output || '';
      const onChunk = (b) => {
        const t = b.toString();
        out += t;
        pushLog(t);
      };
      child.stdout.on('data', onChunk);
      child.stderr.on('data', onChunk);
      child.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code: code ?? 1, out });
      });
    });

    child.stdin.write(`${responseUrl}\n`);
    child.stdin.end();

    const result = await done;
    pendingLogin = null;
    job.finishedAt = Date.now();
    job.code = result.code;

    if (result.code !== 0) {
      job.running = false;
      const errText = result.out.slice(-1200);
      res.status(502).json({
        error:
          /Could not register|400 \(Bad Request\)/i.test(errText)
            ? 'Audible rejected registration (400). Usually the Start-login link and Finish URL are from different sessions — click Start login once, use that exact link, then paste the redirect URL without starting again.'
            : errText || `login failed (${result.code})`,
      });
      return;
    }

    pushLog('Scanning Audible library…');
    const scan = await scanAuthenticatedAccounts(account);
    pushLog(`scan exit ${scan.code}`);
    job.running = false;
    job.code = scan.code === 0 ? 0 : scan.code;
    res.json({ ok: true, scanCode: scan.code });
  } catch (err) {
    killPendingLogin();
    job.running = false;
    job.finishedAt = Date.now();
    job.code = 1;
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/scan', async (_req, res) => {
  if (job.running) {
    res.status(409).json({ error: 'Another job is running' });
    return;
  }
  startJob('scan', { label: 'Scanning Audible…' });
  try {
    const r = await scanAuthenticatedAccounts();
    job.running = false;
    job.finishedAt = Date.now();
    job.code = r.code;
    res.json({ ok: r.code === 0, code: r.code });
  } catch (err) {
    job.running = false;
    job.finishedAt = Date.now();
    job.code = 1;
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

function isLiberatedStatus(status) {
  const s = String(status || '');
  return /liberated/i.test(s) && !/notliberated/i.test(s);
}

/** Amazon CDN cover from Libation PictureId / PictureLarge. */
function audibleCoverUrl(pictureId, size = 500) {
  const id = String(pictureId || '')
    .trim()
    .replace(/\.(jpe?g|png|webp)$/i, '');
  if (!id) return null;
  return `https://m.media-amazon.com/images/I/${id}._SL${size}_.jpg`;
}

function pictureIdForAsin(asin) {
  const id = String(asin || '').trim().toUpperCase();
  if (!id) return null;
  for (const b of readLibraryBooks()) {
    if (String(b.asin || '').toUpperCase() === id) {
      // coverUrl may already be built; prefer raw id from export via reverse or store
      const url = b.coverUrl || '';
      const m = String(url).match(/\/I\/([^.\/]+)/);
      if (m?.[1]) return m[1];
    }
  }
  // Re-read export for PictureId (readLibraryBooks drops it)
  try {
    const exportPath = path.join(CONFIG_DIR, 'library-export.json');
    if (!fs.existsSync(exportPath)) return null;
    const raw = JSON.parse(fs.readFileSync(exportPath, 'utf8'));
    const list = Array.isArray(raw) ? raw : raw.books || raw.Books || raw.library || [];
    for (const b of list) {
      const a = String(b.Asin || b.asin || b.AudibleProductId || '')
        .trim()
        .toUpperCase();
      if (a !== id) continue;
      return b.PictureLarge || b.PictureId || null;
    }
  } catch {
    /* ignore */
  }
  return null;
}

async function downloadCoverJpg(asin, destDir) {
  const pic = pictureIdForAsin(asin);
  const url = audibleCoverUrl(pic, 800);
  if (!url) return null;
  const dest = path.join(destDir, 'cover.jpg');
  const r = await runLocal('curl', [
    '-4',
    '-L',
    '--fail',
    '--retry',
    '2',
    '-A',
    AUDIBLE_DOWNLOAD_UA,
    '-o',
    dest,
    url,
  ]);
  if (r.code !== 0 || !fs.existsSync(dest) || fs.statSync(dest).size < 500) {
    try {
      if (fs.existsSync(dest)) fs.unlinkSync(dest);
    } catch {
      /* ignore */
    }
    return null;
  }
  return dest;
}

/** Extract embedded cover art from m4b when Amazon art is unavailable. */
async function extractEmbeddedCover(m4bPath, destDir) {
  const dest = path.join(destDir, 'cover.jpg');
  const r = await runLocal('ffmpeg', [
    '-y',
    '-hide_banner',
    '-loglevel',
    'error',
    '-i',
    m4bPath,
    '-an',
    '-vcodec',
    'mjpeg',
    '-frames:v',
    '1',
    dest,
  ]);
  if (r.code !== 0 || !fs.existsSync(dest) || fs.statSync(dest).size < 500) {
    try {
      if (fs.existsSync(dest)) fs.unlinkSync(dest);
    } catch {
      /* ignore */
    }
    return null;
  }
  return dest;
}

function readLibraryBooks() {
  const exportPath = path.join(CONFIG_DIR, 'library-export.json');
  if (!fs.existsSync(exportPath)) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(exportPath, 'utf8'));
    const list = Array.isArray(raw) ? raw : raw.books || raw.Books || raw.library || [];
    return list.map((b) => {
      const asin = b.Asin || b.asin || b.AudibleProductId || b.id || '';
      const title = b.Title || b.title || b.BookTitle || 'Untitled';
      const author =
        b.AuthorNames ||
        b.Author ||
        b.author ||
        (Array.isArray(b.Authors) ? b.Authors.map((a) => a.Name || a).join(', ') : '') ||
        '';
      const liberated = isLiberatedStatus(b.BookStatus || b.Liberated);
      const seriesName = String(b.SeriesNames || b.SeriesName || b.Series || '').trim() || null;
      const seriesOrderRaw = String(b.SeriesOrder || '').trim();
      let seriesSequence = null;
      const orderMatch = seriesOrderRaw.match(/^(\d+(?:\.\d+)?)/);
      if (orderMatch) seriesSequence = Number(orderMatch[1]);
      const genresRaw = b.CategoriesNames || b.Genre || b.Genres || '';
      const genres = Array.isArray(genresRaw)
        ? genresRaw.map(String).map((s) => s.trim()).filter(Boolean)
        : String(genresRaw || '')
            .split(/[,;|]/)
            .map((s) => s.trim())
            .filter(Boolean);
      const lengthInMinutes =
        typeof b.LengthInMinutes === 'number'
          ? b.LengthInMinutes
          : Number(b.LengthInMinutes) || null;
      const pictureId = b.PictureLarge || b.PictureId || '';
      return {
        asin: String(asin),
        title: String(title),
        author: String(author),
        liberated,
        seriesName,
        seriesSequence,
        description: String(b.Description || '').trim() || null,
        subtitle: String(b.Subtitle || b.subtitle || '').trim() || null,
        genres,
        lengthInMinutes,
        narrator: String(b.NarratorNames || b.Narrator || '').trim() || null,
        coverUrl: audibleCoverUrl(pictureId, 320),
      };
    });
  } catch {
    return [];
  }
}

app.get('/api/library', async (req, res) => {
  const exportPath = path.join(CONFIG_DIR, 'library-export.json');
  const refresh =
    req.query.refresh !== '0' &&
    req.query.refresh !== 'false' &&
    String(req.query.cached || '') !== '1';
  try {
    if (refresh) {
      const r = await libationCli(['export', '--path', exportPath, '--json']);
      if (r.code !== 0) {
        res.status(502).json({ error: r.stderr || r.stdout || `export failed (${r.code})` });
        return;
      }
    }
    if (!fs.existsSync(exportPath)) {
      res.status(502).json({ error: 'Export file missing — scan/login first' });
      return;
    }
    const books = readLibraryBooks();
    res.json({ books, count: books.length, refreshed: refresh });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/liberate', async (req, res) => {
  if (job.running) {
    res.status(409).json({ error: 'Another job is running' });
    return;
  }
  const asins = Array.isArray(req.body?.asins)
    ? req.body.asins.map(String).map((s) => s.trim()).filter(Boolean)
    : [];
  const all = Boolean(req.body?.all);

  const libraryBooks = readLibraryBooks();
  const pending = libraryBooks.filter((b) => !b.liberated);
  const titleByAsin = Object.fromEntries(
    libraryBooks.filter((b) => b.asin).map((b) => [b.asin, b.title || b.asin])
  );

  if (all || !asins.length) {
    startJob('liberate-all', {
      total: pending.length,
      trackFromLog: true,
      label: pending.length ? `Downloading ${pending.length} books…` : 'Liberating…',
    });
  } else {
    startJob('liberate', {
      total: asins.length,
      // Per-ASIN loop owns `done` — log "Completed" fires before decrypt finish/fail.
      trackFromLog: false,
      label: `Downloading ${asins.length} selected…`,
    });
  }
  res.json({ ok: true, started: true, total: job.progress.total });

  // Continue async after response
  (async () => {
    try {
      await ensureSettings();
      try {
        fs.mkdirSync(STAGING_DIR, { recursive: true });
      } catch {
        /* ignore */
      }
      let code = 0;
      const targets =
        all || !asins.length
          ? pending.map((b) => b.asin).filter(Boolean)
          : asins;
      if (!targets.length) {
        pushLog('No books to liberate');
      } else {
        job.progress.total = targets.length;
        for (const asin of targets) {
          const title = titleByAsin[asin] || asin;
          job.progress.current = asin;
          job.progress.label = title;
          job.progress.downloadPct = 0;
          pushLog(`Liberating ${asin} (${title}) via Adrm+curl+ffmpeg…`);
          try {
            await liberateAsinReliable(asin, title);
            job.progress.succeededAsins = [...(job.progress.succeededAsins || []), asin];
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            pushLog(`ERROR: ${asin} — ${msg}`);
            code = 1;
            job.progress.failedAsins = [...(job.progress.failedAsins || []), asin];
          }
          job.progress.done = Math.min(job.progress.total, (job.progress.done || 0) + 1);
          job.progress.downloadPct = null;
        }
        job.progress.label = code === 0 ? 'Downloads finished' : 'Finished with errors';
      }
      job.progress.label = 'Scanning Audiobookshelf…';
      pushLog('Triggering Audiobookshelf scan…');
      await scanAbs();
      job.code = code;
      job.progress.label = code === 0 ? 'Done' : 'Done (with errors)';
      if (job.progress.total > 0) job.progress.done = job.progress.total;
      job.progress.downloadPct = code === 0 ? 100 : null;
    } catch (err) {
      pushLog(err instanceof Error ? err.message : String(err));
      job.code = 1;
      job.progress.label = 'Failed';
    } finally {
      job.running = false;
      job.finishedAt = Date.now();
    }
  })();
});

async function scanAbs() {
  if (!ABS_API_KEY) {
    pushLog('ABS_API_KEY not set — skip Audiobookshelf scan');
    return;
  }
  const libs = await fetch(`${ABS_URL}/api/libraries`, {
    headers: { Authorization: `Bearer ${ABS_API_KEY}` },
  });
  if (!libs.ok) {
    pushLog(`ABS libraries failed: ${libs.status}`);
    return;
  }
  const data = await libs.json();
  for (const lib of data.libraries || []) {
    pushLog(`Scanning ABS library ${lib.name} (${lib.id})…`);
    const r = await fetch(`${ABS_URL}/api/libraries/${encodeURIComponent(lib.id)}/scan`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ABS_API_KEY}` },
    });
    pushLog(`ABS scan ${lib.name}: ${r.status}`);
  }
}

app.post('/api/abs/scan', async (_req, res) => {
  try {
    startJob('abs-scan', { label: 'Scanning Audiobookshelf…' });
    await scanAbs();
    job.running = false;
    job.finishedAt = Date.now();
    job.code = 0;
    job.progress.label = 'ABS scan done';
    res.json({ ok: true });
  } catch (err) {
    job.running = false;
    job.finishedAt = Date.now();
    job.code = 1;
    job.progress.label = 'ABS scan failed';
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

function msUntilLocalMidnight() {
  const now = new Date();
  const next = new Date(now);
  next.setHours(24, 0, 0, 0);
  return Math.max(1000, next.getTime() - now.getTime());
}

/** Discover new Audible titles + refresh ABS indexes. Does not auto-download. */
async function runMidnightLibraryRefresh() {
  if (job.running) {
    const msg = 'Midnight refresh skipped — another job is running';
    pushLog(msg);
    console.log(msg);
    return;
  }
  startJob('midnight-refresh', { label: 'Midnight Audible + ABS refresh…' });
  try {
    await ensureSettings();
    pushLog('Midnight: scanning Audible…');
    const scan = await scanAuthenticatedAccounts();
    pushLog(`Midnight: scan exit ${scan.code}`);

    const exportPath = path.join(CONFIG_DIR, 'library-export.json');
    pushLog('Midnight: exporting library…');
    const exp = await libationCli(['export', '--path', exportPath, '--json'], {
      onStdout: pushLog,
      onStderr: pushLog,
    });
    pushLog(`Midnight: export exit ${exp.code}`);

    pushLog('Midnight: scanning Audiobookshelf…');
    await scanAbs();

    job.code = scan.code === 0 && exp.code === 0 ? 0 : 1;
    job.progress.label =
      job.code === 0 ? 'Midnight refresh done' : 'Midnight refresh finished with errors';
  } catch (err) {
    pushLog(err instanceof Error ? err.message : String(err));
    job.code = 1;
    job.progress.label = 'Midnight refresh failed';
  } finally {
    job.running = false;
    job.finishedAt = Date.now();
  }
}

function scheduleMidnightRefresh() {
  const ms = msUntilLocalMidnight();
  console.log(
    `Midnight library refresh scheduled in ${Math.round(ms / 60000)} min (local midnight)`
  );
  setTimeout(() => {
    void runMidnightLibraryRefresh().finally(() => {
      scheduleMidnightRefresh();
    });
  }, ms);
}

app.listen(PORT, '0.0.0.0', () => {
  console.log(`audible-sync UI on http://0.0.0.0:${PORT}`);
  scheduleMidnightRefresh();
});
