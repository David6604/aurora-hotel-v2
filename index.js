// Aurora Hotel v2 — application entry.
// Guest website (public + account + booking) and the separate management
// portal (/management) are mounted here. Storage is MySQL only.
require('dotenv').config();
const express = require('express');
const path = require('path');
const { loadSessions } = require('./lib/session');
const { getSettings, fmt } = require('./lib/settings');

const app = express();
const PORT = process.env.PORT || 3000;

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(express.static(path.join(__dirname, 'public')));
app.use(express.urlencoded({ extended: true }));
app.set('trust proxy', true);

app.use(loadSessions);

// Template locals available everywhere
app.use(async (req, res, next) => {
  try {
    res.locals.settings = await getSettings();
    res.locals.fmt = (n) => fmt(n, res.locals.settings);
    res.locals.guest = req.guest;
    res.locals.staff = req.staff;
    res.locals.today = new Date().toISOString().slice(0, 10);
    next();
  } catch (err) { next(err); }
});

app.use('/', require('./routes/public'));
app.use('/', require('./routes/account'));
app.use('/', require('./routes/bookings'));
app.use('/management', require('./routes/management'));

// Legacy v1 URLs keep working (redirects, nothing removed):
app.get('/your-hotels', (req, res) => res.redirect('/my-bookings'));
app.get('/admin-login', (req, res) => res.redirect('/management/login'));
app.get('/admin/dashboard', (req, res) => res.redirect('/management'));
app.get('/admin/rooms/new', (req, res) => res.redirect('/management/rooms/new'));
app.get('/admin/logout', (req, res) => res.redirect('/management/logout'));

app.use((req, res) => res.status(404).render('error', { title: 'Page not found', message: 'That page does not exist. Try the home page.' }));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).render('error', { title: 'Something went wrong', message: 'Please try again in a moment.' });
});

if (require.main === module) {
  app.listen(PORT, () => console.log(`Aurora Hotel v2 running at http://localhost:${PORT}`));
}
module.exports = app;
