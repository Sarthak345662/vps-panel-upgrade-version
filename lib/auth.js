'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const SECRET_FILE = path.join(DATA_DIR, '.session_secret');

function ensureSecret() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (fs.existsSync(SECRET_FILE)) {
    const val = fs.readFileSync(SECRET_FILE, 'utf8').trim();
    if (val.length >= 32) return val;
  }
  const secret = crypto.randomBytes(48).toString('hex');
  fs.writeFileSync(SECRET_FILE, secret + '\n', { mode: 0o600 });
  return secret;
}

const SESSION_SECRET = process.env.VPANEL_SESSION_SECRET || ensureSecret();
const COOKIE_NAME = 'vpanel_sid';

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, keyHex] = stored.split(':');
  const derived = crypto.scryptSync(String(password), salt, 64);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

function signToken(payloadObj) {
  const payload = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyToken(token) {
  if (!token || !token.includes('.')) return null;
  const [payload, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (data.exp && Date.now() > data.exp) return null;
    return data;
  } catch {
    return null;
  }
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    out[k] = decodeURIComponent(v);
  }
  return out;
}

function setSessionCookie(res, payload) {
  const token = signToken({
    ...payload,
    exp: Date.now() + 7 * 24 * 60 * 60 * 1000,
  });
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${7 * 86400}`);
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
}

function sha256(str) {
  return crypto.createHash('sha256').update(String(str)).digest('hex');
}

function generateApiKey() {
  const raw = 'vp_live_' + crypto.randomBytes(24).toString('base64url');
  return {
    raw,
    prefix: raw.slice(0, 14),
    hash: sha256(raw),
  };
}

function generateEnrollmentToken() {
  const raw = 'atyro_enr_' + crypto.randomBytes(18).toString('base64url');
  return {
    raw,
    hash: sha256(raw),
  };
}

function getAuthContext(req, db) {
  // Check Bearer API key first
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    const rawKey = authHeader.slice(7).trim();
    if (rawKey) {
      const keyHash = sha256(rawKey);
      const keyRow = db.prepare('SELECT * FROM api_keys WHERE key_hash = ? AND active = 1').get(keyHash);
      if (keyRow) {
        const user = db.prepare('SELECT * FROM users WHERE id = ?').get(keyRow.user_id);
        if (user && user.status === 'active') {
          db.prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?').run(new Date().toISOString(), keyRow.id);
          return { user, impersonator: null, via: 'api_key', scopes: keyRow.scopes };
        }
      }
    }
    return null;
  }

  const cookies = parseCookies(req.headers.cookie);
  const sess = verifyToken(cookies[COOKIE_NAME]);
  if (!sess || !sess.uid) return null;

  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(sess.uid);
  if (!user || user.status !== 'active') return null;

  let impersonator = null;
  if (sess.imp) {
    impersonator = db.prepare('SELECT id, name, email, role FROM users WHERE id = ?').get(sess.imp) || null;
  }

  return { user, impersonator, via: 'session', scopes: '*' };
}

function sanitizeUser(u) {
  if (!u) return null;
  const { password_hash, ...safe } = u;
  return safe;
}

module.exports = {
  hashPassword,
  verifyPassword,
  setSessionCookie,
  clearSessionCookie,
  generateApiKey,
  generateEnrollmentToken,
  getAuthContext,
  sanitizeUser,
  sha256,
};
