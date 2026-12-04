// Seed data — clearly labelled DEMO content. Rooms/facilities are sample
// data for the demo hotel "Aurora Hotel"; replace them from the management
// portal (rooms, facilities, settings) with the real hotel's information.
const { pool } = require('./db');
const notify = require('./notify');

const ROOMS = [
  { name: 'Standard Double Room', description: 'A bright, comfortable room with a double bed, work desk and garden view. Free Wi-Fi and breakfast included.', price: 3499, capacity: 2, max_adults: 2, max_children: 1, image_url: 'https://images.unsplash.com/photo-1590490360182-c33d57733427?auto=format&fit=crop&w=1200&q=80' },
  { name: 'Deluxe King Room', description: 'King bed, seating area and city view. Perfect for couples — free Wi-Fi, breakfast and late check-out.', price: 5499, capacity: 2, max_adults: 2, max_children: 1, image_url: 'https://images.unsplash.com/photo-1611892440504-42a792e24d32?auto=format&fit=crop&w=1200&q=80' },
  { name: 'Premium Suite', description: 'Separate living room, king bed and balcony. Our most spacious stay, with breakfast and lounge access.', price: 8999, capacity: 3, max_adults: 3, max_children: 2, image_url: 'https://images.unsplash.com/photo-1582719508461-905c673771fd?auto=format&fit=crop&w=1200&q=80' },
  { name: 'Family Room', description: 'Two double beds, plenty of space for four, and a kids’ corner. Free Wi-Fi and breakfast for the whole family.', price: 7499, capacity: 4, max_adults: 4, max_children: 3, image_url: 'https://images.unsplash.com/photo-1578683010236-d716f9a3f461?auto=format&fit=crop&w=1200&q=80' },
  { name: 'Executive Room', description: 'Quiet floor, king bed, work desk and lounge access. Built for business stays and early starts.', price: 6499, capacity: 2, max_adults: 2, max_children: 0, image_url: 'https://images.unsplash.com/photo-1591088398332-8a7791972843?auto=format&fit=crop&w=1200&q=80' },
  { name: 'Garden View Room', description: 'Ground-floor room opening onto the garden. Double bed, reading nook and a slow morning built in.', price: 4499, capacity: 2, max_adults: 2, max_children: 1, image_url: 'https://images.unsplash.com/photo-1631049307264-da0ec9d70304?auto=format&fit=crop&w=1200&q=80' },
];

// Demo defaults — the portal flags these so staff replace/deactivate them
// with the hotel's actual facilities. (Architecture v2, Section 8.)
const FACILITIES = [
  { name: 'Swimming Pool', description: 'Outdoor pool, open 6am–9pm.', image_url: 'https://images.unsplash.com/photo-1576013551627-0cc20b96c2a7?auto=format&fit=crop&w=1200&q=80' },
  { name: 'Restaurant', description: 'All-day dining; breakfast included with every room.', image_url: 'https://images.unsplash.com/photo-1414235077428-338989a2e8c0?auto=format&fit=crop&w=1200&q=80' },
  { name: 'Spa & Wellness', description: 'Massage and wellness treatments by appointment.', image_url: 'https://images.unsplash.com/photo-1544161515-4ab6ce6db874?auto=format&fit=crop&w=1200&q=80' },
  { name: 'Fitness Centre', description: 'Gym open 24 hours for in-house guests.', image_url: 'https://images.unsplash.com/photo-1534438327276-14e5300c3a48?auto=format&fit=crop&w=1200&q=80' },
  { name: 'Banquet & Events', description: 'Hall for weddings and conferences, up to 200 guests.', image_url: 'https://images.unsplash.com/photo-1519167758481-83f550bb49b3?auto=format&fit=crop&w=1200&q=80' },
  { name: 'Room Service', description: 'In-room dining, 7am–11pm.', image_url: 'https://images.unsplash.com/photo-1540541338287-41700207dee6?auto=format&fit=crop&w=1200&q=80' },
];

async function seedAll() {
  const [[{ n }]] = await pool.query('SELECT COUNT(*) AS n FROM rooms');
  if (n === 0) {
    for (const r of ROOMS) {
      await pool.query('INSERT INTO rooms (name, description, price, capacity, max_adults, max_children, image_url) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [r.name, r.description, r.price, r.capacity, r.max_adults, r.max_children, r.image_url]);
    }
    console.log(`Seeded ${ROOMS.length} demo rooms.`);
  }
  const [[{ n: f }]] = await pool.query('SELECT COUNT(*) AS n FROM facilities');
  if (f === 0) {
    let i = 0;
    for (const fac of FACILITIES) {
      await pool.query('INSERT INTO facilities (name, description, image_url, sort_order) VALUES (?, ?, ?, ?)', [fac.name, fac.description, fac.image_url, i++]);
    }
    console.log(`Seeded ${FACILITIES.length} demo facilities (replace with real ones in the portal).`);
  }
  for (const [key, tpl] of Object.entries(notify.DEFAULT_TEMPLATES)) {
    for (const channel of ['email', 'whatsapp']) {
      await pool.query('INSERT IGNORE INTO notification_templates (template_key, channel, subject, body) VALUES (?, ?, ?, ?)',
        [key, channel, tpl.subject, tpl.body]);
    }
  }
}

module.exports = { seedAll, ROOMS, FACILITIES };
