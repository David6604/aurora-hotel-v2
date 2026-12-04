// Password hashing with Node's built-in scrypt (no native dependencies).
// Format: s1$<salt-hex>$<hash-hex>
const crypto = require('crypto');

function hashPassword(password) {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16);
    crypto.scrypt(String(password), salt, 64, (err, key) => {
      if (err) return reject(err);
      resolve(`s1$${salt.toString('hex')}$${key.toString('hex')}`);
    });
  });
}

function verifyPassword(password, stored) {
  return new Promise((resolve) => {
    if (!stored || !stored.startsWith('s1$')) return resolve(false);
    const [, saltHex, hashHex] = stored.split('$');
    crypto.scrypt(String(password), Buffer.from(saltHex, 'hex'), 64, (err, key) => {
      if (err) return resolve(false);
      const expected = Buffer.from(hashHex, 'hex');
      resolve(expected.length === key.length && crypto.timingSafeEqual(expected, key));
    });
  });
}

const sha256 = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');

module.exports = { hashPassword, verifyPassword, sha256 };
