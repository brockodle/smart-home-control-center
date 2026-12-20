import cors from 'cors';
import express from 'express';
import jwt from 'jsonwebtoken';
import Database from 'better-sqlite3';
import * as OTPAuth from 'otpauth';
import QRCode from 'qrcode';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const AUTH_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Load auth-service/.env for local `npm start`. Existing process env wins. */
function loadLocalEnv(filePath) {
  if (!fs.existsSync(filePath)) return;
  for (const raw of fs.readFileSync(filePath, 'utf8').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1);
    if (process.env[key] == null || process.env[key] === '') {
      process.env[key] = value;
    }
  }
}

loadLocalEnv(path.join(AUTH_ROOT, '.env'));

const PORT = Number(process.env.PORT || 3010);
const HOST = process.env.HOST || '0.0.0.0';
const JWT_SECRET = process.env.JWT_SECRET || '';
const JWT_TTL = process.env.JWT_TTL || '30d';
const DATA_DIR = process.env.DATA_DIR || '/data';
const DB_PATH = path.join(DATA_DIR, 'users.db');
const ENROLL_PATH = path.join(DATA_DIR, 'totp-enroll.json');
const TOTP_ISSUER = process.env.TOTP_ISSUER || 'Smart Home Control Center';
const ENROLL_TOKEN = process.env.ENROLL_TOKEN || '';
const SEED_USERS = String(process.env.SEED_USERS || 'operator,household')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

if (!JWT_SECRET) {
  console.error('JWT_SECRET is required');
  process.exit(1);
}

fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL DEFAULT 'otp',
    totp_secret TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

const userCols = db.prepare('PRAGMA table_info(users)').all();
if (!userCols.some((c) => c.name === 'totp_secret')) {
  db.exec('ALTER TABLE users ADD COLUMN totp_secret TEXT');
}

function otpauthUri(username, secretBase32) {
  const totp = new OTPAuth.TOTP({
    issuer: TOTP_ISSUER,
    label: username,
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(secretBase32),
  });
  return totp.toString();
}

function ensureUser(username) {
  const existing = db
    .prepare('SELECT id, username, totp_secret FROM users WHERE username = ? COLLATE NOCASE')
    .get(username);

  if (!existing) {
    const secret = new OTPAuth.Secret({ size: 20 }).base32;
    const info = db
      .prepare('INSERT INTO users (username, password_hash, totp_secret) VALUES (?, ?, ?)')
      .run(username, 'otp', secret);
    return {
      id: Number(info.lastInsertRowid),
      username,
      totp_secret: secret,
      enrolledNow: true,
    };
  }

  if (!existing.totp_secret) {
    const secret = new OTPAuth.Secret({ size: 20 }).base32;
    db.prepare('UPDATE users SET totp_secret = ? WHERE id = ?').run(secret, existing.id);
    return {
      id: existing.id,
      username: existing.username,
      totp_secret: secret,
      enrolledNow: true,
    };
  }

  return {
    id: existing.id,
    username: existing.username,
    totp_secret: existing.totp_secret,
    enrolledNow: false,
  };
}

const newlyEnrolled = [];
for (const username of SEED_USERS) {
  const user = ensureUser(username);
  if (user.enrolledNow) newlyEnrolled.push(user);
}

if (newlyEnrolled.length) {
  const payload = newlyEnrolled.map((u) => ({
    username: u.username,
    secret: u.totp_secret,
    otpauth: otpauthUri(u.username, u.totp_secret),
  }));
  fs.writeFileSync(ENROLL_PATH, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
  console.log(`Wrote TOTP enrollment file: ${ENROLL_PATH}`);
  for (const row of payload) {
    console.log(`  ${row.username}: scan via /enroll?token=… or otpauth URI in enroll file`);
  }
} else if (fs.existsSync(ENROLL_PATH)) {
  console.log(`TOTP secrets already set. Enrollment file still present: ${ENROLL_PATH}`);
  console.log('Delete it after phones are enrolled. Protect /enroll with ENROLL_TOKEN.');
}

/** @type {Map<string, { fails: number, until: number }>} */
const rateLimit = new Map();

function checkRateLimit(key) {
  const now = Date.now();
  const row = rateLimit.get(key);
  if (!row) return true;
  if (now > row.until) {
    rateLimit.delete(key);
    return true;
  }
  return row.fails < 8;
}

function bumpRateLimit(key) {
  const now = Date.now();
  const row = rateLimit.get(key);
  if (!row || now > row.until) {
    rateLimit.set(key, { fails: 1, until: now + 5 * 60 * 1000 });
    return;
  }
  row.fails += 1;
}

function clearRateLimit(key) {
  rateLimit.delete(key);
}

function verifyTotp(secretBase32, code) {
  const totp = new OTPAuth.TOTP({
    issuer: TOTP_ISSUER,
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(secretBase32),
  });
  return totp.validate({ token: code, window: 1 }) !== null;
}

function issueToken(user) {
  const token = jwt.sign({ sub: user.id, username: user.username }, JWT_SECRET, {
    expiresIn: JWT_TTL,
  });
  const decoded = jwt.decode(token);
  const expiresAt =
    decoded && typeof decoded === 'object' && typeof decoded.exp === 'number'
      ? new Date(decoded.exp * 1000).toISOString()
      : null;
  return { token, user: { id: user.id, username: user.username }, expiresAt };
}

const app = express();
app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: '32kb' }));

app.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'touchscreen-auth', mode: 'totp' });
});

app.post('/login', (req, res) => {
  const username = String(req.body?.username || '').trim();
  const code = String(req.body?.code || req.body?.otp || req.body?.password || '').replace(/\s+/g, '');
  if (!username || !code) {
    res.status(400).json({ error: 'username and code required' });
    return;
  }
  if (!/^\d{6}$/.test(code)) {
    res.status(400).json({ error: 'code must be 6 digits' });
    return;
  }

  const ip = String(req.ip || req.socket.remoteAddress || '');
  const limitKey = `${username.toLowerCase()}|${ip}`;
  if (!checkRateLimit(limitKey)) {
    res.status(429).json({ error: 'too_many_attempts' });
    return;
  }

  const row = db
    .prepare('SELECT id, username, totp_secret FROM users WHERE username = ? COLLATE NOCASE')
    .get(username);

  // Constant-ish work even when user missing
  const secret = row?.totp_secret || new OTPAuth.Secret({ size: 20 }).base32;
  const ok = Boolean(row?.totp_secret) && verifyTotp(secret, code);

  if (!ok) {
    bumpRateLimit(limitKey);
    res.status(401).json({ error: 'invalid_credentials' });
    return;
  }

  clearRateLimit(limitKey);
  res.json(issueToken(row));
});

app.get('/enroll', async (req, res) => {
  const token = String(req.query.token || req.headers['x-enroll-token'] || '');
  if (!ENROLL_TOKEN || token.length !== ENROLL_TOKEN.length) {
    res.status(401).type('text').send('Unauthorized — set ENROLL_TOKEN and pass ?token=');
    return;
  }
  try {
    if (!crypto.timingSafeEqual(Buffer.from(token), Buffer.from(ENROLL_TOKEN))) {
      res.status(401).type('text').send('Unauthorized — set ENROLL_TOKEN and pass ?token=');
      return;
    }
  } catch {
    res.status(401).type('text').send('Unauthorized — set ENROLL_TOKEN and pass ?token=');
    return;
  }

  const users = db
    .prepare('SELECT username, totp_secret FROM users WHERE totp_secret IS NOT NULL ORDER BY username')
    .all();

  const cards = [];
  for (const u of users) {
    const uri = otpauthUri(u.username, u.totp_secret);
    const qr = await QRCode.toDataURL(uri, {
      errorCorrectionLevel: 'M',
      margin: 1,
      width: 240,
      color: { dark: '#1a120c', light: '#f5efe3' },
    });
    cards.push({ username: u.username, otpauth: uri, qr });
  }

  const accept = String(req.headers.accept || '');
  if (accept.includes('application/json')) {
    res.json({ issuer: TOTP_ISSUER, users: cards.map(({ username, otpauth, qr }) => ({ username, otpauth, qr })) });
    return;
  }

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${TOTP_ISSUER} — Enroll TOTP</title>
  <style>
    body { font-family: system-ui, sans-serif; background: #1a120c; color: #f5efe3; margin: 0; padding: 24px; }
    h1 { font-size: 1.4rem; margin: 0 0 8px; }
    p { opacity: 0.8; margin: 0 0 20px; }
    .grid { display: grid; gap: 16px; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); }
    .card { background: #2a1c14; border: 1px solid #b8862a66; border-radius: 4px; padding: 16px; text-align: center; }
    .card img { width: 240px; height: 240px; background: #f5efe3; border-radius: 2px; }
    code { font-size: 0.75rem; word-break: break-all; display: block; margin-top: 10px; opacity: 0.7; }
    .warn { color: #e8b84a; margin-bottom: 16px; }
  </style>
</head>
<body>
  <h1>${TOTP_ISSUER}</h1>
  <p class="warn">One-time setup: scan with Google Authenticator / Authy / 1Password, then remove ENROLL_TOKEN access and delete <code>totp-enroll.json</code>.</p>
  <div class="grid">
    ${cards
      .map(
        (c) => `<div class="card"><h2>${c.username}</h2><img alt="QR for ${c.username}" src="${c.qr}" /><code>${c.otpauth}</code></div>`
      )
      .join('\n')}
  </div>
</body>
</html>`;
  res.type('html').send(html);
});

app.get('/me', (req, res) => {
  const header = req.headers.authorization || '';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match) {
    res.status(401).json({ error: 'unauthorized' });
    return;
  }
  try {
    const payload = jwt.verify(match[1], JWT_SECRET);
    res.json({
      user: {
        id: payload.sub,
        username: payload.username,
      },
    });
  } catch {
    res.status(401).json({ error: 'unauthorized' });
  }
});

app.listen(PORT, HOST, () => {
  console.log(`touchscreen-auth on http://${HOST}:${PORT} (passwordless TOTP)`);
  console.log(`db: ${DB_PATH}`);
  if (ENROLL_TOKEN) {
    console.log(`enroll UI: http://${HOST}:${PORT}/enroll?token=…`);
  } else {
    console.log('Set ENROLL_TOKEN to enable the /enroll QR page');
  }
});
