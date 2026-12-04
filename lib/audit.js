// Append-only audit log for sensitive management operations.
const { pool } = require('./db');

async function log(req, action, entity = '', entityId = null, details = '') {
  try {
    await pool.query(
      'INSERT INTO audit_logs (staff_id, action, entity, entity_id, details, ip) VALUES (?, ?, ?, ?, ?, ?)',
      [req.staff ? req.staff.id : null, action, entity, entityId, String(details).slice(0, 500), req.ip || '']
    );
  } catch { /* audit must never break the operation itself */ }
}

async function recent(limit = 200) {
  const [rows] = await pool.query(
    `SELECT a.*, s.name AS staff_name, s.role AS staff_role FROM audit_logs a
     LEFT JOIN staff_users s ON s.id = a.staff_id ORDER BY a.id DESC LIMIT ?`, [limit]
  );
  return rows;
}

module.exports = { log, recent };
