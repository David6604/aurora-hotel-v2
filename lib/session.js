// Server-side sessions. The cookie holds a random token; the database holds
// only its SHA-256 hash. Login state can never be forged by setting a cookie.
const crypto = require('crypto');
const { pool } = require('./db');
const { sha256 } = require('./password');

const GUEST_COOKIE = 'aurora_guest';
const STAFF_COOKIE = 'aurora_staff';
const SESSION_DAYS = 7;

function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach((part) => {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  });
  return out;
}

async function createSession(res, actorType, actorId, role = '') {
  const token = crypto.randomBytes(32).toString('hex');
  await pool.query(
    'INSERT INTO sessions (token_hash, actor_type, actor_id, role, expires_at) VALUES (?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL ? DAY))',
    [sha256(token), actorType, actorId, role, SESSION_DAYS]
  );
  const cookie = actorType === 'staff' ? STAFF_COOKIE : GUEST_COOKIE;
  res.setHeader('Set-Cookie', `${cookie}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}`);
  return token;
}

async function destroySession(req, res, actorType) {
  const cookies = parseCookies(req);
  const token = cookies[actorType === 'staff' ? STAFF_COOKIE : GUEST_COOKIE];
  if (token) await pool.query('DELETE FROM sessions WHERE token_hash = ?', [sha256(token)]);
  const cookie = actorType === 'staff' ? STAFF_COOKIE : GUEST_COOKIE;
  res.setHeader('Set-Cookie', `${cookie}=; Path=/; HttpOnly; Max-Age=0`);
}

// Middleware: attaches req.guest / req.staff when a valid session exists.
async function loadSessions(req, res, next) {
  req.guest = null; req.staff = null;
  try {
    const cookies = parseCookies(req);
    if (cookies[GUEST_COOKIE]) {
      const [[s]] = await pool.query(
        `SELECT g.* FROM sessions s JOIN guests g ON g.id = s.actor_id
         WHERE s.token_hash = ? AND s.actor_type = 'guest' AND s.expires_at > NOW()`,
        [sha256(cookies[GUEST_COOKIE])]
      );
      if (s) req.guest = s;
    }
    if (cookies[STAFF_COOKIE]) {
      const [[s]] = await pool.query(
        `SELECT u.* FROM sessions s JOIN staff_users u ON u.id = s.actor_id
         WHERE s.token_hash = ? AND s.actor_type = 'staff' AND s.expires_at > NOW() AND u.is_active = 1`,
        [sha256(cookies[STAFF_COOKIE])]
      );
      if (s) req.staff = s;
    }
  } catch (err) { next(err); return; }
  next();
}

module.exports = { createSession, destroySession, loadSessions, parseCookies };
