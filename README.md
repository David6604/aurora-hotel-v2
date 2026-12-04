# Aurora Hotel v2 — guest website + management portal

A complete hotel system in one Express/MySQL codebase (the single source of
truth — see `docs/ARCHITECTURE-V2.md`). The hosted preview site is a separate
frozen demo and is **not** part of this application.

- **Guest website** — home with configurable facilities, room browsing and
  availability search (no login needed), guest accounts with email
  verification, booking (login required at booking time), booking history,
  self-cancellation, pay-at-hotel.
- **Management portal** — separate login at `/management/login`, role-based
  (Admin / Manager / Reception) with server-enforced permissions, front-desk
  dashboard, room and booking management, check-in/check-out, approvals for
  cancellations/refunds, revenue and occupancy reports, hotel settings,
  facilities, offers, notification log and audit log.

## Run it (exact commands)

Prerequisites: Node 18+, a MySQL/MariaDB server, and a database user.

```bash
cd hotel-booking
cp .env.example .env        # set DB_PASSWORD (and DB_* if different)
npm install

# 1) create the database user + database in MySQL (once), e.g.:
#    CREATE USER 'aurora'@'127.0.0.1' IDENTIFIED BY 'your-password';
#    CREATE DATABASE hotel_db;
#    GRANT ALL PRIVILEGES ON hotel_db.* TO 'aurora'@'127.0.0.1';

npm run db:setup            # fresh v2 schema + demo rooms/facilities/templates

# 2) one-time initial admin (refuses to run once an admin exists):
ADMIN_NAME="Hotel Admin" ADMIN_EMAIL=admin@aurora.example ADMIN_PASSWORD=admin12345 npm run admin:create

npm start                   # http://localhost:3000
```

Guest site: http://localhost:3000 · Management: http://localhost:3000/management/login
The admin must change the temporary password at first login.

### Existing v1 database?

```bash
npm run db:migrate          # takes a full backup first, then applies
                            # migrations/001_v1_to_v2.sql (additive,
                            # preserves bookings + anonymous records)
npm run db:backup           # standalone backup → backups/db-<timestamp>.sql
```

v1 guest accounts are carried over but their passwords are **not** (v1 stored
them unhashed) — those guests reset via email OTP on first use.

## Tests

```bash
npm test                    # 64 integration tests against a throwaway
                            # hotel_test database (auth, RBAC, booking
                            # engine, 5-way concurrent booking race,
                            # payments/refunds, reports, regressions)
```

## Configuration (`.env`)

| Variable | Meaning |
|---|---|
| `PORT` | HTTP port (default 3000) |
| `DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME` | MySQL connection (required — there is no fallback storage) |
| `NOTIFY_MODE` | `demo` (default): notifications are generated + logged, never sent. `live` only after a real provider is implemented in `lib/notify.js` |
| `ADMIN_NAME/ADMIN_EMAIL/ADMIN_PASSWORD` | Used once by `npm run admin:create` |
| `RAZORPAY_KEY_ID/RAZORPAY_KEY_SECRET` | Future gateway — the provider interface exists in `lib/payments.js`; processing stays off until configured and activated |

Demo-mode OTP codes and messages are readable at `/demo-inbox?email=…`
(development only, disabled when `NOTIFY_MODE=live`).

## Notes

- Demo seed data (rooms, facilities, 12% tax, hotel name) is sample content —
  replace it from the management portal (Rooms, Facilities, Settings).
- Full delivery details: `docs/DELIVERY-V2.md`.
