require('dotenv').config();
// Full database backup using mysqldump. Writes backups/db-<timestamp>.sql
// and prints the path. Used by the migrate script and runnable standalone:
//   npm run db:backup
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

function backupDb() {
  return new Promise((resolve, reject) => {
    const dir = path.join(__dirname, '..', 'backups');
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const file = path.join(dir, `db-${stamp}.sql`);
    const args = [
      '-h', process.env.DB_HOST || '127.0.0.1',
      '-P', String(process.env.DB_PORT || 3306),
      '-u', process.env.DB_USER || 'aurora',
      `--password=${process.env.DB_PASSWORD || ''}`,
      process.env.DB_NAME || 'hotel_db',
    ];
    execFile('mysqldump', args, { maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) return reject(new Error('mysqldump failed: ' + (stderr || err.message)));
      fs.writeFileSync(file, stdout);
      resolve(file);
    });
  });
}

if (require.main === module) {
  backupDb().then((f) => console.log('Backup written:', f)).catch((e) => { console.error(e.message); process.exit(1); });
}
module.exports = { backupDb };
