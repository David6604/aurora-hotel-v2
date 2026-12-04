// Guest accounts: register + email verification (OTP), login, OTP password
// reset, profile, my bookings. Booking requires a logged-in guest.
const express = require('express');
const { pool } = require('../lib/db');
const { hashPassword, verifyPassword } = require('../lib/password');
const { createSession, destroySession } = require('../lib/session');
const { requireGuest } = require('../lib/rbac');
const otp = require('../lib/otp');
const notify = require('../lib/notify');
const payments = require('../lib/payments');
const { getSettings } = require('../lib/settings');

const router = express.Router();

async function logLogin(req, email, success, actorId = null) {
  await pool.query('INSERT INTO login_logs (actor_type, actor_id, email, success, ip, user_agent) VALUES (\'guest\', ?, ?, ?, ?, ?)',
    [actorId, email, success ? 1 : 0, req.ip || '', (req.headers['user-agent'] || '').slice(0, 300)]);
}

router.get('/register', (req, res) => {
  if (req.guest) return res.redirect('/rooms');
  res.render('register', { title: 'Create an account', error: null });
});

router.post('/register', async (req, res) => {
  const { name, email, phone, password } = req.body;
  try {
    if (!name || !email || !password) throw new Error('Please fill in name, email and password.');
    if (String(password).length < 8) throw new Error('Password must be at least 8 characters.');
    const [[existing]] = await pool.query('SELECT id FROM guests WHERE email = ?', [email.trim()]);
    if (existing) throw new Error('An account with that email already exists. Try logging in.');
    const hash = await hashPassword(password);
    await pool.query('INSERT INTO guests (name, email, phone, password_hash) VALUES (?, ?, ?, ?)',
      [name.trim(), email.trim().toLowerCase(), (phone || '').trim(), hash]);
    await otp.issueOtp(email.trim().toLowerCase(), 'verify_email');
    res.redirect('/verify-email?email=' + encodeURIComponent(email.trim().toLowerCase()));
  } catch (err) {
    res.status(400).render('register', { title: 'Create an account', error: err.message });
  }
});

router.get('/verify-email', (req, res) => {
  res.render('verify-email', { title: 'Verify your email', email: req.query.email || '', error: null });
});

router.post('/verify-email', async (req, res) => {
  const email = (req.body.email || '').trim().toLowerCase();
  const result = await otp.verifyOtp(email, 'verify_email', req.body.code || '');
  if (!result.ok) return res.status(400).render('verify-email', { title: 'Verify your email', email, error: result.error });
  const [[guest]] = await pool.query('SELECT * FROM guests WHERE email = ?', [email]);
  if (!guest) return res.status(400).render('verify-email', { title: 'Verify your email', email, error: 'Account not found.' });
  await pool.query('UPDATE guests SET email_verified_at = NOW() WHERE id = ?', [guest.id]);
  await notify.send({ channel: 'email', to: email, template: 'registration_confirmation', vars: { name: guest.name } });
  await createSession(res, 'guest', guest.id);
  res.redirect('/rooms?welcome=1');
});

router.post('/verify-email/resend', async (req, res) => {
  const email = (req.body.email || '').trim().toLowerCase();
  try { await otp.issueOtp(email, 'verify_email'); } catch (err) {
    return res.status(429).render('verify-email', { title: 'Verify your email', email, error: err.message });
  }
  res.redirect('/verify-email?email=' + encodeURIComponent(email) + '&sent=1');
});

router.get('/login', (req, res) => {
  if (req.guest) return res.redirect('/rooms');
  res.render('login', { title: 'Log in', error: null, next: req.query.next || '' });
});

router.post('/login', async (req, res) => {
  const email = (req.body.email || '').trim().toLowerCase();
  const [[guest]] = await pool.query('SELECT * FROM guests WHERE email = ?', [email]);
  const ok = guest && guest.password_hash !== 'RESET_REQUIRED' && await verifyPassword(req.body.password || '', guest.password_hash);
  await logLogin(req, email, !!ok, guest ? guest.id : null);
  if (!ok) return res.status(401).render('login', { title: 'Log in', error: 'Wrong email or password.', next: req.body.next || '' });
  if (!guest.email_verified_at) {
    try { await otp.issueOtp(email, 'verify_email'); } catch { /* rate limit: still send them to verify page */ }
    return res.redirect('/verify-email?email=' + encodeURIComponent(email));
  }
  await createSession(res, 'guest', guest.id);
  const next = req.body.next && req.body.next.startsWith('/') ? req.body.next : '/rooms';
  res.redirect(next);
});

router.get('/logout', async (req, res) => { await destroySession(req, res, 'guest'); res.redirect('/'); });
router.post('/logout', async (req, res) => { await destroySession(req, res, 'guest'); res.redirect('/'); });

router.get('/forgot', (req, res) => res.render('forgot', { title: 'Reset your password', error: null, sent: false, email: '' }));

router.post('/forgot', async (req, res) => {
  const email = (req.body.email || '').trim().toLowerCase();
  const [[guest]] = await pool.query('SELECT id FROM guests WHERE email = ?', [email]);
  // Always show the same response, account or not (no email enumeration).
  if (guest) { try { await otp.issueOtp(email, 'reset_password'); } catch { /* rate-limited: same public response */ } }
  res.render('forgot', { title: 'Reset your password', error: null, sent: true, email });
});

router.post('/reset-password', async (req, res) => {
  const email = (req.body.email || '').trim().toLowerCase();
  const { code, password } = req.body;
  if (!password || String(password).length < 8) {
    return res.status(400).render('forgot', { title: 'Reset your password', error: 'Password must be at least 8 characters.', sent: true, email });
  }
  const result = await otp.verifyOtp(email, 'reset_password', code || '');
  if (!result.ok) return res.status(400).render('forgot', { title: 'Reset your password', error: result.error, sent: true, email });
  const [[guest]] = await pool.query('SELECT * FROM guests WHERE email = ?', [email]);
  const hash = await hashPassword(password);
  await pool.query('UPDATE guests SET password_hash = ?, email_verified_at = COALESCE(email_verified_at, NOW()) WHERE id = ?', [hash, guest.id]);
  await pool.query("DELETE FROM sessions WHERE actor_type = 'guest' AND actor_id = ?", [guest.id]);
  await notify.send({ channel: 'email', to: email, template: 'security_alert', vars: { name: guest.name, event: 'Your password was reset' } });
  res.redirect('/login?reset=1');
});

router.get('/account', requireGuest, async (req, res) => {
  res.render('account', { title: 'My account', error: null, saved: req.query.saved === '1' });
});

router.post('/account', requireGuest, async (req, res) => {
  await pool.query('UPDATE guests SET name = ?, phone = ? WHERE id = ?', [(req.body.name || '').trim(), (req.body.phone || '').trim(), req.guest.id]);
  res.redirect('/account?saved=1');
});

router.post('/account/password', requireGuest, async (req, res) => {
  const ok = await verifyPassword(req.body.current_password || '', req.guest.password_hash);
  if (!ok) return res.status(400).render('account', { title: 'My account', error: 'Current password is not correct.', saved: false });
  if (!req.body.new_password || String(req.body.new_password).length < 8) {
    return res.status(400).render('account', { title: 'My account', error: 'New password must be at least 8 characters.', saved: false });
  }
  const hash = await hashPassword(req.body.new_password);
  await pool.query('UPDATE guests SET password_hash = ? WHERE id = ?', [hash, req.guest.id]);
  await notify.send({ channel: 'email', to: req.guest.email, template: 'security_alert', vars: { name: req.guest.name, event: 'Your password was changed' } });
  res.redirect('/account?saved=1');
});

router.get('/my-bookings', requireGuest, async (req, res) => {
  const settings = await getSettings();
  const [bookings] = await pool.query(
    `SELECT b.*, r.name AS room_name, r.image_url FROM bookings b JOIN rooms r ON r.id = b.room_id
     WHERE b.guest_id = ? ORDER BY b.id DESC`, [req.guest.id]);
  for (const b of bookings) b.money = await payments.moneyState(b.id);
  res.render('my-bookings', { title: 'My bookings', settings, bookings });
});

// Guests cancel their own booking directly. If money was collected, a
// refund approval request is automatically created for Manager/Admin.
router.post('/my-bookings/:id/cancel', requireGuest, async (req, res) => {
  const [[b]] = await pool.query('SELECT b.*, r.name AS room_name FROM bookings b JOIN rooms r ON r.id = b.room_id WHERE b.id = ? AND b.guest_id = ?', [req.params.id, req.guest.id]);
  if (!b || !['pending', 'confirmed'].includes(b.status)) return res.redirect('/my-bookings');
  await pool.query("UPDATE bookings SET status = 'cancelled', cancelled_by = 'guest', cancellation_reason = ? WHERE id = ?",
    [(req.body.reason || '').slice(0, 300), b.id]);
  const money = await payments.moneyState(b.id);
  if (money.net > 0) {
    await pool.query(
      "INSERT INTO approval_requests (booking_id, request_type, requested_by_type, requested_by_id, reason, amount) VALUES (?, 'refund', 'guest', ?, 'Guest cancellation — refund of collected amount', ?)",
      [b.id, req.guest.id, money.net]);
  }
  const settings = await getSettings();
  await notify.send({
    channel: 'email', to: req.guest.email, template: 'booking_cancelled', bookingId: b.id,
    vars: { name: req.guest.name, booking_id: b.id, room: b.room_name, check_in: b.check_in, refund_note: money.net > 0 ? `A refund of ${money.net} is pending approval.` : 'No payment had been collected, so no refund is due.' },
  });
  res.redirect('/my-bookings?cancelled=1');
});

module.exports = router;
