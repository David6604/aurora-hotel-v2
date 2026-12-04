// RBAC — named capabilities per role (Architecture v2, Section 3).
// Enforced on the server for every management route and data operation.
const PERMISSIONS = {
  admin: [
    'dashboard.view', 'rooms.view', 'rooms.create', 'rooms.edit', 'rooms.archive', 'rooms.status',
    'bookings.view', 'bookings.create', 'bookings.edit', 'bookings.assignRoom', 'checkin', 'checkout',
    'guests.edit', 'bookings.cancel', 'bookings.cancel.approve', 'refunds.approve', 'payments.collect',
    'reports.revenue', 'reports.cancellations', 'offers.manage', 'notifications.send', 'notifications.viewLog',
    'staff.manage', 'settings.manage', 'content.manage', 'audit.view',
  ],
  manager: [
    'dashboard.view', 'rooms.view', 'rooms.create', 'rooms.edit', 'rooms.archive', 'rooms.status',
    'bookings.view', 'bookings.create', 'bookings.edit', 'bookings.assignRoom', 'checkin', 'checkout',
    'guests.edit', 'bookings.cancel', 'bookings.cancel.approve', 'refunds.approve', 'payments.collect',
    'reports.revenue', 'reports.cancellations', 'offers.manage', 'notifications.send', 'notifications.viewLog',
  ],
  reception: [
    'dashboard.view', 'rooms.view',
    'bookings.view', 'bookings.create', 'bookings.edit', 'bookings.assignRoom', 'checkin', 'checkout',
    'guests.edit', 'payments.collect',
    // Front desk collects pay-at-hotel payments (payments.collect) but can
    // NOT refund or cancel directly — those go through approval requests.
    // No reports, offers, staff, settings, audit.
  ],
};

function hasPermission(role, permission) {
  return (PERMISSIONS[role] || []).includes(permission);
}

function requireStaff(req, res, next) {
  if (!req.staff) return res.redirect('/management/login');
  if (req.staff.must_change_password && !req.path.endsWith('/change-password') && !req.path.endsWith('/logout')) {
    return res.redirect('/management/change-password');
  }
  next();
}

function requirePermission(permission) {
  return (req, res, next) => {
    if (!req.staff) return res.redirect('/management/login');
    if (!hasPermission(req.staff.role, permission)) {
      return res.status(403).render('management/error', {
        title: 'Not allowed', message: `Your role (${req.staff.role}) does not include permission: ${permission}.`,
        staff: req.staff,
      });
    }
    next();
  };
}

function requireGuest(req, res, next) {
  if (!req.guest) {
    return res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
  }
  next();
}

module.exports = { PERMISSIONS, hasPermission, requireStaff, requirePermission, requireGuest };
