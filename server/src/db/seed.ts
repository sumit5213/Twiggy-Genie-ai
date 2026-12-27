import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { assertNoDbError, DbClient } from './client.js';
import { initializeSchema } from './schema.js';
import { CITY_PRESETS } from '../utils/cities.js';
import { Dish, Restaurant } from '../types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '../../data');

export function hashPassword(password: string): string {
  const secret = process.env.AUTH_SECRET ?? 'twiggy-dev-secret';
  return crypto.createHmac('sha256', secret).update(password).digest('hex');
}

export async function seedDatabase(
  db: DbClient,
  force = false
): Promise<{
  restaurantsSeeded: number;
  dishesSeeded: number;
  demoUsersSeeded: number;
}> {
  await initializeSchema(db);

  const { count: existingCount, error: countErr } = await db
    .from('restaurants')
    .select('id', { count: 'exact' })
    .limit(1);
  assertNoDbError(countErr, 'count restaurants');

  let restaurantsSeeded = 0;
  let dishesSeeded = 0;

  if ((existingCount ?? 0) === 0 || force) {
    const restaurantsRaw = JSON.parse(
      fs.readFileSync(path.join(DATA_DIR, 'restaurants.json'), 'utf8')
    ) as Restaurant[];
    const dishesRaw = JSON.parse(
      fs.readFileSync(path.join(DATA_DIR, 'dishes.json'), 'utf8')
    ) as Dish[];

    if (force) {
      const { error: delDishErr } = await db.from('dishes').delete().neq('id', '__none__');
      assertNoDbError(delDishErr, 'delete dishes');
      const { error: delRestErr } = await db.from('restaurants').delete().neq('id', '__none__');
      assertNoDbError(delRestErr, 'delete restaurants');
    }

    const restRows = restaurantsRaw.map((r) => ({
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      description: r.description,
      lat: r.lat,
      lng: r.lng,
      rating: r.rating,
      open_hours: r.open_hours,
      is_open: Boolean(r.is_open),
      price_band: r.price_band,
    }));

    const { error: restUpsertErr } = await db
      .from('restaurants')
      .upsert(restRows, { onConflict: 'id' });
    assertNoDbError(restUpsertErr, 'upsert restaurants');
    restaurantsSeeded = restRows.length;

    const dishRows = dishesRaw.map((d) => ({
      id: d.id,
      restaurant_id: d.restaurant_id,
      name: d.name,
      veg_type: d.veg_type,
      jain_friendly: Boolean(d.jain_friendly),
      spice_level: d.spice_level,
      allergens_json: JSON.stringify(d.allergens ?? []),
      price: d.price,
      prep_minutes: d.prep_minutes,
      rating: d.rating,
    }));

    const chunkSize = 500;
    for (let i = 0; i < dishRows.length; i += chunkSize) {
      const chunk = dishRows.slice(i, i + chunkSize);
      const { error: dishUpsertErr } = await db
        .from('dishes')
        .upsert(chunk, { onConflict: 'id' });
      assertNoDbError(dishUpsertErr, `upsert dishes batch ${i}`);
      dishesSeeded += chunk.length;
    }
  }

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
    const { data: existing, error: exErr } = await db
      .from('users')
      .select('id')
      .eq('id', u.id)
      .maybeSingle();
    assertNoDbError(exErr, `check demo user ${u.id}`);

    if (!existing) {
      const preset = CITY_PRESETS[u.city];
      const { error: insErr } = await db.from('users').insert({
        id: u.id,
        email: u.email,
        password_hash: hashPassword('twiggy123'),
        name: u.name,
        city: preset.name,
        address: preset.defaultAddress,
        lat: preset.lat,
        lng: preset.lng,
        diet: u.diet,
        allergens_json: JSON.stringify(u.allergens),
        budget: u.budget,
        is_eval: false,
        created_at: now,
      });
      assertNoDbError(insErr, `insert demo user ${u.id}`);
      demoUsersSeeded += 1;
    }
  }

  const { data: existingOrder, error: ordCheckErr } = await db
    .from('orders')
    .select('id')
    .eq('user_id', 'user_demo_aarav')
    .limit(1)
    .maybeSingle();
  assertNoDbError(ordCheckErr, 'check demo order');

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

    const orderRows = pastOrders.map((po) => {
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
      return {
        id: po.id,
        user_id: po.user_id,
        restaurant_id: po.restaurant_id,
        restaurant_name: po.restaurant_name,
        items_json: JSON.stringify(items),
        subtotal: po.price,
        delivery_fee: deliveryFee,
        taxes,
        total,
        delivery_address: CITY_PRESETS.Bengaluru.defaultAddress,
        eta_minutes: 24,
        status: 'DELIVERED',
        status_history_json: JSON.stringify([
          { status: 'PLACED', timestamp: pastTs, note: 'Order placed' },
          { status: 'DELIVERED', timestamp: pastTs, note: 'Delivered to Indiranagar' },
        ]),
        created_at: pastTs,
        updated_at: pastTs,
      };
    });

    const { error: ordInsErr } = await db
      .from('orders')
      .upsert(orderRows, { onConflict: 'id' });
    assertNoDbError(ordInsErr, 'insert demo past orders');
  }

  return { restaurantsSeeded, dishesSeeded, demoUsersSeeded };
}
