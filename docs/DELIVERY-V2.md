# Aurora Hotel v2 — Final Delivery Report (2026-11-12)

Built in one continuous cycle per the user's full development authorization,
against the approved Architecture v2. The hosted preview app was not touched.

## 1. Implemented features

**Guest website**
- Home driven by database config: hotel name/location/times/policy from
  `settings`, facilities section from the `facilities` table (active only).
- Room browsing + availability search by dates, adults and children — no
  login required to browse.
- Guest registration with **email verification by OTP**, login/logout,
  **OTP password reset**, profile editing, password change (with security
  notification), booking history with money state (total / paid / due).
- Booking requires login (only at booking time), goes through the
  transactional availability engine, shows live total incl. tax, sends demo
  booking-confirmation notifications (email + WhatsApp when a phone exists).
- Guest self-cancellation; if money was collected, a refund approval request
  is created automatically.

**Booking engine**
- Overlap-safe availability; creation locks the room row
  (`SELECT … FOR UPDATE`) inside a transaction — proven by test: 5
  simultaneous bookings for the same room/dates → exactly 1 succeeds.
- Price = nights × rate + tax from settings; rate and tax snapshotted onto
  the booking.
- Adults/children occupancy limits enforced server-side.
- Booking lifecycle: pending → confirmed → checked_in → checked_out, plus
  cancelled and no_show; room statuses kept separate (available, occupied,
  maintenance, out_of_service); check-in/out move both together.
- **No hard deletes**: rooms archive; bookings keep full history.

**Management portal** (`/management/login`, not linked from the guest site)
- Dashboards per role; daily availability (free/booked/maintenance,
  occupancy %, check-ins/outs); walk-in/phone bookings through the same
  engine; room assignment; lifecycle actions.
- Approvals inbox: Reception cancellations and all refund requests need
  Manager/Admin approval; approving a paid cancellation auto-creates the
  refund request.
- Payments: Pay-at-Hotel collections recorded at the desk; refunds by
  authorized roles; **append-only ledger** (rows are never updated/deleted).
- Reports: net collected revenue today/week/month/year vs previous period
  with growth %, booking value shown separately, occupancy, cancellation
  and refund report. Pending money never counts as revenue.
- Admin: staff management (create/role/deactivate — deactivation kills
  sessions), hotel settings, facilities/content, offers with demo campaign
  sending, notification log, audit log.

**Notifications (demo mode)**
- Template engine (DB templates, seeded), providers behind an interface
  (`DemoEmailProvider`, `DemoWhatsAppProvider`), every message logged with
  status `demo` and labelled DEMO everywhere it is shown, including the
  development-only `/demo-inbox`. Nothing is ever reported as delivered
  without a real provider response (there are 0 `sent` rows in tests).
- OTP: 6 digits, 10-minute expiry, max 5 attempts, max 3 codes/hour/email.
- Security alerts: password changes/resets, repeated failed staff logins.

## 2. Final architecture and folder structure

```
index.js               entry: mounts routers, session + settings locals
routes/
  public.js            home, rooms, search, demo inbox
  account.js           guest register/verify/login/reset/profile/bookings
  bookings.js          login-gated booking flow
  management.js        the whole portal (auth, dashboard, rooms, bookings,
                       approvals, payments, reports, staff, settings,
                       facilities, offers, notifications, audit)
lib/
  db.js                MySQL pool + withTransaction (ONLY storage backend)
  password.js          scrypt hashing (built-in crypto, no native deps)
  session.js           server-side sessions, hashed tokens, HttpOnly cookies
  rbac.js              permission matrix + requirePermission middleware
  otp.js               OTP issue/verify with expiry/attempts/rate limits
  availability.js      search + transactional createBooking
  pricing (in availability.quote) · payments.js (ledger + provider
                       interface: PayAtHotel active, Razorpay stub refuses
                       to run without credentials)
  notify.js            templates + demo providers + log
  reports.js           revenue/occupancy/cancellation definitions
  settings.js          cached hotel config · audit.js · seed.js
views/                 guest views + views/management/* with own layout
public/css|js          guest stylesheet + management.css + interactions
schema.sql             fresh v2 schema (16 tables)
migrations/001_v1_to_v2.sql   additive v1→v2 migration
scripts/               setup-db, migrate (backup-first), backup, create-admin
tests/run-tests.js     64-test integration suite
docs/                  ARCHITECTURE-V2.md (updated to "implemented"), this file
backups/               pre-change codebase tarball + migration DB backups
```

## 3. Database schema and migration results

Fresh schema: settings, facilities, guests, staff_users, sessions,
login_logs, otp_codes, rooms, bookings, payments, approval_requests,
offers, notification_templates, notifications, audit_logs,
schema_migrations (16 tables).

Migration test on a real v1 database (1 user, 1 anonymous booking, 6 rooms):
a full backup was written first (`backups/db-*.sql`); the booking was
preserved with `legacy_uid = 'anon-uuid-1234'`, adults backfilled, rate
snapshot filled; the v1 user became a guest with `password_hash =
'RESET_REQUIRED'` (v1 stored passwords unhashed — they must reset via OTP,
they are never carried over); re-running the migration is safely skipped.
One bug was found and fixed during this test: the migration file's `USE`
statement could switch databases — it was removed and the runner now strips
`USE` statements defensively.

## 4. Files created, modified, removed

- **Created:** all of `lib/` except the removed store (db, password, session,
  rbac, otp, availability, payments, notify, reports, settings, audit, seed),
  all of `routes/`, `migrations/001_v1_to_v2.sql`, `scripts/migrate.js`,
  `scripts/backup.js`, `scripts/create-admin.js`, `tests/run-tests.js`,
  `docs/ARCHITECTURE-V2.md`, `docs/DELIVERY-V2.md`,
  `public/css/management.css`, all `views/management/*`, and guest views
  `login.ejs`, `verify-email.ejs`, `forgot.ejs`, `account.ejs`,
  `my-bookings.ejs`, `demo-inbox.ejs`.
- **Modified:** `index.js` (rewritten as router entry), `schema.sql`
  (v2 fresh schema), `scripts/setup-db.js`, `package.json` (v2.0.0, scripts,
  +dotenv), `.env.example`, `README.md`, and guest views `index.ejs`,
  `rooms.ejs`, `rooms-entry.ejs`, `register.ejs`, `partials/header.ejs`,
  `partials/footer.ejs` (config-driven, account-aware).
- **Removed:** `lib/store.js` (the v1 data layer with the JSON fallback —
  removed per the v2 rule: no JSON production fallback), `data/store.json`,
  and the superseded v1 views `admin-login.ejs`, `dashboard.ejs`,
  `room-new.ejs`, `update-room.ejs`, `your-hotels.ejs` (their URLs redirect
  to the v2 equivalents), plus the draft `schema-v2.sql` (superseded by
  `schema.sql` + `migrations/`). A full v1 codebase backup is in `backups/`.

## 5. Authentication and RBAC details

- Passwords: scrypt hashes (per-user salt), timing-safe comparison.
- Sessions: 256-bit random tokens; only SHA-256 hashes stored; 7-day
  expiry; HttpOnly + SameSite=Lax cookies; separate guest/staff cookies;
  logout and deactivation invalidate server-side. The v1 forgeable cookie
  flag is gone.
- RBAC: permission matrix in `lib/rbac.js`, enforced by middleware on every
  management route (verified by tests: Reception gets real 403s on reports,
  staff, settings, room creation and refunds; Manager gets 403 on staff and
  settings). Reception additionally holds `payments.collect` (front desk
  collects pay-at-hotel money) — a documented deviation from the draft
  matrix; refunds and cancellations still require approval.
- Initial admin: `npm run admin:create` from env credentials, one-time
  only (verified: a second run is refused), forced password change at first
  login. Staff accounts are created only by Admin. All logins (guest +
  staff, success + failure) are written to `login_logs`; sensitive actions
  to `audit_logs`.

## 6. Test execution results

`npm test` — integration suite against a throwaway MySQL database, driving
the real server over HTTP: **64 passed, 0 failed.** Covers: public pages
and v1 URL regressions; guest register → OTP verify (wrong code rejected,
rate limit 429 after 3/hour) → login; hashed-password and login-log checks;
booking totals incl. 12% tax (2 × ₹5,499 → ₹12,317.76); overlap, occupancy
and date validation; **concurrency race (1 of 5 wins, 1 row in DB)**; staff
creation and invalid-role rejection; forced password change; the full RBAC
matrix incl. Reception's cancellation-request → Manager-approval flow;
payment collection, refund math and over-refund refusal; append-only
ledger (3 rows); check-in/out room-status sync; archive behaviour; reports;
demo-notification labelling (0 rows marked sent); guest self-cancellation;
OTP password reset end-to-end.

Three initial failures were found and fixed during development: two were
test arithmetic (₹8,398.88 total), one was the missing `payments.collect`
permission described above.

Migration testing is described in Section 3 (backup, preservation,
idempotency) and the final smoke test on the main database verified:
home 200, management login, forced password change, dashboard rendering,
facilities on the homepage.

## 7. Security and regression results

- Server-side RBAC on every portal route; no client-settable auth state.
- SQL is parameterized throughout (mysql2 placeholders).
- OTP hashed at rest, single-use, expiring, attempt- and rate-limited.
- Forgot-password responses do not reveal whether an account exists.
- Legacy URLs keep working as redirects: `/your-hotels` → `/my-bookings`,
  `/admin-login` → `/management/login`, `/admin/dashboard` → `/management`.
- Existing guest features (browse, search, booking, confirmation) all pass
  regression checks in the suite.

## 8. Known issues and remaining limitations

- **Demo notifications only.** No real email/WhatsApp is sent until a
  provider (SMTP / WhatsApp Business API) is implemented behind the
  interface in `lib/notify.js` and `NOTIFY_MODE=live`. OTPs are readable in
  the demo inbox by design (development only).
- **Razorpay is an interface, not a live integration** — it refuses to run
  without credentials, exactly as specified. Pay-at-Hotel is fully working.
- Demo seed content (Aurora Hotel name, 12% tax, facilities, room photos
  from Unsplash) must be replaced with the real hotel's data in the portal.
- Bookings `status` in migrated v1 databases stays a VARCHAR (values are
  compatible); fresh installs use the ENUM.
- The migrated bookings→guests foreign key is not added by the migration
  (to guarantee it cannot fail on legacy data); fresh installs have it.
- Single-instance assumption for the settings cache (30s) — fine for one
  server; a multi-instance deployment should add cache invalidation.
- No rate limiting yet on login endpoints themselves (failed logins are
  logged and alert after 5 staff failures; adding a throttle is a Phase-6+
  hardening item if the portal is exposed publicly).

## 9. Environment variables and configuration

See `.env.example` and README §Configuration: `PORT`, `DB_*` (required),
`NOTIFY_MODE`, one-time `ADMIN_*`, future `RAZORPAY_*`. Hotel-level
configuration (name, tax %, times, policies, facilities, rooms, prices)
lives in the database and is edited in the portal — not in env files.

## 10. Exact commands to run locally

```bash
cd hotel-booking
cp .env.example .env            # set DB_PASSWORD etc.
npm install
npm run db:setup                # fresh install (or: npm run db:migrate on a v1 DB)
ADMIN_NAME="Hotel Admin" ADMIN_EMAIL=admin@aurora.example ADMIN_PASSWORD=admin12345 npm run admin:create
npm start                       # http://localhost:3000
npm test                        # full test suite (uses hotel_test DB)
```

Sandbox verification instance (this workspace): MariaDB running locally,
database `hotel_db` installed, admin `admin@aurora.example` created with
initial password `admin12345`, which was changed during verification to
`admin67890` (the forced-change flow working as intended).
