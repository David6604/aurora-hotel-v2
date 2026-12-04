// Guest booking flow. Login is required here (and only here) — browsing
// stays public. Creation goes through the transactional availability engine.
const express = require('express');
const { requireGuest } = require('../lib/rbac');
const availability = require('../lib/availability');
const { getSettings, fmt } = require('../lib/settings');
const notify = require('../lib/notify');

const router = express.Router();

router.get('/rooms/:id/book', requireGuest, async (req, res) => {
  const room = await availability.getRoom(req.params.id);
  const settings = await getSettings();
  if (!room || room.archived_at) return res.status(404).render('error', { title: 'Room not found', message: 'That room does not exist.' });
  res.render('rooms-entry', {
    title: `Book ${room.name}`, settings, room, query: req.query, error: null,
    today: new Date().toISOString().slice(0, 10),
  });
});

router.post('/rooms/:id/book', requireGuest, async (req, res) => {
  const room = await availability.getRoom(req.params.id);
  const settings = await getSettings();
  if (!room) return res.status(404).render('error', { title: 'Room not found', message: 'That room does not exist.' });
  const { check_in, check_out } = req.body;
  const adults = Number(req.body.adults || 1);
  const children = Number(req.body.children || 0);
  try {
    const booking = await availability.createBooking({
      guest: req.guest, roomId: room.id, checkIn: check_in, checkOut: check_out, adults, children,
    });
    await notify.send({
      channel: 'email', to: req.guest.email, template: 'booking_confirmation', bookingId: booking.id,
      vars: { name: req.guest.name, room: room.name, check_in, check_out, total: fmt(booking.total, settings), booking_id: booking.id },
    });
    if (req.guest.phone) {
      await notify.send({
        channel: 'whatsapp', to: req.guest.phone, template: 'booking_confirmation', bookingId: booking.id,
        vars: { name: req.guest.name, room: room.name, check_in, check_out, total: fmt(booking.total, settings), booking_id: booking.id },
      });
    }
    res.render('booking-confirmation', {
      title: 'Booking confirmed', settings,
      booking: {
        id: booking.id, guest_name: req.guest.name, guest_email: req.guest.email,
        room: { name: room.name }, check_in, check_out, guests: adults + children,
        adults, children, nights: booking.nights, total_price: booking.total, tax_amount: booking.tax,
      },
    });
  } catch (err) {
    res.status(400).render('rooms-entry', {
      title: `Book ${room.name}`, settings, room, query: req.body, error: err.message,
      today: new Date().toISOString().slice(0, 10),
    });
  }
});

module.exports = router;
