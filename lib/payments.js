// Payments — append-only ledger. The app never updates or deletes a
// payments row. Money state of a booking is always derived by summing.
// Provider interface: createIntent/recordCollection/refund. PayAtHotel is
// active now; RazorpayProvider is a prepared interface that refuses to run
// without credentials — it never fakes a charge.
const { pool } = require('./db');

class PayAtHotelProvider {
  constructor() { this.name = 'pay_at_hotel'; }
  async recordCollection({ bookingId, amount, ref = '', createdBy = null }) {
    const [ins] = await pool.query(
      'INSERT INTO payments (booking_id, event, method, amount, transaction_ref, created_by) VALUES (?, \'collection\', \'pay_at_hotel\', ?, ?, ?)',
      [bookingId, amount, ref, createdBy]
    );
    return { id: ins.insertId };
  }
  async refund({ bookingId, amount, ref = '', createdBy = null }) {
    const [ins] = await pool.query(
      'INSERT INTO payments (booking_id, event, method, amount, transaction_ref, created_by) VALUES (?, \'refund\', \'pay_at_hotel\', ?, ?, ?)',
      [bookingId, amount, ref, createdBy]
    );
    return { id: ins.insertId };
  }
}

class RazorpayProvider {
  constructor() { this.name = 'razorpay'; }
  _guard() {
    if (!process.env.RAZORPAY_KEY_ID || !process.env.RAZORPAY_KEY_SECRET) {
      throw new Error('Razorpay is not configured. Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET to enable it.');
    }
  }
  async createOrder() { this._guard(); throw new Error('Razorpay order creation is prepared but not activated in this build.'); }
  async refund() { this._guard(); throw new Error('Razorpay refunds are prepared but not activated in this build.'); }
}

const payAtHotel = new PayAtHotelProvider();

async function moneyState(bookingId) {
  const [[row]] = await pool.query(
    `SELECT COALESCE(SUM(CASE WHEN event='collection' THEN amount ELSE 0 END),0) AS collected,
            COALESCE(SUM(CASE WHEN event='refund' THEN amount ELSE 0 END),0) AS refunded
     FROM payments WHERE booking_id = ?`, [bookingId]
  );
  const [[booking]] = await pool.query('SELECT total_price FROM bookings WHERE id = ?', [bookingId]);
  const total = booking ? Number(booking.total_price) : 0;
  const collected = Number(row.collected);
  const refunded = Number(row.refunded);
  return { total, collected, refunded, net: collected - refunded, due: Math.max(total - (collected - refunded), 0) };
}

async function ledger(bookingId) {
  const [rows] = await pool.query('SELECT * FROM payments WHERE booking_id = ? ORDER BY id ASC', [bookingId]);
  return rows;
}

module.exports = { payAtHotel, RazorpayProvider, moneyState, ledger };
