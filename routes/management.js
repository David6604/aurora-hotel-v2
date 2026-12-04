// Management portal — /management/*. Completely separate from the guest
// site. Every route is behind staff session + server-side RBAC checks.
const express = require('express');
const { pool } = require('../lib/db');
const { hashPassword, verifyPassword } = require('../lib/password');
const { createSession, destroySession } = require('../lib/session');
const { requireStaff, requirePermission } = require('../lib/rbac');
const availability = require('../lib/availability');
const payments = require('../lib/payments');
const reports = require('../lib/reports');
const audit = require('../lib/audit');
const notify = require('../lib/notify');
const otp = require('../lib/otp');
const { getSettings, updateSettings, fmt } = require('../lib/settings');

const router = express.Router();
const view = (name) => 'management/' + name;

// ── Auth ───────────────────────────────────────────────────────────────────
router.get('/login', (req, res) => {
  if (req.staff) return res.redirect('/management');
  res.render(view('login'), { title: 'Management login', error: null });
});

router.post('/login', async (req, res) => {
  const email = (req.body.email || '').trim().toLowerCase();
  const [[user]] = await pool.query('SELECT * FROM staff_users WHERE email = ?', [email]);
  const ok = user && user.is_active && await verifyPassword(req.body.password || '', user.password_hash);
  await pool.query('INSERT INTO login_logs (actor_type, actor_id, email, success, ip, user_agent) VALUES (\'staff\', ?, ?, ?, ?, ?)',
    [user ? user.id : null, email, ok ? 1 : 0, req.ip || '', (req.headers['user-agent'] || '').slice(0, 300)]);
  if (!ok) {
    if (user) {
      const [[{ n }]] = await pool.query("SELECT COUNT(*) AS n FROM login_logs WHERE actor_type='staff' AND email = ? AND success = 0 AND created_at > DATE_SUB(NOW(), INTERVAL 1 HOUR)", [email]);
      if (n >= 5) {
        await notify.send({ channel: 'email', to: email, template: 'security_alert', vars: { name: user.name, event: 'There were repeated failed login attempts' } });
      }
    }
    return res.status(401).render(view('login'), { title: 'Management login', error: 'Wrong email or password.' });
  }
  await pool.query('UPDATE staff_users SET last_login_at = NOW() WHERE id = ?', [user.id]);
  await createSession(res, 'staff', user.id, user.role);
  res.redirect(user.must_change_password ? '/management/change-password' : '/management');
});

router.get('/logout', async (req, res) => { await destroySession(req, res, 'staff'); res.redirect('/management/login'); });
router.post('/logout', async (req, res) => { await destroySession(req, res, 'staff'); res.redirect('/management/login'); });

router.get('/change-password', requireStaff, (req, res) => {
  res.render(view('change-password'), { title: 'Change password', error: null, staff: req.staff });
});
router.post('/change-password', requireStaff, async (req, res) => {
  const ok = await verifyPassword(req.body.current_password || '', req.staff.password_hash);
  if (!ok) return res.status(400).render(view('change-password'), { title: 'Change password', error: 'Current password is not correct.', staff: req.staff });
  if (!req.body.new_password || String(req.body.new_password).length < 8) {
    return res.status(400).render(view('change-password'), { title: 'Change password', error: 'New password must be at least 8 characters.', staff: req.staff });
  }
  const hash = await hashPassword(req.body.new_password);
  await pool.query('UPDATE staff_users SET password_hash = ?, must_change_password = 0 WHERE id = ?', [hash, req.staff.id]);
  await audit.log(req, 'staff.password_change', 'staff_users', req.staff.id, 'Password changed');
  await notify.send({ channel: 'email', to: req.staff.email, template: 'security_alert', vars: { name: req.staff.name, event: 'Your staff password was changed' } });
  res.redirect('/management');
});

// Staff password reset via OTP (link from login page)
router.get('/forgot', (req, res) => res.render(view('forgot'), { title: 'Staff password reset', error: null, sent: false, email: '' }));
router.post('/forgot', async (req, res) => {
  const email = (req.body.email || '').trim().toLowerCase();
  const [[user]] = await pool.query('SELECT id FROM staff_users WHERE email = ? AND is_active = 1', [email]);
  if (user) { try { await otp.issueOtp(email, 'staff_reset'); } catch { /* same public response */ } }
  res.render(view('forgot'), { title: 'Staff password reset', error: null, sent: true, email });
});
router.post('/reset-password', async (req, res) => {
  const email = (req.body.email || '').trim().toLowerCase();
  if (!req.body.password || String(req.body.password).length < 8) {
    return res.status(400).render(view('forgot'), { title: 'Staff password reset', error: 'Password must be at least 8 characters.', sent: true, email });
  }
  const result = await otp.verifyOtp(email, 'staff_reset', req.body.code || '');
  if (!result.ok) return res.status(400).render(view('forgot'), { title: 'Staff password reset', error: result.error, sent: true, email });
  const hash = await hashPassword(req.body.password);
  await pool.query('UPDATE staff_users SET password_hash = ?, must_change_password = 0 WHERE email = ?', [hash, email]);
  await pool.query("DELETE FROM sessions WHERE actor_type = 'staff' AND actor_id = (SELECT id FROM staff_users WHERE email = ?)", [email]);
  res.redirect('/management/login?reset=1');
});

// ── Dashboard ──────────────────────────────────────────────────────────────
router.get('/', requireStaff, requirePermission('dashboard.view'), async (req, res) => {
  const settings = await getSettings();
  const daily = await reports.dailyAvailability(req.query.date);
  const revenue = await reports.revenueReport();
  const [[{ pendingApprovals }]] = await pool.query("SELECT COUNT(*) AS pendingApprovals FROM approval_requests WHERE status = 'pending'");
  const [todays] = await pool.query(
    `SELECT b.*, r.name AS room_name FROM bookings b JOIN rooms r ON r.id = b.room_id
     WHERE DATE(b.check_in) = ? OR DATE(b.check_out) = ? ORDER BY b.check_in LIMIT 20`, [daily.date, daily.date]);
  res.render(view('dashboard'), { title: 'Dashboard', staff: req.staff, settings, daily, revenue, pendingApprovals, todays, canReports: req.staff.role !== 'reception' });
});

// ── Rooms ──────────────────────────────────────────────────────────────────
router.get('/rooms', requireStaff, requirePermission('rooms.view'), async (req, res) => {
  const [rooms] = await pool.query('SELECT * FROM rooms ORDER BY archived_at IS NOT NULL, id');
  res.render(view('rooms'), { title: 'Rooms', staff: req.staff, rooms });
});
router.get('/rooms/new', requireStaff, requirePermission('rooms.create'), (req, res) => {
  res.render(view('room-form'), { title: 'Add a room', staff: req.staff, room: null, error: null });
});
router.post('/rooms/new', requireStaff, requirePermission('rooms.create'), async (req, res) => {
  const f = req.body;
  const [ins] = await pool.query(
    'INSERT INTO rooms (name, description, price, capacity, max_adults, max_children, image_url, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [f.name.trim(), f.description || '', Number(f.price), Number(f.max_adults) + Number(f.max_children), Number(f.max_adults), Number(f.max_children), f.image_url || '', f.status || 'available']);
  await audit.log(req, 'room.create', 'rooms', ins.insertId, f.name);
  res.redirect('/management/rooms');
});
router.get('/rooms/:id/edit', requireStaff, requirePermission('rooms.edit'), async (req, res) => {
  const [[room]] = await pool.query('SELECT * FROM rooms WHERE id = ?', [req.params.id]);
  if (!room) return res.redirect('/management/rooms');
  res.render(view('room-form'), { title: `Edit ${room.name}`, staff: req.staff, room, error: null });
});
router.post('/rooms/:id/edit', requireStaff, requirePermission('rooms.edit'), async (req, res) => {
  const f = req.body;
  await pool.query(
    'UPDATE rooms SET name = ?, description = ?, price = ?, capacity = ?, max_adults = ?, max_children = ?, image_url = ?, status = ? WHERE id = ?',
    [f.name.trim(), f.description || '', Number(f.price), Number(f.max_adults) + Number(f.max_children), Number(f.max_adults), Number(f.max_children), f.image_url || '', f.status || 'available', req.params.id]);
  await audit.log(req, 'room.edit', 'rooms', req.params.id, f.name);
  res.redirect('/management/rooms');
});
router.post('/rooms/:id/archive', requireStaff, requirePermission('rooms.archive'), async (req, res) => {
  await pool.query('UPDATE rooms SET archived_at = NOW() WHERE id = ?', [req.params.id]);
  await audit.log(req, 'room.archive', 'rooms', req.params.id, 'Room archived (never hard-deleted)');
  res.redirect('/management/rooms');
});
router.post('/rooms/:id/unarchive', requireStaff, requirePermission('rooms.archive'), async (req, res) => {
  await pool.query('UPDATE rooms SET archived_at = NULL WHERE id = ?', [req.params.id]);
  await audit.log(req, 'room.unarchive', 'rooms', req.params.id, '');
  res.redirect('/management/rooms');
});

// ── Bookings ───────────────────────────────────────────────────────────────
router.get('/bookings', requireStaff, requirePermission('bookings.view'), async (req, res) => {
  const status = req.query.status || '';
  let sql = 'SELECT b.*, r.name AS room_name FROM bookings b JOIN rooms r ON r.id = b.room_id';
  const params = [];
  if (status) { sql += ' WHERE b.status = ?'; params.push(status); }
  sql += ' ORDER BY b.id DESC LIMIT 200';
  const [bookings] = await pool.query(sql, params);
  res.render(view('bookings'), { title: 'Bookings', staff: req.staff, bookings, status });
});

router.get('/bookings/new', requireStaff, requirePermission('bookings.create'), async (req, res) => {
  const [rooms] = await pool.query("SELECT * FROM rooms WHERE archived_at IS NULL AND status NOT IN ('maintenance','out_of_service') ORDER BY price");
  res.render(view('booking-form'), { title: 'New booking (front desk)', staff: req.staff, rooms, error: null, today: new Date().toISOString().slice(0, 10) });
});
router.post('/bookings/new', requireStaff, requirePermission('bookings.create'), async (req, res) => {
  try {
    const booking = await availability.createBooking({
      guest: { id: null, name: (req.body.guest_name || '').trim(), email: (req.body.guest_email || '').trim() },
      roomId: Number(req.body.room_id), checkIn: req.body.check_in, checkOut: req.body.check_out,
      adults: Number(req.body.adults || 1), children: Number(req.body.children || 0),
    });
    await audit.log(req, 'booking.create.walkin', 'bookings', booking.id, `Walk-in booking for ${req.body.guest_name}`);
    res.redirect('/management/bookings/' + booking.id);
  } catch (err) {
    const [rooms] = await pool.query('SELECT * FROM rooms WHERE archived_at IS NULL ORDER BY price');
    res.status(400).render(view('booking-form'), { title: 'New booking (front desk)', staff: req.staff, rooms, error: err.message, today: new Date().toISOString().slice(0, 10) });
  }
});

router.get('/bookings/:id', requireStaff, requirePermission('bookings.view'), async (req, res) => {
  const [[b]] = await pool.query('SELECT b.*, r.name AS room_name, r.image_url FROM bookings b JOIN rooms r ON r.id = b.room_id WHERE b.id = ?', [req.params.id]);
  if (!b) return res.redirect('/management/bookings');
  const money = await payments.moneyState(b.id);
  const ledger = await payments.ledger(b.id);
  const [requests] = await pool.query('SELECT * FROM approval_requests WHERE booking_id = ? ORDER BY id DESC', [b.id]);
  res.render(view('booking-detail'), { title: `Booking #${b.id}`, staff: req.staff, booking: b, money, ledger, requests });
});

async function transition(req, res, id, fn) {
  const [[b]] = await pool.query('SELECT * FROM bookings WHERE id = ?', [id]);
  if (!b) return res.redirect('/management/bookings');
  await fn(b);
  res.redirect('/management/bookings/' + id);
}

router.post('/bookings/:id/confirm', requireStaff, requirePermission('bookings.edit'), (req, res) =>
  transition(req, res, req.params.id, async (b) => {
    if (b.status !== 'pending') return;
    await pool.query("UPDATE bookings SET status = 'confirmed' WHERE id = ?", [b.id]);
    await audit.log(req, 'booking.confirm', 'bookings', b.id, '');
  }));

router.post('/bookings/:id/checkin', requireStaff, requirePermission('checkin'), (req, res) =>
  transition(req, res, req.params.id, async (b) => {
    if (b.status !== 'confirmed') return;
    await pool.query("UPDATE bookings SET status = 'checked_in', checked_in_at = NOW(), checked_in_by = ? WHERE id = ?", [req.staff.id, b.id]);
    await pool.query("UPDATE rooms SET status = 'occupied' WHERE id = ?", [b.room_id]);
    await audit.log(req, 'booking.checkin', 'bookings', b.id, '');
  }));

router.post('/bookings/:id/checkout', requireStaff, requirePermission('checkout'), (req, res) =>
  transition(req, res, req.params.id, async (b) => {
    if (b.status !== 'checked_in') return;
    await pool.query("UPDATE bookings SET status = 'checked_out', checked_out_at = NOW(), checked_out_by = ? WHERE id = ?", [req.staff.id, b.id]);
    await pool.query("UPDATE rooms SET status = 'available' WHERE id = ? AND status = 'occupied'", [b.room_id]);
    await audit.log(req, 'booking.checkout', 'bookings', b.id, '');
  }));

router.post('/bookings/:id/no-show', requireStaff, requirePermission('bookings.edit'), (req, res) =>
  transition(req, res, req.params.id, async (b) => {
    if (b.status !== 'confirmed') return;
    await pool.query("UPDATE bookings SET status = 'no_show' WHERE id = ?", [b.id]);
    await audit.log(req, 'booking.no_show', 'bookings', b.id, '');
  }));

// Cancel: manager/admin directly; reception creates an approval request.
router.post('/bookings/:id/cancel', requireStaff, requirePermission('bookings.view'), async (req, res) => {
  const [[b]] = await pool.query('SELECT * FROM bookings WHERE id = ?', [req.params.id]);
  if (!b || !['pending', 'confirmed'].includes(b.status)) return res.redirect('/management/bookings/' + req.params.id);
  const { hasPermission } = require('../lib/rbac');
  if (hasPermission(req.staff.role, 'bookings.cancel')) {
    await pool.query("UPDATE bookings SET status = 'cancelled', cancelled_by = ?, cancellation_reason = ? WHERE id = ?",
      [`staff:${req.staff.id} (${req.staff.role})`, (req.body.reason || '').slice(0, 300), b.id]);
    await audit.log(req, 'booking.cancel', 'bookings', b.id, req.body.reason || '');
    const money = await payments.moneyState(b.id);
    if (money.net > 0) {
      await pool.query("INSERT INTO approval_requests (booking_id, request_type, requested_by_type, requested_by_id, reason, amount) VALUES (?, 'refund', 'staff', ?, 'Refund after staff cancellation', ?)",
        [b.id, req.staff.id, money.net]);
    }
    if (b.guest_email) await notify.send({ channel: 'email', to: b.guest_email, template: 'booking_cancelled', bookingId: b.id, vars: { name: b.guest_name, booking_id: b.id, room: b.room_id, check_in: b.check_in, refund_note: money.net > 0 ? 'A refund is pending approval.' : 'No payment had been collected.' } });
  } else {
    await pool.query("INSERT INTO approval_requests (booking_id, request_type, requested_by_type, requested_by_id, reason) VALUES (?, 'cancellation', 'staff', ?, ?)",
      [b.id, req.staff.id, (req.body.reason || 'Requested by reception').slice(0, 300)]);
    await audit.log(req, 'booking.cancel.request', 'bookings', b.id, 'Reception requested cancellation');
  }
  res.redirect('/management/bookings/' + b.id);
});

// Assign a different room (must be free for the same dates)
router.post('/bookings/:id/assign-room', requireStaff, requirePermission('bookings.assignRoom'), async (req, res) => {
  const [[b]] = await pool.query('SELECT * FROM bookings WHERE id = ?', [req.params.id]);
  const newRoom = Number(req.body.room_id);
  if (b && newRoom && newRoom !== b.room_id) {
    const [[{ n }]] = await pool.query(
      "SELECT COUNT(*) AS n FROM bookings WHERE room_id = ? AND id != ? AND status IN ('pending','confirmed','checked_in') AND check_in < ? AND check_out > ?",
      [newRoom, b.id, b.check_out, b.check_in]);
    if (n === 0) {
      await pool.query('UPDATE bookings SET room_id = ? WHERE id = ?', [newRoom, b.id]);
      await audit.log(req, 'booking.assign_room', 'bookings', b.id, `Room ${b.room_id} -> ${newRoom}`);
    }
  }
  res.redirect('/management/bookings/' + req.params.id);
});

// ── Payments (append-only ledger) ──────────────────────────────────────────
router.post('/bookings/:id/collect', requireStaff, requirePermission('payments.collect'), async (req, res) => {
  const amount = Number(req.body.amount || 0);
  if (amount > 0) {
    await payments.payAtHotel.recordCollection({ bookingId: Number(req.params.id), amount, ref: (req.body.ref || '').slice(0, 120), createdBy: req.staff.id });
    await audit.log(req, 'payment.collect', 'bookings', req.params.id, `Collected ${amount} (pay-at-hotel)`);
  }
  res.redirect('/management/bookings/' + req.params.id);
});

// Refund: refunds.approve roles record it directly; others request approval.
router.post('/bookings/:id/refund', requireStaff, requirePermission('bookings.view'), async (req, res) => {
  const amount = Number(req.body.amount || 0);
  const { hasPermission } = require('../lib/rbac');
  if (amount <= 0) return res.redirect('/management/bookings/' + req.params.id);
  if (hasPermission(req.staff.role, 'refunds.approve')) {
    const money = await payments.moneyState(Number(req.params.id));
    if (amount > money.net) return res.redirect('/management/bookings/' + req.params.id + '?error=refund-exceeds');
    await payments.payAtHotel.refund({ bookingId: Number(req.params.id), amount, ref: (req.body.ref || '').slice(0, 120), createdBy: req.staff.id });
    await audit.log(req, 'payment.refund', 'bookings', req.params.id, `Refund ${amount}`);
    const [[b]] = await pool.query('SELECT * FROM bookings WHERE id = ?', [req.params.id]);
    if (b && b.guest_email) await notify.send({ channel: 'email', to: b.guest_email, template: 'refund_processed', bookingId: b.id, vars: { name: b.guest_name, amount, booking_id: b.id, ref: req.body.ref || 'front desk' } });
  } else {
    await pool.query("INSERT INTO approval_requests (booking_id, request_type, requested_by_type, requested_by_id, reason, amount) VALUES (?, 'refund', 'staff', ?, 'Refund requested', ?)",
      [req.params.id, req.staff.id, amount]);
    await audit.log(req, 'payment.refund.request', 'bookings', req.params.id, `Refund requested ${amount}`);
  }
  res.redirect('/management/bookings/' + req.params.id);
});

// ── Approvals ──────────────────────────────────────────────────────────────
router.get('/approvals', requireStaff, requirePermission('bookings.cancel.approve'), async (req, res) => {
  const [requests] = await pool.query(
    `SELECT a.*, b.guest_name, b.check_in, b.check_out, r.name AS room_name FROM approval_requests a
     JOIN bookings b ON b.id = a.booking_id JOIN rooms r ON r.id = b.room_id
     WHERE a.status = 'pending' ORDER BY a.id`);
  res.render(view('approvals'), { title: 'Pending approvals', staff: req.staff, requests });
});

router.post('/approvals/:id/decide', requireStaff, requirePermission('bookings.cancel.approve'), async (req, res) => {
  const [[a]] = await pool.query("SELECT * FROM approval_requests WHERE id = ? AND status = 'pending'", [req.params.id]);
  if (!a) return res.redirect('/management/approvals');
  const approve = req.body.decision === 'approve';
  await pool.query('UPDATE approval_requests SET status = ?, decided_by = ?, decided_at = NOW() WHERE id = ?',
    [approve ? 'approved' : 'rejected', req.staff.id, a.id]);
  await audit.log(req, approve ? 'approval.approve' : 'approval.reject', 'approval_requests', a.id, `${a.request_type} for booking ${a.booking_id}`);
  if (approve && a.request_type === 'cancellation') {
    await pool.query("UPDATE bookings SET status = 'cancelled', cancelled_by = ?, cancellation_reason = ? WHERE id = ? AND status IN ('pending','confirmed')",
      [`approved-by:${req.staff.id}`, a.reason, a.booking_id]);
    const money = await payments.moneyState(a.booking_id);
    if (money.net > 0) {
      await pool.query("INSERT INTO approval_requests (booking_id, request_type, requested_by_type, requested_by_id, reason, amount) VALUES (?, 'refund', 'staff', ?, 'Refund after approved cancellation', ?)",
        [a.booking_id, req.staff.id, money.net]);
    }
  }
  if (approve && a.request_type === 'refund' && a.amount) {
    const money = await payments.moneyState(a.booking_id);
    const amount = Math.min(Number(a.amount), money.net);
    if (amount > 0) await payments.payAtHotel.refund({ bookingId: a.booking_id, amount, ref: 'approved-request-' + a.id, createdBy: req.staff.id });
  }
  res.redirect('/management/approvals');
});

// ── Reports ────────────────────────────────────────────────────────────────
router.get('/reports', requireStaff, requirePermission('reports.revenue'), async (req, res) => {
  const settings = await getSettings();
  const revenue = await reports.revenueReport();
  const cancellations = await reports.cancellationReport();
  const daily = await reports.dailyAvailability(req.query.date);
  res.render(view('reports'), { title: 'Reports', staff: req.staff, settings, revenue, cancellations, daily });
});

// ── Staff (Admin only) ─────────────────────────────────────────────────────
router.get('/staff', requireStaff, requirePermission('staff.manage'), async (req, res) => {
  const [users] = await pool.query('SELECT * FROM staff_users ORDER BY id');
  res.render(view('staff'), { title: 'Staff accounts', staff: req.staff, users });
});
router.get('/staff/new', requireStaff, requirePermission('staff.manage'), (req, res) => {
  res.render(view('staff-form'), { title: 'Create staff account', staff: req.staff, user: null, error: null });
});
router.post('/staff/new', requireStaff, requirePermission('staff.manage'), async (req, res) => {
  try {
    if (!['admin', 'manager', 'reception'].includes(req.body.role)) throw new Error('Invalid role.');
    const hash = await hashPassword(req.body.password || '');
    if (!req.body.password || String(req.body.password).length < 8) throw new Error('Password must be at least 8 characters.');
    const [ins] = await pool.query('INSERT INTO staff_users (name, email, password_hash, role, created_by) VALUES (?, ?, ?, ?, ?)',
      [req.body.name.trim(), req.body.email.trim().toLowerCase(), hash, req.body.role, req.staff.id]);
    await audit.log(req, 'staff.create', 'staff_users', ins.insertId, `${req.body.email} as ${req.body.role}`);
    res.redirect('/management/staff');
  } catch (err) {
    res.status(400).render(view('staff-form'), { title: 'Create staff account', staff: req.staff, user: null, error: err.message });
  }
});
router.post('/staff/:id/update', requireStaff, requirePermission('staff.manage'), async (req, res) => {
  const role = ['admin', 'manager', 'reception'].includes(req.body.role) ? req.body.role : 'reception';
  await pool.query('UPDATE staff_users SET role = ?, is_active = ? WHERE id = ?', [role, req.body.is_active === '1' ? 1 : 0, req.params.id]);
  if (req.body.is_active !== '1') await pool.query("DELETE FROM sessions WHERE actor_type = 'staff' AND actor_id = ?", [req.params.id]);
  await audit.log(req, 'staff.update', 'staff_users', req.params.id, `role=${role} active=${req.body.is_active}`);
  res.redirect('/management/staff');
});

// ── Settings + facilities (hotel configuration) ────────────────────────────
router.get('/settings', requireStaff, requirePermission('settings.manage'), async (req, res) => {
  const settings = await getSettings();
  res.render(view('settings'), { title: 'Hotel settings', staff: req.staff, settings, saved: req.query.saved === '1' });
});
router.post('/settings', requireStaff, requirePermission('settings.manage'), async (req, res) => {
  await updateSettings(req.body);
  await audit.log(req, 'settings.update', 'settings', 1, Object.keys(req.body).join(','));
  res.redirect('/management/settings?saved=1');
});

router.get('/facilities', requireStaff, requirePermission('content.manage'), async (req, res) => {
  const [facilities] = await pool.query('SELECT * FROM facilities ORDER BY sort_order, id');
  res.render(view('facilities'), { title: 'Facilities & website content', staff: req.staff, facilities });
});
router.post('/facilities', requireStaff, requirePermission('content.manage'), async (req, res) => {
  const [ins] = await pool.query('INSERT INTO facilities (name, description, image_url, sort_order) VALUES (?, ?, ?, ?)',
    [req.body.name.trim(), req.body.description || '', req.body.image_url || '', Number(req.body.sort_order || 0)]);
  await audit.log(req, 'facility.create', 'facilities', ins.insertId, req.body.name);
  res.redirect('/management/facilities');
});
router.post('/facilities/:id/update', requireStaff, requirePermission('content.manage'), async (req, res) => {
  await pool.query('UPDATE facilities SET name = ?, description = ?, image_url = ?, is_active = ?, sort_order = ? WHERE id = ?',
    [req.body.name.trim(), req.body.description || '', req.body.image_url || '', req.body.is_active === '1' ? 1 : 0, Number(req.body.sort_order || 0), req.params.id]);
  await audit.log(req, 'facility.update', 'facilities', req.params.id, req.body.name);
  res.redirect('/management/facilities');
});
router.post('/facilities/:id/delete', requireStaff, requirePermission('content.manage'), async (req, res) => {
  await pool.query('DELETE FROM facilities WHERE id = ?', [req.params.id]);
  await audit.log(req, 'facility.delete', 'facilities', req.params.id, '');
  res.redirect('/management/facilities');
});

// ── Offers + notifications ─────────────────────────────────────────────────
router.get('/offers', requireStaff, requirePermission('offers.manage'), async (req, res) => {
  const [offers] = await pool.query('SELECT * FROM offers ORDER BY id DESC');
  res.render(view('offers'), { title: 'Offers', staff: req.staff, offers, sent: req.query.sent });
});
router.post('/offers', requireStaff, requirePermission('offers.manage'), async (req, res) => {
  const channels = Array.isArray(req.body.channels) ? req.body.channels.join(',') : (req.body.channels || 'email');
  const [ins] = await pool.query('INSERT INTO offers (title, body, channels, created_by) VALUES (?, ?, ?, ?)',
    [req.body.title.trim(), req.body.body || '', channels, req.staff.id]);
  await audit.log(req, 'offer.create', 'offers', ins.insertId, req.body.title);
  if (req.body.send_now === '1') {
    const [guests] = await pool.query('SELECT * FROM guests WHERE email_verified_at IS NOT NULL');
    for (const g of guests) {
      if (channels.includes('email')) await notify.send({ channel: 'email', to: g.email, template: 'offer', offerId: ins.insertId, vars: { name: g.name, title: req.body.title, body: req.body.body } });
      if (channels.includes('whatsapp') && g.phone) await notify.send({ channel: 'whatsapp', to: g.phone, template: 'offer', offerId: ins.insertId, vars: { name: g.name, title: req.body.title, body: req.body.body } });
    }
    await audit.log(req, 'offer.send', 'offers', ins.insertId, `Sent to ${guests.length} guests via ${channels} (demo mode)`);
    return res.redirect('/management/offers?sent=' + guests.length);
  }
  res.redirect('/management/offers');
});

router.get('/notifications', requireStaff, requirePermission('notifications.viewLog'), async (req, res) => {
  const rows = await notify.log();
  res.render(view('notifications'), { title: 'Notification log', staff: req.staff, rows });
});

router.get('/audit', requireStaff, requirePermission('audit.view'), async (req, res) => {
  const rows = await audit.recent();
  res.render(view('audit'), { title: 'Audit log', staff: req.staff, rows });
});

module.exports = router;
