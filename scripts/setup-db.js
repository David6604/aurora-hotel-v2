require('dotenv').config();
// Fresh install: runs schema.sql (v2) and seeds demo rooms/facilities/
// templates.   npm run db:setup
// For an existing v1 database use:  npm run db:migrate
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');

(async () => {
  const dbName = process.env.DB_NAME || 'hotel_db';
  const sql = fs.readFileSync(path.join(__dirname, '..', 'schema.sql'), 'utf8').replaceAll('hotel_db', dbName);
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'aurora', password: process.env.DB_PASSWORD || '',
    multipleStatements: true,
  });
  await conn.query(sql);
  await conn.end();
  process.env.DB_NAME = process.env.DB_NAME || 'hotel_db';
  const { seedAll } = require('../lib/seed');
  await seedAll();
  console.log('Fresh v2 install complete.');
  process.exit(0);
})().catch((err) => { console.error('Setup failed:', err.message); process.exit(1); });
