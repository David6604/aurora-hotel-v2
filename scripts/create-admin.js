require('dotenv').config();
// One-time initial Admin creation. Secure by design:
// - Refuses to run if ANY admin already exists (one-time only).
// - Credentials come from env (ADMIN_NAME, ADMIN_EMAIL, ADMIN_PASSWORD),
//   never from a web form. The account must change password on first login.
//   npm run admin:create
const { pool } = require('../lib/db');
const { hashPassword } = require('../lib/password');

(async () => {
  const [[{ n }]] = await pool.query("SELECT COUNT(*) AS n FROM staff_users WHERE role = 'admin'");
  if (n > 0) { console.error('An admin already exists. Initial admin creation is disabled.'); process.exit(1); }
  const name = process.env.ADMIN_NAME || 'Hotel Admin';
  const email = process.env.ADMIN_EMAIL;
  const password = process.env.ADMIN_PASSWORD;
  if (!email || !password || password.length < 8) {
    console.error('Set ADMIN_EMAIL and ADMIN_PASSWORD (min 8 chars) in the environment first.');
    process.exit(1);
  }
  const hash = await hashPassword(password);
  const [ins] = await pool.query(
    'INSERT INTO staff_users (name, email, password_hash, role, must_change_password) VALUES (?, ?, ?, \'admin\', 1)',
    [name, email, hash]
  );
  console.log(`Admin created (id ${ins.insertId}, ${email}). You will be asked to change the password at first login.`);
  process.exit(0);
})().catch((err) => { console.error('Failed:', err.message); process.exit(1); });
