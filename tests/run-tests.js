// Aurora Hotel v2 — integration test suite.
// Boots the real app against a throwaway MySQL database (hotel_test),
// drives it over HTTP, and checks auth, RBAC, booking engine, concurrency,
// payments, refunds, approvals, reports and v1 regressions.
//   npm test
require('dotenv').config();
const { spawn, execSync } = require('child_process');
const path = require('path');

const PORT = 3100;
const BASE = `http://127.0.0.1:${PORT}`;
const DB = 'hotel_test';
const env = { ...process.env, DB_NAME: DB, DB_PASSWORD: process.env.DB_PASSWORD || 'aurora_dev_pw', DB_USER: process.env.DB_USER || 'aurora', DB_HOST: '127.0.0.1', PORT: String(PORT), NOTIFY_MODE: 'demo' };

let passed = 0, failed = 0;
const failures = [];
function check(name, cond, extra = '') {
  if (cond) { passed++; console.log('  PASS', name); }
  else { failed++; failures.push(name + ' ' + extra); console.log('  FAIL', name, extra); }
}

function client() {
  const jar = new Map();
  async function req(method, url, body) {
    const headers = {};
    if (jar.size) headers.cookie = [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
    let payload;
    if (body) { headers['content-type'] = 'application/x-www-form-urlencoded'; payload = new URLSearchParams(body).toString(); }
    const res = await fetch(BASE + url, { method, headers, body: payload, redirect: 'manual' });
    for (const c of res.headers.getSetCookie ? res.headers.getSetCookie() : []) {
      const [pair] = c.split(';'); const i = pair.indexOf('=');
      const k = pair.slice(0, i).trim(), v = pair.slice(i + 1).trim();
      if (v) jar.set(k, v); else jar.delete(k);
    }
    return { status: res.status, location: res.headers.get('location') || '', text: await res.text() };
  }
  return { get: (u) => req('GET', u), post: (u, b) => req('POST', u, b || {}) };
}

async function waitUp() {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/'); if (r.ok) return; } catch { /* not up */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('Server did not start');
}

(async () => {
  console.log('Setting up test database…');
  execSync(`mysql -h127.0.0.1 -uaurora -p${env.DB_PASSWORD} -e "DROP DATABASE IF EXISTS ${DB};"`, { stdio: 'pipe' });
  execSync('node scripts/setup-db.js', { env, stdio: 'pipe', cwd: path.join(__dirname, '..') });

  Object.assign(process.env, { DB_NAME: DB, DB_PASSWORD: env.DB_PASSWORD, DB_USER: 'aurora', DB_HOST: '127.0.0.1' });
  const { pool } = require('../lib/db');
  const { hashPassword } = require('../lib/password');
  // Seed staff directly (admin via the real one-time script path is tested in shell; here direct insert for speed)
  const adminHash = await hashPassword('admin12345');
  await pool.query("INSERT INTO staff_users (name, email, password_hash, role, must_change_password) VALUES ('Admin', 'admin@test.local', ?, 'admin', 0)", [adminHash]);

  console.log('Starting server…');
  const server = spawn('node', ['index.js'], { env, cwd: path.join(__dirname, '..'), stdio: 'pipe' });
  server.stderr.on('data', (d) => process.stderr.write('[server] ' + d));
  try {
    await waitUp();

    // ── Public / regression ──────────────────────────────────────────────
    console.log('\nPublic pages + v1 regression');
    const pub = client();
    let r = await pub.get('/');
    check('home loads', r.status === 200);
    check('home shows facilities section', r.text.includes('Facilities'));
    check('home shows a facility', r.text.includes('Swimming Pool'));
    r = await pub.get('/rooms');
    check('rooms list loads with 6 rooms', r.status === 200 && (r.text.match(/Book this room/g) || []).length >= 6);
    r = await pub.get('/your-hotels');
    check('/your-hotels redirects to /my-bookings', r.status === 302 && r.location.includes('/my-bookings'));
    r = await pub.get('/admin-login');
    check('/admin-login redirects to /management/login', r.status === 302 && r.location.includes('/management/login'));
    r = await pub.get('/rooms/1/book');
    check('booking page requires guest login', r.status === 302 && r.location.includes('/login'));
    r = await pub.get('/management');
    check('management requires staff login', r.status === 302 && r.location.includes('/management/login'));

    // ── Guest registration + OTP verification ────────────────────────────
    console.log('\nGuest auth + OTP');
    const g1 = client();
    r = await g1.post('/register', { name: 'Test Guest', email: 'guest1@test.local', phone: '+919999999999', password: 'guest12345' });
    check('register redirects to verify', r.status === 302 && r.location.includes('/verify-email'));
    r = await g1.post('/login', { email: 'guest1@test.local', password: 'guest12345' });
    check('unverified guest is sent to verification', r.status === 302 && r.location.includes('/verify-email'));
    const [[notif]] = await pool.query("SELECT body FROM notifications WHERE recipient = 'guest1@test.local' AND template_key = 'otp_code' ORDER BY id DESC LIMIT 1");
    const code = notif.body.match(/\b(\d{6})\b/)[1];
    r = await g1.post('/verify-email', { email: 'guest1@test.local', code: '000000' === code ? '111111' : '000000' });
    check('wrong OTP rejected', r.status === 400);
    r = await g1.post('/verify-email', { email: 'guest1@test.local', code });
    check('correct OTP verifies + logs in', r.status === 302 && r.location.includes('/rooms'));
    const [[guestRow]] = await pool.query("SELECT * FROM guests WHERE email = 'guest1@test.local'");
    check('password stored hashed (scrypt)', guestRow.password_hash.startsWith('s1$'));
    check('email marked verified', !!guestRow.email_verified_at);
    const bad = client();
    r = await bad.post('/login', { email: 'guest1@test.local', password: 'wrong-password' });
    check('wrong guest password refused (401)', r.status === 401);
    const [[failedLog]] = await pool.query("SELECT COUNT(*) AS n FROM login_logs WHERE email = 'guest1@test.local' AND success = 0");
    check('failed login is logged', failedLog.n >= 1);

    // OTP rate limit: 3 codes/hour — register used 1, login resend 1, now ask 3 more
    const rl = client();
    await rl.post('/verify-email/resend', { email: 'guest1@test.local' }); // 3rd code (may be allowed)
    r = await rl.post('/verify-email/resend', { email: 'guest1@test.local' }); // beyond limit
    check('OTP rate limit blocks extra codes (429)', r.status === 429 || r.text.includes('Too many codes'));

    // ── Booking engine ───────────────────────────────────────────────────
    console.log('\nBooking engine');
    const IN = '2027-03-10', OUT = '2027-03-12'; // 2 nights, Deluxe King id=2, 5499/night, tax 12%
    r = await g1.post('/rooms/2/book', { check_in: IN, check_out: OUT, adults: 2, children: 0 });
    check('booking created + confirmation shown', r.status === 200 && r.text.includes('Booking confirmed'));
    const [[bk]] = await pool.query('SELECT * FROM bookings WHERE guest_id = ? ORDER BY id DESC LIMIT 1', [guestRow.id]);
    check('booking total = 2 x 5499 + 12% tax = 12317.76', bk && Math.abs(Number(bk.total_price) - 12317.76) < 0.01, bk ? 'got ' + bk.total_price : 'no booking');
    check('booking status confirmed', bk && bk.status === 'confirmed');
    check('rate snapshot saved', bk && Number(bk.room_rate_snapshot) === 5499);

    const g2 = client();
    await g2.post('/register', { name: 'Second Guest', email: 'guest2@test.local', password: 'guest12345' });
    const [[n2]] = await pool.query("SELECT body FROM notifications WHERE recipient = 'guest2@test.local' AND template_key = 'otp_code' ORDER BY id DESC LIMIT 1");
    await g2.post('/verify-email', { email: 'guest2@test.local', code: n2.body.match(/\b(\d{6})\b/)[1] });
    r = await g2.post('/rooms/2/book', { check_in: '2027-03-11', check_out: '2027-03-13', adults: 2, children: 0 });
    check('overlapping booking rejected', r.status === 400 && r.text.includes('just booked'));
    r = await g2.post('/rooms/2/book', { check_in: '2027-03-12', check_out: '2027-03-13', adults: 5, children: 0 });
    check('occupancy limit enforced (5 adults in 2-adult room)', r.status === 400);
    r = await g2.post('/rooms/2/book', { check_in: '2027-03-13', check_out: '2027-03-12', adults: 1, children: 0 });
    check('check-out before check-in rejected', r.status === 400);

    // Concurrency: 5 guests race for room 3 on the same dates — exactly 1 wins
    console.log('\nConcurrent booking (race)');
    const racers = [];
    for (let i = 0; i < 5; i++) {
      const c = client(); const email = `racer${i}@test.local`;
      await c.post('/register', { name: 'Racer ' + i, email, password: 'guest12345' });
      const [[n]] = await pool.query("SELECT body FROM notifications WHERE recipient = ? AND template_key = 'otp_code' ORDER BY id DESC LIMIT 1", [email]);
      await c.post('/verify-email', { email, code: n.body.match(/\b(\d{6})\b/)[1] });
      racers.push(c);
    }
    const results = await Promise.all(racers.map((c) => c.post('/rooms/3/book', { check_in: '2027-04-01', check_out: '2027-04-03', adults: 2, children: 0 })));
    const wins = results.filter((x) => x.status === 200).length;
    check('exactly 1 of 5 simultaneous bookings succeeds', wins === 1, 'wins=' + wins);
    const [[raceCount]] = await pool.query("SELECT COUNT(*) AS n FROM bookings WHERE room_id = 3 AND check_in = '2027-04-01' AND status IN ('pending','confirmed','checked_in')");
    check('database holds exactly 1 race booking', raceCount.n === 1);

    // ── Staff + RBAC ─────────────────────────────────────────────────────
    console.log('\nStaff auth + RBAC');
    const admin = client();
    r = await admin.post('/management/login', { email: 'admin@test.local', password: 'wrong' });
    check('staff wrong password refused', r.status === 401);
    r = await admin.post('/management/login', { email: 'admin@test.local', password: 'admin12345' });
    check('admin login works', r.status === 302);
    r = await admin.get('/management');
    check('admin dashboard loads', r.status === 200 && r.text.includes('Occupancy'));
    r = await admin.post('/management/staff/new', { name: 'Mgr', email: 'mgr@test.local', password: 'manager123', role: 'manager' });
    check('admin creates manager', r.status === 302);
    r = await admin.post('/management/staff/new', { name: 'Rec', email: 'rec@test.local', password: 'reception123', role: 'reception' });
    check('admin creates reception', r.status === 302);
    r = await admin.post('/management/staff/new', { name: 'Bad', email: 'bad@test.local', password: 'password123', role: 'superuser' });
    check('invalid role rejected', r.status === 400);

    const mgr = client();
    await mgr.post('/management/login', { email: 'mgr@test.local', password: 'manager123' });
    r = await mgr.get('/management/change-password');
    check('new staff must change password (page reachable)', r.status === 200);
    await mgr.post('/management/change-password', { current_password: 'manager123', new_password: 'manager456' });
    r = await mgr.get('/management/reports');
    check('manager can view reports', r.status === 200);
    r = await mgr.get('/management/staff');
    check('manager CANNOT view staff management (403)', r.status === 403);
    r = await mgr.get('/management/settings');
    check('manager CANNOT view settings (403)', r.status === 403);

    const rec = client();
    await rec.post('/management/login', { email: 'rec@test.local', password: 'reception123' });
    await rec.post('/management/change-password', { current_password: 'reception123', new_password: 'reception456' });
    r = await rec.get('/management');
    check('reception dashboard loads', r.status === 200);
    r = await rec.get('/management/reports');
    check('reception CANNOT view reports (403)', r.status === 403);
    r = await rec.post(`/management/bookings/${bk.id}/refund`, { amount: 10, ref: 'x' });
    const [[refundReq]] = await pool.query("SELECT COUNT(*) AS n FROM approval_requests WHERE booking_id = ? AND request_type = 'refund'", [bk.id]);
    check('reception refund becomes an approval request, not a ledger entry', refundReq.n >= 1);
    r = await rec.post('/management/rooms/new', { name: 'Nope', price: 100, max_adults: 1, max_children: 0 });
    check('reception CANNOT create rooms (403)', r.status === 403);

    // Reception cancellation -> approval request; manager approves
    r = await rec.post(`/management/bookings/${bk.id}/cancel`, { reason: 'Guest asked at desk' });
    check('reception cancel creates request (booking untouched)', r.status === 302);
    const [[bkAfterReq]] = await pool.query('SELECT status FROM bookings WHERE id = ?', [bk.id]);
    check('booking still confirmed after reception request', bkAfterReq.status === 'confirmed');
    const [[appr]] = await pool.query("SELECT * FROM approval_requests WHERE booking_id = ? AND request_type = 'cancellation' ORDER BY id DESC LIMIT 1", [bk.id]);
    check('cancellation approval request exists (pending)', !!appr && appr.status === 'pending');
    r = await mgr.post(`/management/approvals/${appr.id}/decide`, { decision: 'approve' });
    const [[bkAfterApprove]] = await pool.query('SELECT status FROM bookings WHERE id = ?', [bk.id]);
    check('manager approval cancels the booking', bkAfterApprove.status === 'cancelled');

    // ── Payments + refunds + lifecycle (fresh booking) ───────────────────
    console.log('\nPayments, refunds, lifecycle');
    r = await g1.post('/rooms/4/book', { check_in: '2027-05-10', check_out: '2027-05-11', adults: 2, children: 1 });
    check('second booking created (family room)', r.status === 200);
    const [[bk2]] = await pool.query('SELECT * FROM bookings WHERE guest_id = ? AND room_id = 4 ORDER BY id DESC LIMIT 1', [guestRow.id]);
    r = await mgr.post(`/management/bookings/${bk2.id}/collect`, { amount: 4000, ref: 'card-42' });
    check('manager records collection', r.status === 302);
    r = await mgr.post(`/management/bookings/${bk2.id}/collect`, { amount: 4398.88, ref: 'cash' });
    const payments = require('../lib/payments');
    let money = await payments.moneyState(bk2.id);
    check('money state: collected full total, due 0', Math.abs(money.net - Number(bk2.total_price)) < 0.01 && money.due < 0.01, JSON.stringify(money));
    r = await mgr.post(`/management/bookings/${bk2.id}/refund`, { amount: 1000, ref: 'refund-1' });
    money = await payments.moneyState(bk2.id);
    check('refund reduces net collected', Math.abs(money.net - (Number(bk2.total_price) - 1000)) < 0.01, JSON.stringify(money));
    const [[ledgerCount]] = await pool.query('SELECT COUNT(*) AS n FROM payments WHERE booking_id = ?', [bk2.id]);
    check('ledger is append-only (3 rows: 2 collections + 1 refund)', ledgerCount.n === 3);
    r = await mgr.post(`/management/bookings/${bk2.id}/refund`, { amount: 999999, ref: 'too much' });
    money = await payments.moneyState(bk2.id);
    check('refund above collected amount refused', Math.abs(money.refunded - 1000) < 0.01);

    r = await rec.post(`/management/bookings/${bk2.id}/checkin`, {});
    const [[bk2b]] = await pool.query('SELECT status FROM bookings WHERE id = ?', [bk2.id]);
    const [[room4]] = await pool.query('SELECT status FROM rooms WHERE id = 4');
    check('check-in sets booking checked_in + room occupied', bk2b.status === 'checked_in' && room4.status === 'occupied');
    r = await rec.post(`/management/bookings/${bk2.id}/checkout`, {});
    const [[bk2c]] = await pool.query('SELECT status FROM bookings WHERE id = ?', [bk2.id]);
    const [[room4b]] = await pool.query('SELECT status FROM rooms WHERE id = 4');
    check('check-out sets booking checked_out + room available', bk2c.status === 'checked_out' && room4b.status === 'available');

    // Room archive (never delete) + maintenance blocks booking
    const [[room6]] = await pool.query('SELECT * FROM rooms WHERE id = 6');
    r = await mgr.post('/management/rooms/6/archive', {});
    const [[room6b]] = await pool.query('SELECT archived_at FROM rooms WHERE id = 6');
    check('room archived, row still exists', !!room6b.archived_at);
    r = await g1.post('/rooms/6/book', { check_in: '2027-06-01', check_out: '2027-06-02', adults: 1, children: 0 });
    check('archived room cannot be booked', r.status === 404 || r.status === 400);
    await mgr.post('/management/rooms/6/unarchive', {});

    // ── Reports + notifications ──────────────────────────────────────────
    console.log('\nReports + notifications');
    r = await mgr.get('/management/reports');
    check('reports page loads', r.status === 200);
    check('reports show net collected (not booking value) figures', r.text.includes('Money collected (net)'));
    const [[notifCount]] = await pool.query("SELECT COUNT(*) AS n FROM notifications WHERE status = 'demo'");
    check('notifications logged as demo (never sent)', notifCount.n >= 3, 'demo=' + notifCount.n);
    const [[sentCount]] = await pool.query("SELECT COUNT(*) AS n FROM notifications WHERE status = 'sent'");
    check('zero notifications claim sent in demo mode', sentCount.n === 0);
    r = await mgr.get('/management/notifications');
    check('notification log page loads + labels demo', r.status === 200 && r.text.includes('demo mode'));
    const [[auditCount]] = await pool.query('SELECT COUNT(*) AS n FROM audit_logs');
    check('audit log has management actions', auditCount.n >= 5, 'audit=' + auditCount.n);

    // Guest self-cancellation
    r = await g1.post('/rooms/5/book', { check_in: '2027-07-01', check_out: '2027-07-02', adults: 1, children: 0 });
    const [[bk3]] = await pool.query('SELECT * FROM bookings WHERE guest_id = ? AND room_id = 5 ORDER BY id DESC LIMIT 1', [guestRow.id]);
    r = await g1.post(`/my-bookings/${bk3.id}/cancel`, { reason: 'Plans changed' });
    const [[bk3b]] = await pool.query('SELECT status FROM bookings WHERE id = ?', [bk3.id]);
    check('guest can cancel own booking', bk3b.status === 'cancelled');
    r = await g1.get('/my-bookings');
    check('my bookings page loads', r.status === 200 && r.text.includes('Executive Room'));

    // Password reset via OTP
    console.log('\nPassword reset');
    await pub.post('/forgot', { email: 'guest1@test.local' });
    const [[nReset]] = await pool.query("SELECT body FROM notifications WHERE recipient = 'guest1@test.local' AND template_key = 'otp_code' ORDER BY id DESC LIMIT 1");
    r = await pub.post('/reset-password', { email: 'guest1@test.local', code: nReset.body.match(/\b(\d{6})\b/)[1], password: 'newguest123' });
    check('OTP password reset works', r.status === 302 && r.location.includes('/login'));
    const g1b = client();
    r = await g1b.post('/login', { email: 'guest1@test.local', password: 'newguest123' });
    check('login with new password works', r.status === 302);
  } finally {
    server.kill();
    await pool.end();
  }

  console.log(`\n=== ${passed} passed, ${failed} failed ===`);
  if (failures.length) { console.log('Failures:'); failures.forEach((f) => console.log(' -', f)); }
  process.exit(failed ? 1 : 0);
})().catch((err) => { console.error('Test suite crashed:', err); process.exit(2); });
