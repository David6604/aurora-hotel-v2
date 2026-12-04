-- Aurora Hotel — schema v2 (fresh install)
-- For existing v1 databases use migrations/001_v1_to_v2.sql instead.
--   npm run db:setup        fresh install (this file + seeds)
-- Tables: settings, facilities, guests, staff_users, sessions, login_logs,
-- otp_codes, rooms, bookings, payments, approval_requests (cancellation/
-- refund), offers, notification_templates, notifications, audit_logs,
-- schema_migrations.

CREATE DATABASE IF NOT EXISTS hotel_db CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE hotel_db;

CREATE TABLE IF NOT EXISTS schema_migrations (
  version VARCHAR(40) PRIMARY KEY, applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS settings (
  id INT PRIMARY KEY DEFAULT 1,
  hotel_name VARCHAR(160) NOT NULL DEFAULT 'Aurora Hotel',
  location VARCHAR(255) DEFAULT '',
  phone VARCHAR(40) DEFAULT '',
  email VARCHAR(180) DEFAULT '',
  currency CHAR(3) NOT NULL DEFAULT 'INR',
  tax_percent DECIMAL(5,2) NOT NULL DEFAULT 12.00,
  checkin_time TIME NOT NULL DEFAULT '14:00:00',
  checkout_time TIME NOT NULL DEFAULT '11:00:00',
  cancellation_policy TEXT,
  cancellation_free_hours INT NOT NULL DEFAULT 48,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT one_row CHECK (id = 1)
);
INSERT IGNORE INTO settings (id, cancellation_policy) VALUES
  (1, 'Free cancellation up to 48 hours before check-in. After that, the first night is charged.');

CREATE TABLE IF NOT EXISTS facilities (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  description VARCHAR(500) DEFAULT '',
  image_url VARCHAR(500) DEFAULT '',
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS guests (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  email VARCHAR(180) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  phone VARCHAR(40) DEFAULT '',
  email_verified_at TIMESTAMP NULL,
  legacy_uid VARCHAR(64) DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS staff_users (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  email VARCHAR(180) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  role ENUM('admin','manager','reception') NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  must_change_password TINYINT(1) NOT NULL DEFAULT 1,
  created_by INT NULL,
  last_login_at TIMESTAMP NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (created_by) REFERENCES staff_users (id)
);

CREATE TABLE IF NOT EXISTS sessions (
  id INT AUTO_INCREMENT PRIMARY KEY,
  token_hash CHAR(64) NOT NULL UNIQUE,
  actor_type ENUM('guest','staff') NOT NULL,
  actor_id INT NOT NULL,
  role VARCHAR(20) DEFAULT '',
  expires_at TIMESTAMP NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_sessions_actor (actor_type, actor_id)
);

CREATE TABLE IF NOT EXISTS login_logs (
  id INT AUTO_INCREMENT PRIMARY KEY,
  actor_type ENUM('guest','staff') NOT NULL,
  actor_id INT NULL,
  email VARCHAR(180) NOT NULL,
  success TINYINT(1) NOT NULL,
  ip VARCHAR(64) DEFAULT '',
  user_agent VARCHAR(300) DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_login_logs_email (email, created_at)
);

CREATE TABLE IF NOT EXISTS otp_codes (
  id INT AUTO_INCREMENT PRIMARY KEY,
  email VARCHAR(180) NOT NULL,
  purpose ENUM('verify_email','reset_password','staff_reset') NOT NULL,
  code_hash CHAR(64) NOT NULL,
  expires_at TIMESTAMP NOT NULL,
  attempts INT NOT NULL DEFAULT 0,
  consumed_at TIMESTAMP NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_otp_lookup (email, purpose, created_at)
);

CREATE TABLE IF NOT EXISTS rooms (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  description TEXT,
  price DECIMAL(10,2) NOT NULL,
  capacity INT NOT NULL DEFAULT 2,
  max_adults INT NOT NULL DEFAULT 2,
  max_children INT NOT NULL DEFAULT 0,
  image_url VARCHAR(500),
  status ENUM('available','occupied','maintenance','out_of_service') NOT NULL DEFAULT 'available',
  archived_at TIMESTAMP NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS bookings (
  id INT AUTO_INCREMENT PRIMARY KEY,
  guest_id INT NULL,
  legacy_uid VARCHAR(64) DEFAULT '',
  guest_name VARCHAR(120) NOT NULL,
  guest_email VARCHAR(180) NOT NULL,
  room_id INT NOT NULL,
  check_in DATE NOT NULL,
  check_out DATE NOT NULL,
  adults INT NOT NULL DEFAULT 1,
  children INT NOT NULL DEFAULT 0,
  guests INT NOT NULL DEFAULT 1,
  room_rate_snapshot DECIMAL(10,2) NOT NULL DEFAULT 0,
  tax_amount DECIMAL(10,2) NOT NULL DEFAULT 0,
  total_price DECIMAL(10,2) NOT NULL,
  status ENUM('pending','confirmed','checked_in','checked_out','cancelled','no_show') NOT NULL DEFAULT 'confirmed',
  cancelled_by VARCHAR(80) DEFAULT '',
  cancellation_reason VARCHAR(300) DEFAULT '',
  checked_in_at TIMESTAMP NULL, checked_in_by INT NULL,
  checked_out_at TIMESTAMP NULL, checked_out_by INT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (room_id) REFERENCES rooms (id),
  FOREIGN KEY (guest_id) REFERENCES guests (id),
  INDEX idx_bookings_room_dates (room_id, check_in, check_out),
  INDEX idx_bookings_guest (guest_id),
  INDEX idx_bookings_status (status)
);

-- Append-only money ledger: rows are never updated or deleted by the app.
CREATE TABLE IF NOT EXISTS payments (
  id INT AUTO_INCREMENT PRIMARY KEY,
  booking_id INT NOT NULL,
  event ENUM('collection','refund') NOT NULL,
  method VARCHAR(30) NOT NULL DEFAULT 'pay_at_hotel',
  amount DECIMAL(10,2) NOT NULL,
  transaction_ref VARCHAR(120) DEFAULT '',
  gateway VARCHAR(30) DEFAULT '',
  gateway_ref VARCHAR(120) DEFAULT '',
  created_by INT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (booking_id) REFERENCES bookings (id),
  INDEX idx_payments_booking (booking_id),
  INDEX idx_payments_date (created_at)
);

CREATE TABLE IF NOT EXISTS approval_requests (
  id INT AUTO_INCREMENT PRIMARY KEY,
  booking_id INT NOT NULL,
  request_type ENUM('cancellation','refund') NOT NULL DEFAULT 'cancellation',
  requested_by_type ENUM('guest','staff') NOT NULL,
  requested_by_id INT NOT NULL,
  reason VARCHAR(300) DEFAULT '',
  amount DECIMAL(10,2) NULL,
  status ENUM('pending','approved','rejected') NOT NULL DEFAULT 'pending',
  decided_by INT NULL,
  decided_at TIMESTAMP NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (booking_id) REFERENCES bookings (id),
  INDEX idx_appr_booking (booking_id, status)
);

CREATE TABLE IF NOT EXISTS offers (
  id INT AUTO_INCREMENT PRIMARY KEY,
  title VARCHAR(160) NOT NULL,
  body TEXT,
  channels VARCHAR(60) NOT NULL DEFAULT 'email',
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  starts_at TIMESTAMP NULL,
  ends_at TIMESTAMP NULL,
  created_by INT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS notification_templates (
  id INT AUTO_INCREMENT PRIMARY KEY,
  template_key VARCHAR(60) NOT NULL,
  channel ENUM('email','whatsapp') NOT NULL,
  subject VARCHAR(200) DEFAULT '',
  body TEXT NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  UNIQUE KEY uq_template (template_key, channel)
);

CREATE TABLE IF NOT EXISTS notifications (
  id INT AUTO_INCREMENT PRIMARY KEY,
  recipient VARCHAR(180) NOT NULL,
  channel ENUM('email','whatsapp') NOT NULL,
  template_key VARCHAR(60) NOT NULL,
  subject VARCHAR(200) DEFAULT '',
  body TEXT,
  status ENUM('demo','queued','sent','failed') NOT NULL DEFAULT 'demo',
  provider_ref VARCHAR(120) DEFAULT '',
  booking_id INT NULL,
  offer_id INT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_notifications_recipient (recipient, created_at)
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INT AUTO_INCREMENT PRIMARY KEY,
  staff_id INT NULL,
  action VARCHAR(80) NOT NULL,
  entity VARCHAR(60) DEFAULT '',
  entity_id INT NULL,
  details VARCHAR(500) DEFAULT '',
  ip VARCHAR(64) DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_audit_date (created_at)
);

INSERT IGNORE INTO schema_migrations (version) VALUES ('v2_fresh');
