// Availability engine + pricing.
// A room is bookable for [check_in, check_out) when: not archived, status is
// not maintenance/out_of_service, party fits max_adults/max_children, and no
// blocking booking overlaps. Blocking statuses: pending, confirmed,
// checked_in. Creation runs in a transaction that locks the room row
// (SELECT ... FOR UPDATE) so simultaneous requests cannot both succeed.
const { pool, withTransaction } = require('./db');
const { getSettings } = require('./settings');

const BLOCKING = ['pending', 'confirmed', 'checked_in'];

function nightsBetween(checkIn, checkOut) {
  return Math.round((new Date(checkOut + 'T00:00:00') - new Date(checkIn + 'T00:00:00')) / 86400000);
}

async function quote(room, checkIn, checkOut) {
  const settings = await getSettings();
  const nights = nightsBetween(checkIn, checkOut);
  const base = nights * Number(room.price);
  const tax = Math.round(base * Number(settings.tax_percent || 0)) / 100;
  return { nights, base, tax, total: base + tax, taxPercent: Number(settings.tax_percent || 0) };
}

async function searchAvailable({ checkIn, checkOut, adults = 1, children = 0 } = {}) {
  let sql = `SELECT * FROM rooms WHERE archived_at IS NULL AND status NOT IN ('maintenance','out_of_service')
             AND max_adults >= ? AND max_children >= ?`;
  const params = [adults, children];
  if (checkIn && checkOut) {
    sql += ` AND id NOT IN (SELECT room_id FROM bookings WHERE status IN ('pending','confirmed','checked_in')
             AND check_in < ? AND check_out > ?)`;
    params.push(checkOut, checkIn);
  }
  sql += ' ORDER BY price ASC';
  const [rows] = await pool.query(sql, params);
  return rows;
}

async function getRoom(id) {
  const [[room]] = await pool.query('SELECT * FROM rooms WHERE id = ?', [id]);
  return room || null;
}

async function createBooking({ guest, roomId, checkIn, checkOut, adults, children }) {
  const settings = await getSettings();
  const nights = nightsBetween(checkIn, checkOut);
  if (!nights || nights < 1) throw new Error('Check-out must be after check-in.');
  const todayStr = new Date().toISOString().slice(0, 10);
  if (checkIn < todayStr) throw new Error('Check-in cannot be in the past.');

  return withTransaction(async (conn) => {
    const [[room]] = await conn.query('SELECT * FROM rooms WHERE id = ? FOR UPDATE', [roomId]);
    if (!room || room.archived_at) throw new Error('That room is no longer available.');
    if (['maintenance', 'out_of_service'].includes(room.status)) throw new Error('That room is not available for booking.');
    if (adults > room.max_adults) throw new Error(`This room allows at most ${room.max_adults} adult(s).`);
    if (children > room.max_children) throw new Error(`This room allows at most ${room.max_children} child(ren).`);
    const [[{ n }]] = await conn.query(
      `SELECT COUNT(*) AS n FROM bookings WHERE room_id = ? AND status IN ('pending','confirmed','checked_in')
       AND check_in < ? AND check_out > ?`,
      [roomId, checkOut, checkIn]
    );
    if (n > 0) throw new Error('Sorry — that room was just booked for those dates. Please try different dates.');
    const base = nights * Number(room.price);
    const tax = Math.round(base * Number(settings.tax_percent || 0)) / 100;
    const total = base + tax;
    const [ins] = await conn.query(
      `INSERT INTO bookings (guest_id, guest_name, guest_email, room_id, check_in, check_out, adults, children, guests,
        room_rate_snapshot, tax_amount, total_price, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed')`,
      [guest.id, guest.name, guest.email, roomId, checkIn, checkOut, adults, children, adults + children, room.price, tax, total]
    );
    return { id: ins.insertId, room, nights, base, tax, total, checkIn, checkOut, adults, children };
  });
}

module.exports = { nightsBetween, quote, searchAvailable, getRoom, createBooking, BLOCKING };
