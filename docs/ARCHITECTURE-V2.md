# Aurora Hotel — Architecture v2 (finalized for approval)

Status: **implemented** (2026-11-12, full development cycle authorized by the
user). Deviations from this design, each documented in the delivery report:
password hashing uses Node's built-in scrypt instead of bcrypt (no native
dependency, equivalent strength); Reception also holds `payments.collect`
(front desk collects pay-at-hotel payments; refunds/cancellations still need
approval); the migration keeps bookings' v1 `user_id` values in `legacy_uid`.

---

## 1. Inspection of what exists today (2026-11-12)

Two implementations of the same product currently exist. That is the main
architectural problem to fix before adding features.

### A. Express/MySQL codebase — `~/workspace/hotel-booking/`
- **Structure:** one route file `index.js` (14 routes, server-rendered EJS
  forms), data layer `lib/store.js` with two backends (MySQL via `mysql2`,
  local JSON fallback), `schema.sql`, one CSS file, one small JS file.
- **Schema (v1):** 3 tables — `users`, `rooms`, `bookings`.
- **Auth today:** guests are anonymous (a `aurora_uid` cookie); registering
  exists but is never required. Admin is **one shared password from `.env`**
  and the login state is a plain cookie flag (`aurora_admin=1`) — that flag
  can be set by anyone in their browser, so it is a demo gate, not security.
  Passwords in `users` are stored **unhashed**. No sessions, no roles, no
  login logs, no OTP.
- **Bookings today:** status is always `confirmed`; rooms have only an
  `is_vacant` on/off flag; the admin **hard-deletes** rooms; overlap is
  checked in application code but **without a database transaction/lock**,
  so two simultaneous requests can race; occupancy is one `guests` number
  (no adults/children split); price = nights × rate, **no tax**.
- **Missing entirely:** payments, refunds, notifications, OTP, reports,
  hotel settings, staff accounts, booking lifecycle, room statuses.

### B. Hosted app — artifact `hotel-booking-website`
- Separate implementation with its own storage and 14 server actions
  (`listRooms`, `createBooking`, `cancelBooking`, `registerUser`,
  `adminLogin` + token-checked admin actions, `populateRooms`, …).
- Better than the codebase in one respect: admin uses a **server-side
  session token**. Worse in another: it duplicates booking/admin logic that
  also exists in Express, so fixes already have to be made twice.

### Decision — one source of truth
**The Express/MySQL codebase is the production application and the single
source of truth.** It matches the original architecture diagram, runs on any
host, and owns the real database.

- All v2 features are built **only** in the Express codebase.
- The hosted app is frozen as a **visual preview**: its existing working
  functionality stays (nothing is removed), but no new production features
  are built into it. When v2 phases land, the hosted preview is either
  re-synced from the codebase's UI at the end, or retired — that choice is
  made at Phase 6, not silently.
- The hosted app's one better idea (server-side session tokens) is adopted
  into the codebase in Phase 1.

---

## 2. Target structure (Express codebase)

```
index.js                 app entry, mounts routers
routes/
  public.js              home, facilities, rooms, availability search
  account.js             guest register / login / verify / OTP reset
  bookings.js            guest booking flow + my bookings (login required)
  management/
    auth.js              /management/login, logout, staff password reset
    dashboard.js         overview + reports
    rooms.js             room CRUD + archive + status
    bookings.js          all bookings, lifecycle actions, approvals
    staff.js             staff accounts + roles (Admin only)
    offers.js            offers + notification campaigns
    settings.js          hotel configuration (Admin)
    notifications.js     notification log viewer
lib/
  db.js                  MySQL pool + transactions
  auth.js                password hashing, sessions, requirePermission()
  availability.js        availability engine (Section 5)
  pricing.js             nights × rate + tax from settings
  payments.js            PaymentProvider interface; PayAtHotel provider now,
                         Razorpay provider later with no route changes
  notifications.js       NotificationService; Demo providers now,
                         SMTP / WhatsApp providers later
  reports.js             occupancy + revenue queries (Section 7)
  otp.js                 OTP issue/verify with expiry, attempts, rate limits
views/ …                 guest views and management views stay separate trees
```

Every management route *and* every management data operation checks
permissions **on the server** via `requirePermission('…')`. Hiding a button
in the UI is never the security mechanism.

## 3. RBAC — permissions (final, per your spec)

Permissions are named capabilities; roles are bundles of them.

| Capability | Admin | Manager | Reception |
|---|:---:|:---:|:---:|
| dashboard.view | ✓ | ✓ | ✓ (front-desk view) |
| rooms.view | ✓ | ✓ | ✓ |
| rooms.create / rooms.edit | ✓ | ✓ | ✗ |
| rooms.archive / rooms.status (maintenance etc.) | ✓ | ✓ | ✗ |
| bookings.view | ✓ | ✓ | ✓ |
| bookings.create / bookings.edit | ✓ | ✓ | ✓ |
| bookings.assignRoom, checkin, checkout | ✓ | ✓ | ✓ |
| guests.edit | ✓ | ✓ | ✓ |
| bookings.cancel (direct) | ✓ | ✓ | ✗ → requests approval |
| payments.collect (pay-at-hotel) | ✓ | ✓ | ✓ |
| bookings.cancel.approve, refunds.approve | ✓ | ✓ | ✗ |
| reports.revenue, reports.cancellations | ✓ | ✓ | ✗ |
| offers.manage, notifications.send | ✓ | ✓ | ✗ |
| notifications.viewLog | ✓ | ✓ | ✗ |
| staff.manage (create staff, set roles) | ✓ | ✗ | ✗ |
| settings.manage (hotel config, tax, policies) | ✓ | ✗ | ✗ |
| content.manage (facilities, website text) | ✓ | ✗ | ✗ |

Rules that apply to everyone:
- **No hard deletes** for rooms or bookings that have any transaction
  history. Rooms are archived (`archived_at`); bookings keep their full
  status history. Hard delete is only possible for a brand-new room with
  zero bookings, by Admin — and Phase 2 removes even that from the UI.
- Reception cancellation creates a **cancellation request**; a Manager or
  Admin approves or rejects it. The guest is notified of the outcome.
- Staff accounts are created **only by Admin**. There is no staff
  self-registration.

## 4. Database schema v2 (summary — full DDL in `schema.sql` for fresh installs, `migrations/001_v1_to_v2.sql` for existing v1 databases)

New/changed tables, all additive over v1 (migration, not a rebuild):

- `settings` — one row: hotel name, location, phone, email, currency,
  tax_percent, check-in/check-out times, cancellation policy text,
  cancellation free-hours. Edited from the portal; nothing is hard-coded.
- `facilities` — name, description, image_url, is_active, sort_order.
  Configurable; the homepage renders only active ones. Seed rows are
  **labelled demo values** to be replaced with the hotel's real facilities.
- `guests` (renamed role of v1 `users`) — name, email UNIQUE, password_hash,
  phone, email_verified_at, created_at.
- `staff_users` — name, email UNIQUE, password_hash, role
  (`admin|manager|reception`), is_active, created_by, last_login_at.
- `sessions` — server-side session tokens for guests and staff
  (hashed token, who, role, expires_at). Replaces cookie flags.
- `login_logs` — actor type + id, email, success/failure, ip, user_agent,
  created_at. Feeds the security notifications.
- `otp_codes` — target email, purpose (`verify_email|reset_password|
  staff_reset`), code_hash, expires_at, attempts, consumed_at.
- `rooms` — gains `status` (`available|occupied|maintenance|
  out_of_service`), `archived_at`, `max_adults`, `max_children`
  (capacity stays as total). `is_vacant` is derived in v2, kept during
  migration for compatibility, then dropped.
- `bookings` — gains `guest_id` (FK, required in v2 — booking needs a
  logged-in guest), `adults`, `children`, status enum (Section 5),
  `room_rate_snapshot`, `tax_amount`, `total_amount`, `cancelled_by`,
  `cancellation_reason`, checked-in/out timestamps + by-whom.
- `payments` — booking_id, method (`pay_at_hotel|razorpay|…`), status
  (`pending|collected|partially_collected|refunded|partially_refunded|
  failed`), amount, transaction_ref, collected_by, collected_at,
  refund_amount, refund_status, refund_ref. One booking can have several
  payment rows over its life.
- `cancellation_requests` — booking_id, requested_by (staff or guest),
  reason, status (`pending|approved|rejected`), decided_by, decided_at.
- `offers` — title, body, channel targets, is_active, starts/ends.
- `notifications` — recipient, channel (`email|whatsapp`), template key,
  subject/body snapshot, status (`demo|queued|sent|failed`), provider ref,
  related booking/offer, created_at. **Demo rows are always marked `demo`**
  and are never presented as delivered.
- `notification_templates` — key, channel, subject, body with
  `{{placeholders}}`, is_active. Editable later; seeded with the standard
  set (booking confirmation, cancellation, refund, offer, registration
  confirmation, email verification, password OTP, security alert).

## 5. Booking lifecycle + availability engine

**Booking statuses:** `pending → confirmed → checked_in → checked_out`,
with `pending|confirmed → cancelled` and `confirmed → no_show`.
Every transition records who did it and when. Only `pending`, `confirmed`
and `checked_in` block availability.

**Room statuses** are independent: `available | occupied | maintenance |
out_of_service`. `occupied` is set on check-in and cleared on check-out;
maintenance/out-of-service rooms are never offered, whatever the calendar
says.

**Availability rule:** a room is bookable for [check_in, check_out) when it
is not archived, its status is not maintenance/out_of_service, the party
fits `max_adults`/`max_children`, and **no blocking booking overlaps**:
`existing.check_in < requested.check_out AND existing.check_out > requested.check_in`.

**No simultaneous double-booking:** creation runs in a MySQL transaction
that locks the room row (`SELECT … FOR UPDATE`), re-checks overlap inside
the transaction, then inserts. The local JSON fallback applies the same
check in a single-process write, and is documented as dev-only.

**Pricing:** `nights × room rate`, plus tax from `settings.tax_percent`,
with the rate and tax **snapshotted onto the booking** so later price
changes never rewrite history.

## 6. Payments (Phase: interface now, gateway later)

- v2 ships **Pay-at-Hotel**: a booking starts with a `pending` payment;
  Reception/Manager record collection at the desk (amount, method note,
  transaction reference), which moves it to `collected`.
- Refunds are recorded against a payment (amount, ref, status) and require
  `refunds.approve` (Manager/Admin).
- `lib/payments.js` defines one provider interface (`createPayment`,
  `recordCollection`, `refund`, `status`). A Razorpay provider can be added
  behind it later **without changing routes, schema or reports**.

## 7. Reports (definitions fixed now, so numbers never drift)

- **Daily availability:** per day — rooms total / occupied / free /
  maintenance, plus that day's check-ins and check-outs.
- **Occupancy %** = occupied room-nights ÷ available room-nights.
- **Booking value** = sum of `total_amount` of non-cancelled bookings
  created in the period. *This is not money collected.*
- **Net revenue collected** = payments `collected` in the period **minus**
  refunds in the period. Pending payments are excluded everywhere.
- Periods: today, this week (Mon–Sun), this month, this year — each shown
  next to the **previous equivalent period** with a growth %.
- **Cancellation/refund report:** cancellations count + rate, refunds
  count + amount, by period.

## 8. Auth & security (final rules)

- Passwords hashed (bcrypt), never stored or logged in plain text.
- Sessions are random server-side tokens stored hashed, with expiry;
  logout invalidates. Login state is never a client-settable flag again.
- Guest: register → **email verification** (OTP or link via the
  notification system; in demo mode the code appears in the notification
  log/inbox so the flow is fully testable) → login. Password reset is
  **email OTP only**.
- OTP rules: 6 digits, **10-minute expiry, max 5 attempts, max 3 codes per
  hour** per email+purpose, old codes invalidated when a new one is issued.
- Staff: Admin-created accounts; first login forces a password change;
  password reset by Admin or OTP, and every reset/login anomaly generates a
  **security notification** to the account holder (and repeated failures to
  Admin). All logins (success + failure) go to `login_logs`.
- Management portal lives at `/management/login` and is not linked from
  the guest site. Guest login is separate (`/login`).

## 9. Implementation phases (each phase keeps everything working)

- **Phase 0 — this document:** architecture, schema, RBAC, lifecycle. ✅
- **Phase 1 — Foundation:** v2 schema migration, password hashing (scrypt), server sessions,
  guest register/verify/login + OTP reset, staff login at
  `/management/login`, Admin staff management, login logs. Existing guest
  pages and booking flow keep working throughout.
- **Phase 2 — Booking engine v2:** statuses + lifecycle actions, room
  statuses + archive (hard delete removed), transactional availability,
  adults/children, login-required booking, cancellation requests/approvals,
  Pay-at-Hotel payment records.
- **Phase 3 — Management portal:** dashboard (daily availability,
  occupancy, check-ins/outs), revenue + cancellation/refund reports,
  settings + facilities configuration, content editing.
- **Phase 4 — Notifications (demo mode):** template engine, demo email/
  WhatsApp providers behind the provider interface, notification log UI,
  offers, security alerts. Provider hookup (SMTP/WhatsApp API) is a config
  change later, not a rebuild.
- **Phase 5 — Guest site completion:** facilities section driven by the
  `facilities` config with photos, concise service info, guest account
  area (my bookings, profile), final UI pass in the established style.
- **Phase 6 — Hardening & decision point:** rate limits, audit review,
  Razorpay provider if wanted, and the hosted-preview sync-or-retire
  decision.

## 10. What needs your sign-off

1. Express/MySQL codebase as the single source of truth; hosted app frozen
   as preview (Section 1).
2. RBAC matrix (Section 3) — especially Reception's cancel-via-approval.
3. Schema v2 + lifecycle (Sections 4–5).
4. Then I start **Phase 1**.
