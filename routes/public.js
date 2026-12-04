// Public guest website: home, facilities, room browsing, availability search.
// Browsing is free — login is only required to book (routes/bookings.js).
const express = require('express');
const { pool } = require('../lib/db');
const { searchAvailable } = require('../lib/availability');
const { getSettings } = require('../lib/settings');

const router = express.Router();

router.get('/', async (req, res) => {
  const settings = await getSettings();
  const [facilities] = await pool.query('SELECT * FROM facilities WHERE is_active = 1 ORDER BY sort_order, id');
  const featured = await searchAvailable({});
  res.render('index', {
    title: `${settings.hotel_name} — Book your stay`,
    settings, facilities, rooms: featured.slice(0, 3),
    today: new Date().toISOString().slice(0, 10),
  });
});

router.get('/rooms', async (req, res) => {
  const settings = await getSettings();
  const { check_in, check_out, adults, children } = req.query;
  const rooms = await searchAvailable({
    checkIn: check_in, checkOut: check_out,
    adults: Number(adults || 1), children: Number(children || 0),
  });
  res.render('rooms', {
    title: `Rooms — ${settings.hotel_name}`, settings, rooms,
    query: req.query, today: new Date().toISOString().slice(0, 10),
  });
});

// Development-only demo inbox: shows demo-mode notifications (incl. OTP
// codes) for one email address, so flows are testable before a real email/
// WhatsApp provider is configured. Disabled when NOTIFY_MODE=live.
router.get('/demo-inbox', async (req, res) => {
  if (process.env.NOTIFY_MODE === 'live') return res.status(404).render('error', { title: 'Not available', message: 'Demo inbox is disabled in live mode.' });
  const email = (req.query.email || '').trim();
  let messages = [];
  if (email) {
    const [rows] = await pool.query('SELECT * FROM notifications WHERE recipient = ? ORDER BY id DESC LIMIT 20', [email]);
    messages = rows;
  }
  res.render('demo-inbox', { title: 'Demo inbox (development only)', email, messages });
});

module.exports = router;
