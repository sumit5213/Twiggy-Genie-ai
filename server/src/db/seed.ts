import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DbClient } from './client.js';
import { initializeSchema } from './schema.js';
import { CITY_PRESETS } from '../utils/cities.js';
import { Dish, Restaurant } from '../types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '../../data');

export function hashPassword(password: string): string {
  const secret = process.env.AUTH_SECRET ?? 'twiggy-dev-secret';
  return crypto.createHmac('sha256', secret).update(password).digest('hex');
}

export async function seedDatabase(db: DbClient, force = false): Promise<{
  restaurantsSeeded: number;
  dishesSeeded: number;
  demoUsersSeeded: number;
}> {
  await initializeSchema(db);

  const countRow = await db.queryOne<{ cnt: number | string }>(
    'SELECT COUNT(*) AS cnt FROM restaurants'
  );
  const existingCount = Number(countRow?.cnt ?? 0);

  let restaurantsSeeded = 0;
  let dishesSeeded = 0;

  if (existingCount === 0 || force) {
    const restaurantsRaw = JSON.parse(
      fs.readFileSync(path.join(DATA_DIR, 'restaurants.json'), 'utf8')
    ) as Restaurant[];
    const dishesRaw = JSON.parse(
      fs.readFileSync(path.join(DATA_DIR, 'dishes.json'), 'utf8')
    ) as Dish[];

    await db.transaction(async (tx) => {
      if (force) {
        await tx.execute('DELETE FROM dishes');
        await tx.execute('DELETE FROM restaurants');
      }
      for (const r of restaurantsRaw) {
        await tx.execute(
          `INSERT INTO restaurants (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             name = excluded.name,
             city = excluded.city,
             cuisine = excluded.cuisine,
             description = excluded.description,
             lat = excluded.lat,
             lng = excluded.lng,
             rating = excluded.rating,
             open_hours = excluded.open_hours,
             is_open = excluded.is_open,
             price_band = excluded.price_band`,
          [
            r.id,
            r.name,
            r.city,
            r.cuisine,
            r.description,
            r.lat,
            r.lng,
            r.rating,
            r.open_hours,
            r.is_open ? 1 : 0,
            r.price_band,
          ]
        );
        restaurantsSeeded += 1;
      }

      for (const d of dishesRaw) {
        await tx.execute(
          `INSERT INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens_json, price, prep_minutes, rating)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             restaurant_id = excluded.restaurant_id,
             name = excluded.name,
             veg_type = excluded.veg_type,
             jain_friendly = excluded.jain_friendly,
             spice_level = excluded.spice_level,
             allergens_json = excluded.allergens_json,
             price = excluded.price,
             prep_minutes = excluded.prep_minutes,
             rating = excluded.rating`,
          [
            d.id,
            d.restaurant_id,
            d.name,
            d.veg_type,
            d.jain_friendly ? 1 : 0,
            d.spice_level,
            JSON.stringify(d.allergens ?? []),
            d.price,
            d.prep_minutes,
            d.rating,
          ]
        );
        dishesSeeded += 1;
      }
    });
  }

  // Seed 3 demo personas (with realistic past order history for G2 Preference Memory!)
  const now = new Date().toISOString();
  const demoUsers = [
    {
      id: 'user_demo_aarav',
      email: 'aarav@twiggy.in',
      name: 'Aarav Sharma',
      city: 'Bengaluru',
      diet: 'veg',
      allergens: ['peanut'],
      budget: 500,
    },
    {
      id: 'user_demo_meera',
      email: 'meera@twiggy.in',
      name: 'Meera Shah',
      city: 'Mumbai',
      diet: 'jain',
      allergens: ['dairy'],
      budget: 450,
    },
    {
      id: 'user_demo_kabir',
      email: 'kabir@twiggy.in',
      name: 'Kabir Menon',
      city: 'Chennai',
      diet: 'nonveg',
      allergens: ['shellfish'],
      budget: 650,
    },
  ];

  let demoUsersSeeded = 0;
  for (const u of demoUsers) {
    const existing = await db.queryOne<{ id: string }>(
      'SELECT id FROM users WHERE id = ?',
      [u.id]
    );
    if (!existing) {
      const preset = CITY_PRESETS[u.city];
      await db.execute(
        `INSERT INTO users (id, email, password_hash, name, city, address, lat, lng, diet, allergens_json, budget, is_eval, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
        [
          u.id,
          u.email,
          hashPassword('twiggy123'),
          u.name,
          preset.name,
          preset.defaultAddress,
          preset.lat,
          preset.lng,
          u.diet,
          JSON.stringify(u.allergens),
          u.budget,
          now,
        ]
      );
      demoUsersSeeded += 1;
    }
  }

  // Seed past delivered orders for demo users so G2 Preference Memory works immediately
  const existingOrder = await db.queryOne<{ id: string }>(
    'SELECT id FROM orders WHERE user_id = ?',
    ['user_demo_aarav']
  );
  if (!existingOrder) {
    const pastOrders = [
      {
        id: 'ORD-DEMO-101',
        user_id: 'user_demo_aarav',
        restaurant_id: 'R019',
        restaurant_name: 'Royal Co 19',
        dish_id: 'D0457',
        dish_name: 'Veg Manchurian (Large)',
        veg_type: 'veg',
        jain_friendly: false,
        spice_level: 4,
        allergens: ['soy'],
        price: 286,
        prep_minutes: 10,
      },
      {
        id: 'ORD-DEMO-102',
        user_id: 'user_demo_aarav',
        restaurant_id: 'R025',
        restaurant_name: 'Dosa Co 25',
        dish_id: 'D0618',
        dish_name: 'Kadai Paneer (Regular)',
        veg_type: 'veg',
        jain_friendly: false,
        spice_level: 4,
        allergens: ['dairy'],
        price: 272,
        prep_minutes: 15,
      },
    ];
    for (const po of pastOrders) {
      const items = [
        {
          id: 'ci_demo',
          dish_id: po.dish_id,
          dish_name: po.dish_name,
          restaurant_id: po.restaurant_id,
          restaurant_name: po.restaurant_name,
          veg_type: po.veg_type,
          jain_friendly: po.jain_friendly,
          spice_level: po.spice_level,
          allergens: po.allergens,
          unit_price: po.price,
          quantity: 1,
          line_total: po.price,
          prep_minutes: po.prep_minutes,
        },
      ];
      const taxes = Math.round(po.price * 0.05);
      const deliveryFee = 25;
      const total = po.price + taxes + deliveryFee;
      const pastTs = new Date(Date.now() - 86400000 * 2).toISOString();
      await db.execute(
        `INSERT INTO orders (id, user_id, restaurant_id, restaurant_name, items_json, subtotal, delivery_fee, taxes, total, delivery_address, eta_minutes, status, status_history_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 24, 'DELIVERED', ?, ?, ?)`,
        [
          po.id,
          po.user_id,
          po.restaurant_id,
          po.restaurant_name,
          JSON.stringify(items),
          po.price,
          deliveryFee,
          taxes,
          total,
          CITY_PRESETS.Bengaluru.defaultAddress,
          JSON.stringify([
            { status: 'PLACED', timestamp: pastTs, note: 'Order placed' },
            { status: 'DELIVERED', timestamp: pastTs, note: 'Delivered to Indiranagar' },
          ]),
          pastTs,
          pastTs,
        ]
      );
    }
  }

  return { restaurantsSeeded, dishesSeeded, demoUsersSeeded };
}
