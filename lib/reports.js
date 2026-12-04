// Reports — definitions fixed in Architecture v2 Section 7:
// - Booking value = total_price of non-cancelled bookings created in period.
// - Net revenue collected = collections in period − refunds in period
//   (from the payments ledger; pending money never counts).
// - Occupancy % = occupied room-nights / available room-nights for a day.
const { pool } = require('./db');

function periodRange(kind, offset = 0) {
  const now = new Date();
  const d = (dt) => dt.toISOString().slice(0, 10);
  if (kind === 'day') {
    const t = new Date(now); t.setDate(t.getDate() + offset);
    return { from: d(t), to: d(t) };
  }
  if (kind === 'week') {
    const t = new Date(now); const day = (t.getDay() + 6) % 7; // Monday start
    t.setDate(t.getDate() - day + offset * 7);
    const from = new Date(t); t.setDate(t.getDate() + 6);
    return { from: d(from), to: d(t) };
  }
  if (kind === 'month') {
    const from = new Date(now.getFullYear(), now.getMonth() + offset, 1);
    const to = new Date(now.getFullYear(), now.getMonth() + offset + 1, 0);
    return { from: d(from), to: d(to) };
  }
  const from = new Date(now.getFullYear() + offset, 0, 1);
  const to = new Date(now.getFullYear() + offset, 11, 31);
  return { from: d(from), to: d(to) };
}

async function revenueFor(kind) {
  const cur = periodRange(kind, 0);
  const prev = periodRange(kind, -1);
  const sum = async ({ from, to }) => {
    const [[row]] = await pool.query(
      `SELECT COALESCE(SUM(CASE WHEN event='collection' THEN amount ELSE -amount END), 0) AS net
       FROM payments WHERE DATE(created_at) BETWEEN ? AND ?`, [from, to]);
    return Number(row.net);
  };
  const bookingValue = async ({ from, to }) => {
    const [[row]] = await pool.query(
      `SELECT COALESCE(SUM(total_price),0) AS v FROM bookings
       WHERE status != 'cancelled' AND DATE(created_at) BETWEEN ? AND ?`, [from, to]);
    return Number(row.v);
  };
  const current = await sum(cur);
  const previous = await sum(prev);
  const growth = previous === 0 ? (current > 0 ? 100 : 0) : Math.round(((current - previous) / Math.abs(previous)) * 1000) / 10;
  return { kind, from: cur.from, to: cur.to, collected: current, previousCollected: previous, growth, bookingValue: await bookingValue(cur) };
}

async function revenueReport() {
  return {
    day: await revenueFor('day'),
    week: await revenueFor('week'),
    month: await revenueFor('month'),
    year: await revenueFor('year'),
  };
}

async function dailyAvailability(dateStr) {
  const date = dateStr || new Date().toISOString().slice(0, 10);
  const [[t]] = await pool.query('SELECT COUNT(*) AS n FROM rooms WHERE archived_at IS NULL');
  const [[m]] = await pool.query("SELECT COUNT(*) AS n FROM rooms WHERE archived_at IS NULL AND status IN ('maintenance','out_of_service')");
  const [[b]] = await pool.query(
    "SELECT COUNT(DISTINCT room_id) AS n FROM bookings WHERE status IN ('confirmed','checked_in') AND check_in <= ? AND check_out > ?", [date, date]);
  const [[ci]] = await pool.query("SELECT COUNT(*) AS n FROM bookings WHERE DATE(check_in) = ? AND status != 'cancelled'", [date]);
  const [[co]] = await pool.query("SELECT COUNT(*) AS n FROM bookings WHERE DATE(check_out) = ? AND status != 'cancelled'", [date]);
  const [[tb]] = await pool.query("SELECT COUNT(*) AS n FROM bookings WHERE DATE(created_at) = ?", [date]);
  const available = t.n - m.n;
  const occupancy = available > 0 ? Math.round((b.n / available) * 1000) / 10 : 0;
  return { date, totalRooms: t.n, unavailable: m.n, bookedRooms: b.n, freeRooms: Math.max(available - b.n, 0), occupancy, checkInsToday: ci.n, checkOutsToday: co.n, bookingsCreatedToday: tb.n };
}

async function cancellationReport() {
  const [[row]] = await pool.query(
    `SELECT
       (SELECT COUNT(*) FROM bookings WHERE status = 'cancelled') AS cancelled,
       (SELECT COUNT(*) FROM bookings) AS total,
       (SELECT COUNT(*) FROM payments WHERE event = 'refund') AS refund_count,
       (SELECT COALESCE(SUM(amount),0) FROM payments WHERE event = 'refund') AS refund_amount`
  );
  return {
    cancelled: row.cancelled, total: row.total,
    rate: row.total > 0 ? Math.round((row.cancelled / row.total) * 1000) / 10 : 0,
    refundCount: row.refund_count, refundAmount: Number(row.refund_amount),
  };
}

module.exports = { revenueReport, revenueFor, dailyAvailability, cancellationReport, periodRange };
