-- Migration v1 -> v2 (additive, safe to run via `npm run db:migrate`).
-- The migrate script takes a full database backup BEFORE running this file.
-- Nothing the v1 app depends on is dropped or renamed. Historical bookings
-- and anonymous (legacy cookie) records are preserved: bookings keep their
-- v1 user_id in legacy_uid, and v1 users are copied into guests with a
-- must-reset flag encoded as an unusable password hash (they reset via OTP,
-- because v1 stored passwords unhashed and they must not be carried over).

-- NOTE: no USE statement — the migrate script's connection selects the
-- target database, so this file can never touch the wrong one.

CREATE TABLE IF NOT EXISTS schema_migrations (
  version VARCHAR(40) PRIMARY KEY, applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS settings (
  id INT PRIMARY KEY DEFAULT 1,
  hotel_name VARCHAR(160) NOT NULL DEFAULT 'Aurora Hotel',
  location VARCHAR(255) DEFAULT '', phone VARCHAR(40) DEFAULT '', email VARCHAR(180) DEFAULT '',
  currency CHAR(3) NOT NULL DEFAULT 'INR', tax_percent DECIMAL(5,2) NOT NULL DEFAULT 12.00,
  checkin_time TIME NOT NULL DEFAULT '14:00:00', checkout_time TIME NOT NULL DEFAULT '11:00:00',
  cancellation_policy TEXT, cancellation_free_hours INT NOT NULL DEFAULT 48,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT one_row CHECK (id = 1)
);
INSERT IGNORE INTO settings (id, cancellation_policy) VALUES
  (1, 'Free cancellation up to 48 hours before check-in. After that, the first night is charged.');

CREATE TABLE IF NOT EXISTS facilities (
  id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(120) NOT NULL,
  description VARCHAR(500) DEFAULT '', image_url VARCHAR(500) DEFAULT '',
  is_active TINYINT(1) NOT NULL DEFAULT 1, sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS guests (
  id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(120) NOT NULL, email VARCHAR(180) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL, phone VARCHAR(40) DEFAULT '',
  email_verified_at TIMESTAMP NULL, legacy_uid VARCHAR(64) DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS staff_users (
  id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(120) NOT NULL, email VARCHAR(180) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL, role ENUM('admin','manager','reception') NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1, must_change_password TINYINT(1) NOT NULL DEFAULT 1,
  created_by INT NULL, last_login_at TIMESTAMP NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (created_by) REFERENCES staff_users (id)
);
CREATE TABLE IF NOT EXISTS sessions (
  id INT AUTO_INCREMENT PRIMARY KEY, token_hash CHAR(64) NOT NULL UNIQUE,
  actor_type ENUM('guest','staff') NOT NULL, actor_id INT NOT NULL, role VARCHAR(20) DEFAULT '',
  expires_at TIMESTAMP NOT NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_sessions_actor (actor_type, actor_id)
);
CREATE TABLE IF NOT EXISTS login_logs (
  id INT AUTO_INCREMENT PRIMARY KEY, actor_type ENUM('guest','staff') NOT NULL, actor_id INT NULL,
  email VARCHAR(180) NOT NULL, success TINYINT(1) NOT NULL, ip VARCHAR(64) DEFAULT '',
  user_agent VARCHAR(300) DEFAULT '', created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_login_logs_email (email, created_at)
);
CREATE TABLE IF NOT EXISTS otp_codes (
  id INT AUTO_INCREMENT PRIMARY KEY, email VARCHAR(180) NOT NULL,
  purpose ENUM('verify_email','reset_password','staff_reset') NOT NULL, code_hash CHAR(64) NOT NULL,
  expires_at TIMESTAMP NOT NULL, attempts INT NOT NULL DEFAULT 0, consumed_at TIMESTAMP NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_otp_lookup (email, purpose, created_at)
);

-- rooms: v2 columns (MariaDB/MySQL-compatible guarded adds)
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS status ENUM('available','occupied','maintenance','out_of_service') NOT NULL DEFAULT 'available';
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS archived_at TIMESTAMP NULL;
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS max_adults INT NOT NULL DEFAULT 2;
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS max_children INT NOT NULL DEFAULT 0;
-- v1 is_vacant=0 meant "hidden": represent that as maintenance until staff review.
UPDATE rooms SET status = 'maintenance' WHERE is_vacant = 0 AND status = 'available';

-- bookings: v2 columns + preserve the v1 anonymous user id
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS guest_id INT NULL;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS legacy_uid VARCHAR(64) DEFAULT '';
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS adults INT NOT NULL DEFAULT 1;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS children INT NOT NULL DEFAULT 0;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS room_rate_snapshot DECIMAL(10,2) NOT NULL DEFAULT 0;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS tax_amount DECIMAL(10,2) NOT NULL DEFAULT 0;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS cancelled_by VARCHAR(80) DEFAULT '';
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS cancellation_reason VARCHAR(300) DEFAULT '';
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS checked_in_at TIMESTAMP NULL;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS checked_in_by INT NULL;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS checked_out_at TIMESTAMP NULL;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS checked_out_by INT NULL;
UPDATE bookings SET legacy_uid = user_id WHERE (legacy_uid IS NULL OR legacy_uid = '') AND user_id IS NOT NULL;
UPDATE bookings SET adults = GREATEST(guests, 1) WHERE adults = 1 AND guests > 1;
UPDATE bookings SET room_rate_snapshot = (SELECT price FROM rooms WHERE rooms.id = bookings.room_id) WHERE room_rate_snapshot = 0;

-- v1 users -> guests (password NOT carried over: v1 stored it unhashed;
-- hash below is intentionally unusable, the guest resets via email OTP)
INSERT IGNORE INTO guests (name, email, password_hash, email_verified_at)
  SELECT name, email, 'RESET_REQUIRED', created_at FROM users;

CREATE TABLE IF NOT EXISTS payments (
  id INT AUTO_INCREMENT PRIMARY KEY, booking_id INT NOT NULL,
  event ENUM('collection','refund') NOT NULL, method VARCHAR(30) NOT NULL DEFAULT 'pay_at_hotel',
  amount DECIMAL(10,2) NOT NULL, transaction_ref VARCHAR(120) DEFAULT '',
  gateway VARCHAR(30) DEFAULT '', gateway_ref VARCHAR(120) DEFAULT '',
  created_by INT NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (booking_id) REFERENCES bookings (id),
  INDEX idx_payments_booking (booking_id), INDEX idx_payments_date (created_at)
);
CREATE TABLE IF NOT EXISTS approval_requests (
  id INT AUTO_INCREMENT PRIMARY KEY, booking_id INT NOT NULL,
  request_type ENUM('cancellation','refund') NOT NULL DEFAULT 'cancellation',
  requested_by_type ENUM('guest','staff') NOT NULL, requested_by_id INT NOT NULL,
  reason VARCHAR(300) DEFAULT '', amount DECIMAL(10,2) NULL,
  status ENUM('pending','approved','rejected') NOT NULL DEFAULT 'pending',
  decided_by INT NULL, decided_at TIMESTAMP NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (booking_id) REFERENCES bookings (id),
  INDEX idx_appr_booking (booking_id, status)
);
CREATE TABLE IF NOT EXISTS offers (
  id INT AUTO_INCREMENT PRIMARY KEY, title VARCHAR(160) NOT NULL, body TEXT,
  channels VARCHAR(60) NOT NULL DEFAULT 'email', is_active TINYINT(1) NOT NULL DEFAULT 1,
  starts_at TIMESTAMP NULL, ends_at TIMESTAMP NULL, created_by INT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS notification_templates (
  id INT AUTO_INCREMENT PRIMARY KEY, template_key VARCHAR(60) NOT NULL,
  channel ENUM('email','whatsapp') NOT NULL, subject VARCHAR(200) DEFAULT '', body TEXT NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1, UNIQUE KEY uq_template (template_key, channel)
);
CREATE TABLE IF NOT EXISTS notifications (
  id INT AUTO_INCREMENT PRIMARY KEY, recipient VARCHAR(180) NOT NULL,
  channel ENUM('email','whatsapp') NOT NULL, template_key VARCHAR(60) NOT NULL,
  subject VARCHAR(200) DEFAULT '', body TEXT,
  status ENUM('demo','queued','sent','failed') NOT NULL DEFAULT 'demo',
  provider_ref VARCHAR(120) DEFAULT '', booking_id INT NULL, offer_id INT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_notifications_recipient (recipient, created_at)
);
CREATE TABLE IF NOT EXISTS audit_logs (
  id INT AUTO_INCREMENT PRIMARY KEY, staff_id INT NULL, action VARCHAR(80) NOT NULL,
  entity VARCHAR(60) DEFAULT '', entity_id INT NULL, details VARCHAR(500) DEFAULT '',
  ip VARCHAR(64) DEFAULT '', created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_audit_date (created_at)
);

INSERT IGNORE INTO schema_migrations (version) VALUES ('001_v1_to_v2');
