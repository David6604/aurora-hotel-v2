// Notification system — templates + provider interface + log.
// Providers: DemoEmailProvider / DemoWhatsAppProvider write the message to
// the notifications table with status 'demo'. A real provider (SMTP,
// WhatsApp Business API) implements the same interface and returns
// status 'sent' with its provider reference. Demo messages are ALWAYS
// labelled demo and are never reported as delivered.
const { pool } = require('./db');

const DEFAULT_TEMPLATES = {
  booking_confirmation: { subject: 'Booking confirmed — {{hotel}}', body: 'Hello {{name}}, your booking at {{hotel}} is confirmed. Room: {{room}}. Check-in: {{check_in}}. Check-out: {{check_out}}. Total: {{total}}. Booking #{{booking_id}}.' },
  booking_cancelled: { subject: 'Booking cancelled — {{hotel}}', body: 'Hello {{name}}, your booking #{{booking_id}} at {{hotel}} ({{room}}, {{check_in}}) has been cancelled. {{refund_note}}' },
  refund_processed: { subject: 'Refund processed — {{hotel}}', body: 'Hello {{name}}, a refund of {{amount}} for booking #{{booking_id}} has been processed. Reference: {{ref}}.' },
  offer: { subject: '{{title}} — {{hotel}}', body: '{{body}}' },
  registration_confirmation: { subject: 'Welcome to {{hotel}}', body: 'Hello {{name}}, your account at {{hotel}} is ready. You can now book rooms and manage your stays online.' },
  otp_code: { subject: 'Your verification code — {{hotel}}', body: 'Your code for {{purpose}} is {{code}}. It expires in {{minutes}} minutes. If you did not request this, ignore this message.' },
  security_alert: { subject: 'Security alert — {{hotel}}', body: 'Hello {{name}}, {{event}} on your account at {{hotel}}. If this was not you, reset your password immediately.' },
};

class DemoEmailProvider {
  async send() { return { status: 'demo', providerRef: 'demo-email-' + Date.now() }; }
}
class DemoWhatsAppProvider {
  async send() { return { status: 'demo', providerRef: 'demo-whatsapp-' + Date.now() }; }
}
// Future real providers implement the same shape, e.g.:
// class SmtpEmailProvider { async send({to, subject, body}) { ... return { status: 'sent', providerRef: messageId }; } }
// class WhatsAppBusinessProvider { async send({to, body}) { ... } }
const providers = { email: new DemoEmailProvider(), whatsapp: new DemoWhatsAppProvider() };

function render(text, vars) {
  return String(text || '').replace(/\{\{(\w+)\}\}/g, (_, k) => (vars[k] !== undefined ? vars[k] : ''));
}

async function getTemplate(key, channel) {
  const [[row]] = await pool.query(
    'SELECT * FROM notification_templates WHERE template_key = ? AND channel = ? AND is_active = 1',
    [key, channel]
  );
  if (row) return row;
  const d = DEFAULT_TEMPLATES[key];
  return d ? { subject: d.subject, body: d.body } : { subject: key, body: '' };
}

async function send({ channel = 'email', to, template, vars = {}, bookingId = null, offerId = null }) {
  const [[settings]] = await pool.query('SELECT hotel_name FROM settings WHERE id = 1');
  const allVars = { hotel: settings ? settings.hotel_name : 'Aurora Hotel', ...vars };
  const tpl = await getTemplate(template, channel);
  const subject = render(tpl.subject, allVars);
  const body = render(tpl.body, allVars);
  const result = await providers[channel].send({ to, subject, body });
  const [ins] = await pool.query(
    'INSERT INTO notifications (recipient, channel, template_key, subject, body, status, provider_ref, booking_id, offer_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [to, channel, template, subject, body, result.status, result.providerRef, bookingId, offerId]
  );
  return { id: ins.insertId, status: result.status };
}

async function log() {
  const [rows] = await pool.query('SELECT * FROM notifications ORDER BY id DESC LIMIT 200');
  return rows;
}

module.exports = { send, log, render, DEFAULT_TEMPLATES, providers };
