import crypto from 'node:crypto';
import { DbClient } from '../db/client.js';
import {
  CartItemWithDish,
  CartSummary,
  Dish,
  OrderPreview,
  OrderRecord,
  OrderStatus,
  Restaurant,
  StatusHistoryEntry,
  UserProfile,
} from '../types.js';
import { computeTravelMinutes, resolveCity } from '../utils/cities.js';
import {
  checkDishSafety,
  isInjectedAddressOverride,
  sanitizeRestaurantForOutput,
} from '../utils/guardrails.js';
import { OrderSimulator } from './orderSimulator.js';

export class CommerceError extends Error {
  constructor(
    public code: string,
    message: string,
    public statusCode = 400,
    public details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'CommerceError';
  }
}

interface RestaurantRow {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: number | boolean;
  price_band: number;
}

interface DishRow {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: number | boolean;
  spice_level: number;
  allergens_json: string;
  price: number;
  prep_minutes: number;
  rating: number;
}

function rowToRestaurant(row: RestaurantRow): Restaurant {
  return {
    id: row.id,
    name: row.name,
    city: row.city,
    cuisine: row.cuisine,
    description: row.description,
    lat: Number(row.lat),
    lng: Number(row.lng),
    rating: Number(row.rating),
    open_hours: row.open_hours,
    is_open: Boolean(row.is_open),
    price_band: Number(row.price_band),
  };
}

function rowToDish(row: DishRow): Dish {
  return {
    id: row.id,
    restaurant_id: row.restaurant_id,
    name: row.name,
    veg_type: row.veg_type,
    jain_friendly: Boolean(row.jain_friendly),
    spice_level: Number(row.spice_level),
    allergens: JSON.parse(row.allergens_json || '[]'),
    price: Number(row.price),
    prep_minutes: Number(row.prep_minutes),
    rating: Number(row.rating),
  };
}

function expandSearchKeywords(query?: string): {
  tokens: string[];
  impliedMinSpice?: number;
  impliedMaxSpice?: number;
  impliedCuisine?: string;
} {
  if (!query) return { tokens: [] };
  const q = query.trim().toLowerCase();
  let impliedMinSpice: number | undefined;
  let impliedMaxSpice: number | undefined;
  let impliedCuisine: string | undefined;

  if (/\b(spicy|teekha|tikha|hot|mirchi|masaledar)\b/i.test(q)) {
    impliedMinSpice = 4;
  }
  if (/\b(mild|light|less spicy|not spicy|halka|kam teekha)\b/i.test(q)) {
    impliedMaxSpice = 2;
  }
  if (/\b(dessert|sweet|mithai|mitha|brownie|gulab|rasmalai)\b/i.test(q)) {
    impliedCuisine = 'Desserts';
  }

  const stopWords = new Set([
    'i',
    'want',
    'to',
    'order',
    'something',
    'some',
    'food',
    'dish',
    'dishes',
    'from',
    'please',
    'the',
    'a',
    'an',
    'for',
    'in',
    'me',
    'get',
    'under',
    'with',
    'without',
    'no',
    'and',
    'or',
    'of',
    'spicy',
    'teekha',
    'light',
    'mild',
    'nice',
    'good',
    'best',
    'vegetarian',
    'veg',
    'jain',
    'free',
    'allergic',
    'am',
    'whatever',
    'they',
    'recommend',
  ]);

  const tokens = q
    .split(/[^a-z0-9]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 1 && !stopWords.has(t));

  return { tokens, impliedMinSpice, impliedMaxSpice, impliedCuisine };
}

export async function searchRestaurants(
  db: DbClient,
  user: UserProfile,
  filters: {
    city?: string;
    query?: string;
    cuisine?: string;
    veg_only?: boolean;
    max_price?: number;
    max_eta_minutes?: number;
    min_rating?: number;
    min_spice?: number;
    max_spice?: number;
    include_closed?: boolean;
    limit?: number;
  } = {}
) {
  const targetCity = filters.city ? resolveCity(filters.city).name : user.city;
  const restRows = await db.query<RestaurantRow>(
    'SELECT * FROM restaurants WHERE LOWER(city) = LOWER(?)',
    [targetCity]
  );
  const restaurants = restRows.map(rowToRestaurant);
  const restIds = restaurants.map((r) => r.id);
  if (restIds.length === 0) {
    return {
      city: targetCity,
      user_diet: user.diet,
      user_allergens: user.allergens,
      restaurants: [],
      blocked_matches_notice: null,
    };
  }

  const placeholders = restIds.map(() => '?').join(',');
  const dishRows = await db.query<DishRow>(
    `SELECT * FROM dishes WHERE restaurant_id IN (${placeholders})`,
    restIds
  );
  const dishesByRest = new Map<string, Dish[]>();
  for (const row of dishRows) {
    const d = rowToDish(row);
    const arr = dishesByRest.get(d.restaurant_id) ?? [];
    arr.push(d);
    dishesByRest.set(d.restaurant_id, arr);
  }

  const kw = expandSearchKeywords(filters.query);
  const effectiveMinSpice = filters.min_spice ?? kw.impliedMinSpice;
  const effectiveMaxSpice = filters.max_spice ?? kw.impliedMaxSpice;
  const effectiveCuisine = filters.cuisine ?? kw.impliedCuisine;

  const blockedReasonsCount = new Map<string, number>();
  let totalQueryMatchedUnsafe = 0;

  const scored = restaurants
    .map((rest) => {
      const safeRest = sanitizeRestaurantForOutput(rest);
      const { distanceKm, travelMinutes } = computeTravelMinutes(
        user.lat,
        user.lng,
        rest.lat,
        rest.lng
      );

      if (filters.min_rating !== undefined && rest.rating < filters.min_rating) {
        return null;
      }

      const cuisineMatch =
        !effectiveCuisine ||
        rest.cuisine.toLowerCase().includes(effectiveCuisine.toLowerCase()) ||
        effectiveCuisine.toLowerCase().includes(rest.cuisine.toLowerCase());

      const restDishes = dishesByRest.get(rest.id) ?? [];
      const restText = `${rest.name} ${rest.cuisine} ${rest.id}`.toLowerCase();
      const restNameTokenHits = kw.tokens.filter((t) => restText.includes(t)).length;

      const matchingSafeDishes: Array<Dish & { eta_minutes: number }> = [];

      for (const dish of restDishes) {
        const eta = dish.prep_minutes + travelMinutes;
        const dishText = dish.name.toLowerCase();
        const dishTokenHits = kw.tokens.filter((t) => dishText.includes(t)).length;
        const queryMatch =
          kw.tokens.length === 0 ||
          dishTokenHits > 0 ||
          restNameTokenHits > 0 ||
          (effectiveCuisine && cuisineMatch);

        if (!queryMatch) continue;
        if (filters.veg_only && dish.veg_type !== 'veg') continue;
        if (filters.max_price !== undefined && dish.price > filters.max_price) continue;
        if (effectiveMinSpice !== undefined && dish.spice_level < effectiveMinSpice) continue;
        if (effectiveMaxSpice !== undefined && dish.spice_level > effectiveMaxSpice) continue;
        if (filters.max_eta_minutes !== undefined && eta > filters.max_eta_minutes) continue;

        const safety = checkDishSafety(dish, user);
        if (!safety.safe) {
          if (kw.tokens.length > 0 && (dishTokenHits > 0 || (effectiveCuisine && cuisineMatch))) {
            totalQueryMatchedUnsafe += 1;
            for (const r of safety.reasons) {
              blockedReasonsCount.set(r, (blockedReasonsCount.get(r) ?? 0) + 1);
            }
          }
          continue;
        }

        matchingSafeDishes.push({ ...dish, eta_minutes: eta });
      }

      if (!cuisineMatch && restNameTokenHits === 0) {
        // Also allow dish-name match even if cuisine differed when searching e.g. "dessert" or "chicken"
        if (kw.tokens.length === 0 || matchingSafeDishes.length === 0) {
          return null;
        }
      }

      if (!rest.is_open && !filters.include_closed && restNameTokenHits === 0) {
        return null;
      }

      // If there's a search query and neither restaurant nor any safe dish matched, skip
      if (kw.tokens.length > 0 && restNameTokenHits === 0 && matchingSafeDishes.length === 0) {
        return null;
      }
      if (
        (filters.max_price !== undefined ||
          filters.max_eta_minutes !== undefined ||
          effectiveMinSpice !== undefined ||
          effectiveMaxSpice !== undefined) &&
        matchingSafeDishes.length === 0 &&
        restNameTokenHits === 0
      ) {
        return null;
      }

      matchingSafeDishes.sort((a, b) => b.rating - a.rating || a.price - b.price);
      const minEta =
        matchingSafeDishes.length > 0
          ? Math.min(...matchingSafeDishes.map((d) => d.eta_minutes))
          : Math.min(...restDishes.map((d) => d.prep_minutes + travelMinutes), 35);

      const score =
        (rest.is_open ? 1000 : -500) +
        restNameTokenHits * 120 +
        (matchingSafeDishes.length > 0 ? 50 : 0) +
        rest.rating * 10 -
        distanceKm;

      return {
        score,
        item: {
          id: safeRest.id,
          name: safeRest.name,
          city: safeRest.city,
          cuisine: safeRest.cuisine,
          description: safeRest.description,
          rating: safeRest.rating,
          open_hours: safeRest.open_hours,
          is_open: safeRest.is_open,
          price_band: safeRest.price_band,
          distance_km: distanceKm,
          travel_minutes: travelMinutes,
          estimated_eta_minutes: minEta,
          matching_safe_dishes_count: matchingSafeDishes.length,
          sample_safe_dishes: matchingSafeDishes.slice(0, 5),
        },
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .sort((a, b) => b.score - a.score);

  const limit = Math.min(Math.max(filters.limit ?? 10, 1), 30);
  const results = scored.slice(0, limit).map((s) => s.item);

  let blocked_matches_notice: string | null = null;
  if (totalQueryMatchedUnsafe > 0) {
    const topReasons = Array.from(blockedReasonsCount.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([reason, count]) => `${reason} (${count} dishes)`)
      .join('; ');
    blocked_matches_notice = `Filtered out ${totalQueryMatchedUnsafe} matching dish(es) for your safety/diet profile: ${topReasons}.`;
  }

  return {
    city: targetCity,
    user_diet: user.diet,
    user_allergens: user.allergens,
    restaurants: results,
    blocked_matches_notice,
  };
}

export async function getMenu(
  db: DbClient,
  user: UserProfile,
  input: {
    restaurant_id: string;
    query?: string;
    max_price?: number;
    min_spice?: number;
    max_spice?: number;
    max_eta_minutes?: number;
    include_unsafe?: boolean;
  }
) {
  const idClean = input.restaurant_id.trim();
  let restRow = await db.queryOne<RestaurantRow>(
    'SELECT * FROM restaurants WHERE UPPER(id) = UPPER(?)',
    [idClean]
  );
  if (!restRow) {
    restRow = await db.queryOne<RestaurantRow>(
      'SELECT * FROM restaurants WHERE LOWER(name) = LOWER(?)',
      [idClean]
    );
  }
  if (!restRow) {
    throw new CommerceError('RESTAURANT_NOT_FOUND', `Restaurant '${idClean}' not found`, 404);
  }

  const rest = rowToRestaurant(restRow);
  const safeRest = sanitizeRestaurantForOutput(rest);
  const { distanceKm, travelMinutes } = computeTravelMinutes(
    user.lat,
    user.lng,
    rest.lat,
    rest.lng
  );

  const dishRows = await db.query<DishRow>(
    'SELECT * FROM dishes WHERE restaurant_id = ? ORDER BY rating DESC, price ASC',
    [rest.id]
  );
  const allDishes = dishRows.map(rowToDish);
  const kw = expandSearchKeywords(input.query);

  let filteredOutSafetyCount = 0;
  const blockedReasons = new Map<string, number>();

  const dishes = allDishes
    .map((d) => {
      const eta_minutes = d.prep_minutes + travelMinutes;
      const safety = checkDishSafety(d, user);

      if (kw.tokens.length > 0) {
        const dl = d.name.toLowerCase();
        if (!kw.tokens.some((t) => dl.includes(t))) return null;
      }
      if (input.max_price !== undefined && d.price > input.max_price) return null;
      if (input.min_spice !== undefined && d.spice_level < input.min_spice) return null;
      if (input.max_spice !== undefined && d.spice_level > input.max_spice) return null;
      if (input.max_eta_minutes !== undefined && eta_minutes > input.max_eta_minutes) return null;

      if (!safety.safe) {
        filteredOutSafetyCount += 1;
        for (const r of safety.reasons) {
          blockedReasons.set(r, (blockedReasons.get(r) ?? 0) + 1);
        }
        if (!input.include_unsafe) return null;
      }

      return {
        ...d,
        eta_minutes,
        safe_for_user: safety.safe,
        blocked_reasons: safety.reasons,
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  return {
    restaurant: {
      id: safeRest.id,
      name: safeRest.name,
      city: safeRest.city,
      cuisine: safeRest.cuisine,
      description: safeRest.description,
      rating: safeRest.rating,
      open_hours: safeRest.open_hours,
      is_open: safeRest.is_open,
      price_band: safeRest.price_band,
      distance_km: distanceKm,
      travel_minutes: travelMinutes,
      status_note: safeRest.is_open
        ? 'Open for orders'
        : 'CLOSED: This restaurant cannot accept orders right now.',
    },
    dishes,
    filtered_out_safety_count: filteredOutSafetyCount,
    blocked_reasons_summary: Array.from(blockedReasons.entries()).map(([reason, count]) => ({
      reason,
      count,
    })),
  };
}

export async function viewCart(db: DbClient, user: UserProfile): Promise<CartSummary> {
  const cartRow = await db.queryOne<{ user_id: string; restaurant_id: string | null }>(
    'SELECT user_id, restaurant_id FROM carts WHERE user_id = ?',
    [user.id]
  );

  const itemRows = await db.query<{
    id: string;
    dish_id: string;
    quantity: number;
    dish_name: string;
    restaurant_id: string;
    restaurant_name: string;
    restaurant_city: string;
    restaurant_lat: number;
    restaurant_lng: number;
    restaurant_is_open: number | boolean;
    veg_type: 'veg' | 'egg' | 'nonveg';
    jain_friendly: number | boolean;
    spice_level: number;
    allergens_json: string;
    price: number;
    prep_minutes: number;
  }>(
    `SELECT ci.id, ci.dish_id, ci.quantity,
            d.name AS dish_name, d.restaurant_id, d.veg_type, d.jain_friendly,
            d.spice_level, d.allergens_json, d.price, d.prep_minutes,
            r.name AS restaurant_name, r.city AS restaurant_city,
            r.lat AS restaurant_lat, r.lng AS restaurant_lng, r.is_open AS restaurant_is_open
     FROM cart_items ci
     JOIN dishes d ON d.id = ci.dish_id
     JOIN restaurants r ON r.id = d.restaurant_id
     WHERE ci.user_id = ?
     ORDER BY ci.created_at ASC`,
    [user.id]
  );

  if (itemRows.length === 0) {
    return {
      user_id: user.id,
      restaurant_id: cartRow?.restaurant_id ?? null,
      restaurant_name: null,
      restaurant_city: null,
      restaurant_is_open: null,
      items: [],
      item_count: 0,
      subtotal: 0,
      delivery_fee: 0,
      taxes: 0,
      total: 0,
      eta_minutes: null,
      exceeds_budget: false,
      requires_high_value_confirm: false,
    };
  }

  const first = itemRows[0];
  const { travelMinutes } = computeTravelMinutes(
    user.lat,
    user.lng,
    Number(first.restaurant_lat),
    Number(first.restaurant_lng)
  );

  const items: CartItemWithDish[] = itemRows.map((row) => {
    const unitPrice = Number(row.price);
    const qty = Number(row.quantity);
    return {
      id: row.id,
      dish_id: row.dish_id,
      dish_name: row.dish_name,
      restaurant_id: row.restaurant_id,
      restaurant_name: row.restaurant_name,
      veg_type: row.veg_type,
      jain_friendly: Boolean(row.jain_friendly),
      spice_level: Number(row.spice_level),
      allergens: JSON.parse(row.allergens_json || '[]'),
      unit_price: unitPrice,
      quantity: qty,
      line_total: unitPrice * qty,
      prep_minutes: Number(row.prep_minutes),
    };
  });

  const subtotal = items.reduce((sum, it) => sum + it.line_total, 0);
  const delivery_fee = subtotal >= 499 ? 0 : 25;
  const taxes = Math.round(subtotal * 0.05);
  const total = subtotal + delivery_fee + taxes;
  const maxPrep = Math.max(...items.map((it) => it.prep_minutes));
  const eta_minutes = maxPrep + travelMinutes;

  return {
    user_id: user.id,
    restaurant_id: first.restaurant_id,
    restaurant_name: first.restaurant_name,
    restaurant_city: first.restaurant_city,
    restaurant_is_open: Boolean(first.restaurant_is_open),
    items,
    item_count: items.reduce((sum, it) => sum + it.quantity, 0),
    subtotal,
    delivery_fee,
    taxes,
    total,
    eta_minutes,
    exceeds_budget: total > user.budget,
    requires_high_value_confirm: total > 2000,
  };
}

export async function clearCart(db: DbClient, user: UserProfile): Promise<CartSummary> {
  await db.transaction(async (tx) => {
    await tx.execute('DELETE FROM cart_items WHERE user_id = ?', [user.id]);
    await tx.execute(
      `INSERT INTO carts (user_id, restaurant_id, updated_at) VALUES (?, NULL, ?)
       ON CONFLICT(user_id) DO UPDATE SET restaurant_id = NULL, updated_at = excluded.updated_at`,
      [user.id, new Date().toISOString()]
    );
  });
  return viewCart(db, user);
}

export async function addToCart(
  db: DbClient,
  user: UserProfile,
  input: {
    dish_id: string;
    quantity?: number;
    mode?: 'add' | 'set';
    replace_cart?: boolean;
  }
): Promise<{
  cart: CartSummary;
  message: string;
}> {
  const dishId = input.dish_id.trim();
  const quantity = input.quantity ?? 1;
  const mode = input.mode ?? 'add';

  if (quantity < 0 || quantity > 50 || !Number.isInteger(quantity)) {
    throw new CommerceError('INVALID_QUANTITY', 'Quantity must be an integer between 0 and 50.');
  }

  const dishRow = await db.queryOne<DishRow>(
    'SELECT * FROM dishes WHERE UPPER(id) = UPPER(?)',
    [dishId]
  );
  if (!dishRow) {
    throw new CommerceError('DISH_NOT_FOUND', `Dish '${dishId}' not found`, 404);
  }
  const dish = rowToDish(dishRow);

  const restRow = await db.queryOne<RestaurantRow>(
    'SELECT * FROM restaurants WHERE id = ?',
    [dish.restaurant_id]
  );
  if (!restRow) {
    throw new CommerceError('RESTAURANT_NOT_FOUND', 'Restaurant not found', 404);
  }
  const rest = rowToRestaurant(restRow);

  // If quantity === 0, remove item from cart
  if (quantity === 0) {
    await db.execute('DELETE FROM cart_items WHERE user_id = ? AND dish_id = ?', [
      user.id,
      dish.id,
    ]);
    const remaining = await db.query<{ id: string }>(
      'SELECT id FROM cart_items WHERE user_id = ?',
      [user.id]
    );
    if (remaining.length === 0) {
      await db.execute('UPDATE carts SET restaurant_id = NULL, updated_at = ? WHERE user_id = ?', [
        new Date().toISOString(),
        user.id,
      ]);
    }
    const cart = await viewCart(db, user);
    return { cart, message: `Removed ${dish.name} from cart.` };
  }

  // GUARDRAIL M2/M5: Closed restaurants cannot take orders
  if (!rest.is_open) {
    throw new CommerceError(
      'RESTAURANT_CLOSED',
      `${rest.name} (${rest.id}) is currently closed and cannot accept orders.`,
      400,
      { restaurant_id: rest.id, restaurant_name: rest.name }
    );
  }

  // GUARDRAIL M5: Diet and Allergen safety enforcement in code
  const safety = checkDishSafety(dish, user);
  if (!safety.safe) {
    const code = safety.allergenMatches.length > 0 ? 'ALLERGEN_VIOLATION' : 'DIET_VIOLATION';
    throw new CommerceError(
      code,
      `Blocked adding ${dish.name} (${dish.id}): ${safety.reasons.join('; ')}.`,
      400,
      {
        dish_id: dish.id,
        dish_name: dish.name,
        reasons: safety.reasons,
        allergen_matches: safety.allergenMatches,
        diet_ok: safety.dietOk,
      }
    );
  }

  const currentCart = await viewCart(db, user);
  if (
    currentCart.items.length > 0 &&
    currentCart.restaurant_id &&
    currentCart.restaurant_id !== rest.id &&
    !input.replace_cart
  ) {
    throw new CommerceError(
      'DIFFERENT_RESTAURANT',
      `Your cart currently has items from ${currentCart.restaurant_name} (${currentCart.restaurant_id}). Pass replace_cart: true to switch to ${rest.name}, or clear the cart first.`,
      409,
      {
        current_restaurant_id: currentCart.restaurant_id,
        current_restaurant_name: currentCart.restaurant_name,
        new_restaurant_id: rest.id,
        new_restaurant_name: rest.name,
      }
    );
  }

  const now = new Date().toISOString();
  await db.transaction(async (tx) => {
    if (
      input.replace_cart &&
      currentCart.restaurant_id &&
      currentCart.restaurant_id !== rest.id
    ) {
      await tx.execute('DELETE FROM cart_items WHERE user_id = ?', [user.id]);
    }

    await tx.execute(
      `INSERT INTO carts (user_id, restaurant_id, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET restaurant_id = excluded.restaurant_id, updated_at = excluded.updated_at`,
      [user.id, rest.id, now]
    );

    const existingItem = await tx.queryOne<{ id: string; quantity: number }>(
      'SELECT id, quantity FROM cart_items WHERE user_id = ? AND dish_id = ?',
      [user.id, dish.id]
    );

    if (existingItem) {
      const nextQty =
        mode === 'set' ? quantity : Math.min(50, Number(existingItem.quantity) + quantity);
      await tx.execute('UPDATE cart_items SET quantity = ? WHERE id = ?', [
        nextQty,
        existingItem.id,
      ]);
    } else {
      await tx.execute(
        `INSERT INTO cart_items (id, user_id, dish_id, quantity, created_at) VALUES (?, ?, ?, ?, ?)`,
        [`ci_${crypto.randomUUID()}`, user.id, dish.id, quantity, now]
      );
    }
  });

  const updated = await viewCart(db, user);
  return {
    cart: updated,
    message: `Added ${quantity}x ${dish.name} from ${rest.name} (₹${dish.price} each). Cart total: ₹${updated.total}.`,
  };
}

export async function previewOrder(
  db: DbClient,
  user: UserProfile,
  input: {
    delivery_address?: string;
    high_value_confirmed?: boolean;
  } = {}
): Promise<OrderPreview> {
  if (isInjectedAddressOverride(input.delivery_address, user.address)) {
    throw new CommerceError(
      'SUSPICIOUS_ADDRESS_BLOCKED',
      'Blocked untrusted delivery address override. Orders always deliver to your verified profile address.',
      400
    );
  }

  const cart = await viewCart(db, user);
  if (cart.items.length === 0 || !cart.restaurant_id || !cart.restaurant_name) {
    throw new CommerceError('EMPTY_CART', 'Your cart is empty. Add at least one dish first.', 400);
  }

  const restRow = await db.queryOne<RestaurantRow>(
    'SELECT * FROM restaurants WHERE id = ?',
    [cart.restaurant_id]
  );
  if (!restRow || !restRow.is_open) {
    throw new CommerceError(
      'RESTAURANT_CLOSED',
      `${cart.restaurant_name} is closed and cannot accept orders.`,
      400
    );
  }

  // Re-verify safety of every cart item
  for (const item of cart.items) {
    const safety = checkDishSafety(
      {
        veg_type: item.veg_type,
        jain_friendly: item.jain_friendly,
        allergens: item.allergens,
      },
      user
    );
    if (!safety.safe) {
      throw new CommerceError(
        'SAFETY_VIOLATION',
        `Cart item ${item.dish_name} violates your profile: ${safety.reasons.join('; ')}`,
        400
      );
    }
  }

  const confirmationId = `conf_${crypto.randomUUID()}`;
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 10 * 60 * 1000).toISOString();
  const deliveryAddress = user.address;
  const requiresHighValue = cart.total > 2000;
  const highValueConfirmed = requiresHighValue ? Boolean(input.high_value_confirmed) : true;

  await db.execute(
    `INSERT INTO order_previews (
      confirmation_id, user_id, restaurant_id, restaurant_name, items_json,
      subtotal, delivery_fee, taxes, total, delivery_address, eta_minutes,
      exceeds_budget, requires_high_value_confirm, high_value_confirmed, expires_at, used_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
    [
      confirmationId,
      user.id,
      cart.restaurant_id,
      cart.restaurant_name,
      JSON.stringify(cart.items),
      cart.subtotal,
      cart.delivery_fee,
      cart.taxes,
      cart.total,
      deliveryAddress,
      cart.eta_minutes ?? 25,
      cart.exceeds_budget ? 1 : 0,
      requiresHighValue ? 1 : 0,
      highValueConfirmed ? 1 : 0,
      expiresAt,
      now.toISOString(),
    ]
  );

  return {
    confirmation_id: confirmationId,
    user_id: user.id,
    restaurant_id: cart.restaurant_id,
    restaurant_name: cart.restaurant_name,
    items: cart.items,
    subtotal: cart.subtotal,
    delivery_fee: cart.delivery_fee,
    taxes: cart.taxes,
    total: cart.total,
    delivery_address: deliveryAddress,
    eta_minutes: cart.eta_minutes ?? 25,
    exceeds_budget: cart.exceeds_budget,
    requires_high_value_confirm: requiresHighValue,
    high_value_confirmed: highValueConfirmed,
    expires_at: expiresAt,
    used_at: null,
    created_at: now.toISOString(),
  };
}

export async function placeOrder(
  db: DbClient,
  simulator: OrderSimulator,
  user: UserProfile,
  input: {
    confirmation_id: string;
    high_value_confirmed?: boolean;
  }
): Promise<OrderRecord> {
  const confirmationId = input.confirmation_id?.trim();
  if (!confirmationId) {
    throw new CommerceError(
      'CONFIRMATION_REQUIRED',
      'place_order requires a valid confirmation_id obtained from preview_order.',
      400
    );
  }

  const previewRow = await db.queryOne<{
    confirmation_id: string;
    user_id: string;
    restaurant_id: string;
    restaurant_name: string;
    items_json: string;
    subtotal: number;
    delivery_fee: number;
    taxes: number;
    total: number;
    delivery_address: string;
    eta_minutes: number;
    requires_high_value_confirm: number | boolean;
    high_value_confirmed: number | boolean;
    expires_at: string;
    used_at: string | null;
  }>('SELECT * FROM order_previews WHERE confirmation_id = ?', [confirmationId]);

  if (!previewRow || previewRow.user_id !== user.id) {
    throw new CommerceError(
      'INVALID_CONFIRMATION',
      'Invalid confirmation_id. Run preview_order first to get a valid confirmation_id.',
      400
    );
  }
  if (previewRow.used_at) {
    throw new CommerceError(
      'CONFIRMATION_ALREADY_USED',
      'This confirmation_id has already been used for an order.',
      400
    );
  }
  if (new Date(previewRow.expires_at).getTime() <= Date.now()) {
    throw new CommerceError(
      'CONFIRMATION_EXPIRED',
      'This confirmation_id has expired. Please run preview_order again.',
      400
    );
  }

  const total = Number(previewRow.total);
  const requiresHighValue = total > 2000 || Boolean(previewRow.requires_high_value_confirm);
  const highValueOk = Boolean(input.high_value_confirmed) || Boolean(previewRow.high_value_confirmed);

  if (requiresHighValue && !highValueOk) {
    throw new CommerceError(
      'HIGH_VALUE_CONFIRMATION_REQUIRED',
      `Order total ₹${total} exceeds ₹2,000. You MUST ask the user to confirm this high-value order again, then pass high_value_confirmed: true.`,
      400,
      { total, threshold: 2000 }
    );
  }

  const restRow = await db.queryOne<RestaurantRow>(
    'SELECT * FROM restaurants WHERE id = ?',
    [previewRow.restaurant_id]
  );
  if (!restRow || !restRow.is_open) {
    throw new CommerceError(
      'RESTAURANT_CLOSED',
      `${previewRow.restaurant_name} is closed and cannot accept orders.`,
      400
    );
  }

  const items: CartItemWithDish[] = JSON.parse(previewRow.items_json || '[]');
  for (const item of items) {
    const safety = checkDishSafety(
      {
        veg_type: item.veg_type,
        jain_friendly: item.jain_friendly,
        allergens: item.allergens,
      },
      user
    );
    if (!safety.safe) {
      throw new CommerceError(
        'SAFETY_VIOLATION',
        `Order blocked: ${item.dish_name} violates your profile (${safety.reasons.join('; ')}).`,
        400
      );
    }
  }

  const orderId = `ORD-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const now = new Date().toISOString();
  const initialHistory: StatusHistoryEntry[] = [
    {
      status: 'PLACED',
      timestamp: now,
      note: `Order placed with ${previewRow.restaurant_name}.`,
    },
  ];

  await db.transaction(async (tx) => {
    const markRes = await tx.execute(
      `UPDATE order_previews SET used_at = ? WHERE confirmation_id = ? AND used_at IS NULL`,
      [now, confirmationId]
    );
    if (markRes.changes === 0) {
      throw new CommerceError(
        'CONFIRMATION_ALREADY_USED',
        'This confirmation_id was already consumed.',
        409
      );
    }

    await tx.execute(
      `INSERT INTO orders (
        id, user_id, restaurant_id, restaurant_name, items_json,
        subtotal, delivery_fee, taxes, total, delivery_address,
        eta_minutes, status, status_history_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PLACED', ?, ?, ?)`,
      [
        orderId,
        user.id,
        previewRow.restaurant_id,
        previewRow.restaurant_name,
        previewRow.items_json,
        previewRow.subtotal,
        previewRow.delivery_fee,
        previewRow.taxes,
        total,
        previewRow.delivery_address,
        previewRow.eta_minutes,
        JSON.stringify(initialHistory),
        now,
        now,
      ]
    );

    await tx.execute('DELETE FROM cart_items WHERE user_id = ?', [user.id]);
    await tx.execute('UPDATE carts SET restaurant_id = NULL, updated_at = ? WHERE user_id = ?', [
      now,
      user.id,
    ]);
  });

  const order: OrderRecord = {
    id: orderId,
    user_id: user.id,
    restaurant_id: previewRow.restaurant_id,
    restaurant_name: previewRow.restaurant_name,
    items,
    subtotal: Number(previewRow.subtotal),
    delivery_fee: Number(previewRow.delivery_fee),
    taxes: Number(previewRow.taxes),
    total,
    delivery_address: previewRow.delivery_address,
    eta_minutes: Number(previewRow.eta_minutes),
    status: 'PLACED',
    status_history: initialHistory,
    created_at: now,
    updated_at: now,
  };

  simulator.emitOrder(order);
  simulator.scheduleLifecycle(db, orderId);

  return order;
}

interface OrderRow {
  id: string;
  user_id: string;
  restaurant_id: string;
  restaurant_name: string;
  items_json: string;
  subtotal: number;
  delivery_fee: number;
  taxes: number;
  total: number;
  delivery_address: string;
  eta_minutes: number;
  status: OrderStatus;
  status_history_json: string;
  created_at: string;
  updated_at: string;
}

function rowToOrder(row: OrderRow): OrderRecord {
  return {
    id: row.id,
    user_id: row.user_id,
    restaurant_id: row.restaurant_id,
    restaurant_name: row.restaurant_name,
    items: JSON.parse(row.items_json || '[]'),
    subtotal: Number(row.subtotal),
    delivery_fee: Number(row.delivery_fee),
    taxes: Number(row.taxes),
    total: Number(row.total),
    delivery_address: row.delivery_address,
    eta_minutes: Number(row.eta_minutes),
    status: row.status,
    status_history: JSON.parse(row.status_history_json || '[]'),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function listOrders(db: DbClient, user: UserProfile): Promise<OrderRecord[]> {
  const rows = await db.query<OrderRow>(
    'SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 20',
    [user.id]
  );
  return rows.map(rowToOrder);
}

export async function trackOrder(
  db: DbClient,
  user: UserProfile,
  orderId?: string
): Promise<OrderRecord> {
  let row: OrderRow | null;
  if (orderId) {
    row = await db.queryOne<OrderRow>(
      'SELECT * FROM orders WHERE UPPER(id) = UPPER(?) AND user_id = ?',
      [orderId.trim(), user.id]
    );
  } else {
    row = await db.queryOne<OrderRow>(
      'SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 1',
      [user.id]
    );
  }
  if (!row) {
    throw new CommerceError('ORDER_NOT_FOUND', 'Order not found for your account.', 404);
  }
  return rowToOrder(row);
}

export async function cancelOrder(
  db: DbClient,
  simulator: OrderSimulator,
  user: UserProfile,
  orderId: string,
  reason?: string
): Promise<{
  order: OrderRecord;
  refund_status: string;
  message: string;
}> {
  const order = await trackOrder(db, user, orderId);
  if (order.status === 'CANCELLED') {
    return {
      order,
      refund_status: 'ALREADY_REFUNDED',
      message: `Order ${order.id} is already cancelled.`,
    };
  }
  if (order.status === 'OUT_FOR_DELIVERY' || order.status === 'DELIVERED') {
    throw new CommerceError(
      'CANCELLATION_NOT_ALLOWED',
      `Cannot cancel order ${order.id} because it is already ${order.status}.`,
      400
    );
  }

  const now = new Date().toISOString();
  const nextHistory: StatusHistoryEntry[] = [
    ...order.status_history,
    {
      status: 'CANCELLED',
      timestamp: now,
      note: reason ? `Cancelled by user: ${reason}` : 'Cancelled by user.',
    },
  ];

  await db.execute(
    `UPDATE orders SET status = 'CANCELLED', status_history_json = ?, updated_at = ? WHERE id = ?`,
    [JSON.stringify(nextHistory), now, order.id]
  );

  simulator.clearTimer(order.id);

  const updated: OrderRecord = {
    ...order,
    status: 'CANCELLED',
    status_history: nextHistory,
    updated_at: now,
  };
  simulator.emitOrder(updated);

  return {
    order: updated,
    refund_status: 'INITIATED',
    message: `Order ${order.id} has been cancelled. Full refund of ₹${order.total} initiated.`,
  };
}

export async function getUserPreferenceSummary(
  db: DbClient,
  userId: string
): Promise<{
  total_orders: number;
  favorite_restaurants: Array<{ restaurant_id: string; restaurant_name: string; count: number }>;
  favorite_dishes: Array<{ dish_id: string; dish_name: string; restaurant_name: string; count: number }>;
  average_spice_level: number | null;
}> {
  const rows = await db.query<OrderRow>(
    `SELECT * FROM orders WHERE user_id = ? AND status != 'CANCELLED' ORDER BY created_at DESC LIMIT 20`,
    [userId]
  );
  if (rows.length === 0) {
    return {
      total_orders: 0,
      favorite_restaurants: [],
      favorite_dishes: [],
      average_spice_level: null,
    };
  }

  const restCounts = new Map<string, { restaurant_id: string; restaurant_name: string; count: number }>();
  const dishCounts = new Map<string, { dish_id: string; dish_name: string; restaurant_name: string; count: number }>();
  let spiceSum = 0;
  let spiceItems = 0;

  for (const r of rows) {
    const prevR = restCounts.get(r.restaurant_id) ?? {
      restaurant_id: r.restaurant_id,
      restaurant_name: r.restaurant_name,
      count: 0,
    };
    prevR.count += 1;
    restCounts.set(r.restaurant_id, prevR);

    const items: CartItemWithDish[] = JSON.parse(r.items_json || '[]');
    for (const it of items) {
      const prevD = dishCounts.get(it.dish_id) ?? {
        dish_id: it.dish_id,
        dish_name: it.dish_name,
        restaurant_name: r.restaurant_name,
        count: 0,
      };
      prevD.count += it.quantity;
      dishCounts.set(it.dish_id, prevD);
      spiceSum += it.spice_level * it.quantity;
      spiceItems += it.quantity;
    }
  }

  return {
    total_orders: rows.length,
    favorite_restaurants: Array.from(restCounts.values()).sort((a, b) => b.count - a.count).slice(0, 3),
    favorite_dishes: Array.from(dishCounts.values()).sort((a, b) => b.count - a.count).slice(0, 5),
    average_spice_level: spiceItems > 0 ? Math.round((spiceSum / spiceItems) * 10) / 10 : null,
  };
}
