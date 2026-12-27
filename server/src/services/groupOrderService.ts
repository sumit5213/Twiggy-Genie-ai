import crypto from 'node:crypto';
import { assertNoDbError, DbClient } from '../db/client.js';
import { GroupOrderRecord, UserProfile } from '../types.js';
import { addToCart, CommerceError } from './commerceService.js';

export async function createGroupOrder(
  db: DbClient,
  host: UserProfile,
  restaurantId: string
): Promise<GroupOrderRecord> {
  const { data: rest, error } = await db
    .from('restaurants')
    .select('id, name, city, is_open')
    .ilike('id', restaurantId.trim())
    .maybeSingle();
  assertNoDbError(error, 'createGroupOrder restaurant lookup');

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

  const { error: insErr } = await db.from('group_orders').insert({
    id,
    share_code: shareCode,
    host_user_id: host.id,
    host_name: host.name,
    restaurant_id: rest.id,
    restaurant_name: rest.name,
    city: rest.city,
    status: 'OPEN',
    created_at: now,
  });
  assertNoDbError(insErr, 'createGroupOrder insert');

  return getGroupOrder(db, shareCode);
}

export async function getGroupOrder(db: DbClient, shareCode: string): Promise<GroupOrderRecord> {
  const { data: row, error } = await db
    .from('group_orders')
    .select('*')
    .ilike('share_code', shareCode.trim())
    .maybeSingle();
  assertNoDbError(error, 'getGroupOrder');

  if (!row) {
    throw new CommerceError('GROUP_NOT_FOUND', 'Group order link not found.', 404);
  }

  const { data: itemRows, error: itemsErr } = await db
    .from('group_order_items')
    .select('id, contributor_name, dish_id, quantity, created_at')
    .eq('group_order_id', row.id)
    .order('created_at', { ascending: true });
  assertNoDbError(itemsErr, 'getGroupOrder items');

  const rawItems = itemRows ?? [];
  const dishIds = Array.from(new Set(rawItems.map((it: any) => it.dish_id)));
  const dishMap = new Map<string, any>();

  if (dishIds.length > 0) {
    const { data: dishes, error: dishesErr } = await db
      .from('dishes')
      .select('id, name, veg_type, allergens_json, price')
      .in('id', dishIds);
    assertNoDbError(dishesErr, 'getGroupOrder dishes');
    for (const d of dishes ?? []) {
      dishMap.set(d.id, d);
    }
  }

  const items = rawItems
    .map((it: any) => {
      const dish = dishMap.get(it.dish_id);
      if (!dish) return null;
      const unitPrice = Number(dish.price);
      const qty = Number(it.quantity);
      return {
        id: it.id,
        contributor_name: it.contributor_name,
        dish_id: it.dish_id,
        dish_name: dish.name,
        veg_type: dish.veg_type as 'veg' | 'egg' | 'nonveg',
        allergens: JSON.parse(dish.allergens_json || '[]'),
        unit_price: unitPrice,
        quantity: qty,
        line_total: unitPrice * qty,
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  return {
    id: row.id,
    share_code: row.share_code,
    host_user_id: row.host_user_id,
    host_name: row.host_name,
    restaurant_id: row.restaurant_id,
    restaurant_name: row.restaurant_name,
    city: row.city,
    status: row.status,
    created_at: row.created_at,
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
  const { data: dish, error: dishErr } = await db
    .from('dishes')
    .select('id, restaurant_id')
    .ilike('id', input.dish_id.trim())
    .maybeSingle();
  assertNoDbError(dishErr, 'addGroupOrderItem dish');

  if (!dish || dish.restaurant_id !== grp.restaurant_id) {
    throw new CommerceError(
      'INVALID_DISH',
      `Dish must belong to ${grp.restaurant_name} (${grp.restaurant_id}).`,
      400
    );
  }

  const qty = Math.max(1, Math.min(20, Math.round(input.quantity ?? 1)));
  const { error: insErr } = await db.from('group_order_items').insert({
    id: `gi_${crypto.randomUUID()}`,
    group_order_id: grp.id,
    contributor_name: input.contributor_name.trim() || 'Friend',
    dish_id: dish.id,
    quantity: qty,
    created_at: new Date().toISOString(),
  });
  assertNoDbError(insErr, 'addGroupOrderItem insert');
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
