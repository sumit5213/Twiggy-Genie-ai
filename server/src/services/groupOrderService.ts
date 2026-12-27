import crypto from 'node:crypto';
import { DbClient } from '../db/client.js';
import { GroupOrderRecord, UserProfile } from '../types.js';
import { addToCart, CommerceError } from './commerceService.js';

export async function createGroupOrder(
  db: DbClient,
  host: UserProfile,
  restaurantId: string
): Promise<GroupOrderRecord> {
  const rest = await db.queryOne<{
    id: string;
    name: string;
    city: string;
    is_open: number | boolean;
  }>('SELECT id, name, city, is_open FROM restaurants WHERE UPPER(id) = UPPER(?)', [
    restaurantId.trim(),
  ]);
  if (!rest) {
    throw new CommerceError('RESTAURANT_NOT_FOUND', `Restaurant ${restaurantId} not found`, 404);
  }
  if (!rest.is_open) {
    throw new CommerceError(
      'RESTAURANT_CLOSED',
      `${rest.name} is currently closed and cannot host a group order.`,
      400
    );
  }

  const id = `grp_${crypto.randomUUID()}`;
  const shareCode = crypto.randomBytes(3).toString('hex').toUpperCase();
  const now = new Date().toISOString();

  await db.execute(
    `INSERT INTO group_orders (id, share_code, host_user_id, host_name, restaurant_id, restaurant_name, city, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'OPEN', ?)`,
    [id, shareCode, host.id, host.name, rest.id, rest.name, rest.city, now]
  );

  return getGroupOrder(db, shareCode);
}

export async function getGroupOrder(db: DbClient, shareCode: string): Promise<GroupOrderRecord> {
  const row = await db.queryOne<{
    id: string;
    share_code: string;
    host_user_id: string;
    host_name: string;
    restaurant_id: string;
    restaurant_name: string;
    city: string;
    status: 'OPEN' | 'LOCKED' | 'ORDERED';
    created_at: string;
  }>('SELECT * FROM group_orders WHERE UPPER(share_code) = UPPER(?)', [shareCode.trim()]);

  if (!row) {
    throw new CommerceError('GROUP_NOT_FOUND', 'Group order link not found.', 404);
  }

  const itemRows = await db.query<{
    id: string;
    contributor_name: string;
    dish_id: string;
    quantity: number;
    dish_name: string;
    veg_type: 'veg' | 'egg' | 'nonveg';
    allergens_json: string;
    price: number;
  }>(
    `SELECT gi.id, gi.contributor_name, gi.dish_id, gi.quantity,
            d.name AS dish_name, d.veg_type, d.allergens_json, d.price
     FROM group_order_items gi
     JOIN dishes d ON d.id = gi.dish_id
     WHERE gi.group_order_id = ?
     ORDER BY gi.created_at ASC`,
    [row.id]
  );

  const items = itemRows.map((it) => ({
    id: it.id,
    contributor_name: it.contributor_name,
    dish_id: it.dish_id,
    dish_name: it.dish_name,
    veg_type: it.veg_type,
    allergens: JSON.parse(it.allergens_json || '[]'),
    unit_price: Number(it.price),
    quantity: Number(it.quantity),
    line_total: Number(it.price) * Number(it.quantity),
  }));

  return {
    ...row,
    items,
    total: items.reduce((s, it) => s + it.line_total, 0),
  };
}

export async function addGroupOrderItem(
  db: DbClient,
  shareCode: string,
  input: { contributor_name: string; dish_id: string; quantity?: number }
): Promise<GroupOrderRecord> {
  const grp = await getGroupOrder(db, shareCode);
  if (grp.status !== 'OPEN') {
    throw new CommerceError('GROUP_LOCKED', 'This group order is no longer accepting items.', 400);
  }
  const dish = await db.queryOne<{ id: string; restaurant_id: string }>(
    'SELECT id, restaurant_id FROM dishes WHERE UPPER(id) = UPPER(?)',
    [input.dish_id.trim()]
  );
  if (!dish || dish.restaurant_id !== grp.restaurant_id) {
    throw new CommerceError(
      'INVALID_DISH',
      `Dish must belong to ${grp.restaurant_name} (${grp.restaurant_id}).`,
      400
    );
  }
  const qty = Math.max(1, Math.min(20, Math.round(input.quantity ?? 1)));
  await db.execute(
    `INSERT INTO group_order_items (id, group_order_id, contributor_name, dish_id, quantity, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      `gi_${crypto.randomUUID()}`,
      grp.id,
      input.contributor_name.trim() || 'Friend',
      dish.id,
      qty,
      new Date().toISOString(),
    ]
  );
  return getGroupOrder(db, shareCode);
}

export async function mergeGroupOrderToHostCart(
  db: DbClient,
  host: UserProfile,
  shareCode: string
) {
  const grp = await getGroupOrder(db, shareCode);
  if (grp.host_user_id !== host.id) {
    throw new CommerceError('FORBIDDEN', 'Only the group host can import items into their cart.', 403);
  }
  if (grp.items.length === 0) {
    throw new CommerceError('EMPTY_GROUP', 'No items in group order yet.', 400);
  }
  const skipped: Array<{ dish_name: string; contributor: string; reason: string }> = [];
  let addedCount = 0;

  for (let i = 0; i < grp.items.length; i++) {
    const it = grp.items[i];
    try {
      await addToCart(db, host, {
        dish_id: it.dish_id,
        quantity: it.quantity,
        replace_cart: i === 0,
      });
      addedCount += 1;
    } catch (err) {
      skipped.push({
        dish_name: it.dish_name,
        contributor: it.contributor_name,
        reason: err instanceof Error ? err.message : 'Blocked by profile guardrails',
      });
    }
  }

  return { group: grp, added_count: addedCount, skipped };
}
