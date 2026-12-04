// Hotel configuration — single settings row, editable from the portal.
const { pool } = require('./db');

let cache = null;
let cacheAt = 0;

async function getSettings() {
  if (cache && Date.now() - cacheAt < 30000) return cache;
  const [[row]] = await pool.query('SELECT * FROM settings WHERE id = 1');
  cache = row;
  cacheAt = Date.now();
  return row;
}

async function updateSettings(fields) {
  const allowed = ['hotel_name', 'location', 'phone', 'email', 'currency', 'tax_percent', 'checkin_time', 'checkout_time', 'cancellation_policy', 'cancellation_free_hours'];
  const sets = [];
  const values = [];
  for (const key of allowed) {
    if (fields[key] !== undefined) { sets.push(`${key} = ?`); values.push(fields[key]); }
  }
  if (!sets.length) return getSettings();
  await pool.query(`UPDATE settings SET ${sets.join(', ')} WHERE id = 1`, values);
  cache = null;
  return getSettings();
}

function fmt(amount, settings) {
  const cur = settings && settings.currency === 'INR' ? '₹' : (settings ? settings.currency + ' ' : '₹');
  return cur + Number(amount || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 });
}

module.exports = { getSettings, updateSettings, fmt };
