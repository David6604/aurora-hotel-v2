require('dotenv').config();
// Safe migration runner: backup first, then apply a migration file once.
//   node scripts/migrate.js migrations/001_v1_to_v2.sql
// Re-running is safe: applied versions are recorded in schema_migrations.
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const { backupDb } = require('./backup');

(async () => {
  const file = process.argv[2];
  if (!file) { console.error('Usage: node scripts/migrate.js <migration.sql>'); process.exit(1); }
  const version = path.basename(file, '.sql');
  const backup = await backupDb();
  console.log('Backup taken:', backup);
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'aurora', password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'hotel_db', multipleStatements: true,
  });
  await conn.query('CREATE TABLE IF NOT EXISTS schema_migrations (version VARCHAR(40) PRIMARY KEY, applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)');
  const [[done]] = await conn.query('SELECT version FROM schema_migrations WHERE version = ?', [version]);
  if (done) { console.log(`Migration ${version} already applied — skipped.`); await conn.end(); return; }
  // The connection already selects the target database (DB_NAME); strip any
  // USE statement from the file so a migration can never switch databases.
  const sql = fs.readFileSync(path.resolve(file), 'utf8').replace(/^\s*USE\s+`?\w+`?\s*;/im, '');
  await conn.query(sql);
  await conn.query('INSERT IGNORE INTO schema_migrations (version) VALUES (?)', [version]);
  const [[{ n }]] = await conn.query('SELECT COUNT(*) AS n FROM bookings');
  const [[{ n: roomCount }]] = await conn.query('SELECT COUNT(*) AS n FROM rooms');
  console.log(`Migration ${version} applied. Rooms: ${roomCount}, bookings preserved: ${n}.`);
  await conn.end();
})().catch((err) => { console.error('Migration failed:', err.message); process.exit(1); });
