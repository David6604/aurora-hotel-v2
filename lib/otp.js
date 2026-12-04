// OTP — 6 digits, 10-minute expiry, max 5 attempts, max 3 codes per hour
// per email+purpose. Codes are stored hashed. Delivery goes through the
// notification system (demo mode until a real provider is configured).
const crypto = require('crypto');
const { pool } = require('./db');
const { sha256 } = require('./password');
const notify = require('./notify');

const EXPIRY_MINUTES = 10;
const MAX_ATTEMPTS = 5;
const MAX_PER_HOUR = 3;

async function issueOtp(email, purpose) {
  const [[{ n }]] = await pool.query(
    'SELECT COUNT(*) AS n FROM otp_codes WHERE email = ? AND purpose = ? AND created_at > DATE_SUB(NOW(), INTERVAL 1 HOUR)',
    [email, purpose]
  );
  if (n >= MAX_PER_HOUR) {
    throw new Error('Too many codes requested. Please wait and try again later.');
  }
  await pool.query('UPDATE otp_codes SET consumed_at = NOW() WHERE email = ? AND purpose = ? AND consumed_at IS NULL', [email, purpose]);
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  await pool.query(
    'INSERT INTO otp_codes (email, purpose, code_hash, expires_at) VALUES (?, ?, ?, DATE_ADD(NOW(), INTERVAL ? MINUTE))',
    [email, purpose, sha256(code), EXPIRY_MINUTES]
  );
  await notify.send({
    channel: 'email', to: email, template: 'otp_code',
    vars: { code, purpose: purpose.replace('_', ' '), minutes: EXPIRY_MINUTES },
  });
  return true;
}

async function verifyOtp(email, purpose, code) {
  const [[row]] = await pool.query(
    `SELECT * FROM otp_codes WHERE email = ? AND purpose = ? AND consumed_at IS NULL
     ORDER BY id DESC LIMIT 1`,
    [email, purpose]
  );
  if (!row) return { ok: false, error: 'No active code. Please request a new one.' };
  const [[fresh]] = await pool.query('SELECT expires_at > NOW() AS valid, attempts FROM otp_codes WHERE id = ?', [row.id]);
  if (!fresh.valid) return { ok: false, error: 'That code has expired. Please request a new one.' };
  if (fresh.attempts >= MAX_ATTEMPTS) return { ok: false, error: 'Too many attempts. Please request a new code.' };
  if (sha256(String(code).trim()) !== row.code_hash) {
    await pool.query('UPDATE otp_codes SET attempts = attempts + 1 WHERE id = ?', [row.id]);
    return { ok: false, error: 'That code is not correct.' };
  }
  await pool.query('UPDATE otp_codes SET consumed_at = NOW() WHERE id = ?', [row.id]);
  return { ok: true };
}

module.exports = { issueOtp, verifyOtp, EXPIRY_MINUTES, MAX_ATTEMPTS, MAX_PER_HOUR };
