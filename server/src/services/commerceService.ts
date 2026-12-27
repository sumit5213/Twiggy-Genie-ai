import crypto from 'node:crypto';
import { assertNoDbError, DbClient } from '../db/client.js';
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
  is_open: boolean;
  price_band: number;
}

interface DishRow {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  spice_level: number;
  allergens_json: string;
  price: number;
  prep_minutes: number;
  rating: number;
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
  const { data: restRows, error: restErr } = await db
    .from('restaurants')
    .select('*')
    .ilike('city', targetCity);
  assertNoDbError(restErr, 'searchRestaurants restaurants');

  const restaurants = ((restRows ?? []) as RestaurantRow[]).map(rowToRestaurant);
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

  const { data: dishRows, error: dishErr } = await db
    .from('dishes')
    .select('*')
    .in('restaurant_id', restIds)
    .limit(2000);
  assertNoDbError(dishErr, 'searchRestaurants dishes');

  const dishesByRest = new Map<string, Dish[]>();
  for (const row of (dishRows ?? []) as DishRow[]) {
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
        if (kw.tokens.length === 0 || matchingSafeDishes.length === 0) {
          return null;
        }
      }

      if (!rest.is_open && !filters.include_closed && restNameTokenHits === 0) {
        return null;
      }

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
          sample_safe_dishes: matchingSafeDishes.slice(0, 3),
        },
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .sort((a, b) => b.score - a.score);

  const limit = Math.min(Math.max(filters.limit ?? 4, 1), 30);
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
  let { data: restRow, error: rErr } = await db
    .from('restaurants')
    .select('*')
    .ilike('id', idClean)
    .maybeSingle();
  assertNoDbError(rErr, 'getMenu restaurant by id');

  if (!restRow) {
    const { data: byName, error: nErr } = await db
      .from('restaurants')
      .select('*')
      .ilike('name', idClean)
      .maybeSingle();
    assertNoDbError(nErr, 'getMenu restaurant by name');
    restRow = byName;
  }
  if (!restRow) {
    throw new CommerceError('RESTAURANT_NOT_FOUND', `Restaurant '${idClean}' not found`, 404);
  }

  const rest = rowToRestaurant(restRow as RestaurantRow);
  const safeRest = sanitizeRestaurantForOutput(rest);
  const { distanceKm, travelMinutes } = computeTravelMinutes(
    user.lat,
    user.lng,
    rest.lat,
    rest.lng
  );

  const { data: dishRows, error: dErr } = await db
    .from('dishes')
    .select('*')
    .eq('restaurant_id', rest.id)
    .order('rating', { ascending: false })
    .order('price', { ascending: true });
  assertNoDbError(dErr, 'getMenu dishes');

  const allDishes = ((dishRows ?? []) as DishRow[]).map(rowToDish);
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
  const { data: cartRow, error: cartErr } = await db
    .from('carts')
    .select('user_id, restaurant_id')
    .eq('user_id', user.id)
    .maybeSingle();
  assertNoDbError(cartErr, 'viewCart cart');

  const { data: rawCartItems, error: ciErr } = await db
    .from('cart_items')
    .select('id, dish_id, quantity, created_at')
    .eq('user_id', user.id)
    .order('created_at', { ascending: true });
  assertNoDbError(ciErr, 'viewCart items');

  const itemList = (rawCartItems ?? []) as Array<{
    id: string;
    dish_id: string;
    quantity: number;
    created_at: string;
  }>;

  if (itemList.length === 0) {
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

  const dishIds = Array.from(new Set(itemList.map((it) => it.dish_id)));
  const { data: dishRows, error: dErr } = await db
    .from('dishes')
    .select('*')
    .in('id', dishIds);
  assertNoDbError(dErr, 'viewCart dishes');

  const dishMap = new Map<string, Dish>();
  for (const r of (dishRows ?? []) as DishRow[]) {
    const d = rowToDish(r);
    dishMap.set(d.id, d);
  }

  const restId = dishMap.get(itemList[0].dish_id)?.restaurant_id ?? cartRow?.restaurant_id;
  const { data: restRow, error: rErr } = restId
    ? await db.from('restaurants').select('*').eq('id', restId).maybeSingle()
    : { data: null, error: null };
  assertNoDbError(rErr, 'viewCart restaurant');

  if (!restRow) {
    return {
      user_id: user.id,
      restaurant_id: null,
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

  const rest = rowToRestaurant(restRow as RestaurantRow);
  const { travelMinutes } = computeTravelMinutes(user.lat, user.lng, rest.lat, rest.lng);

  const items: CartItemWithDish[] = itemList
    .map((ci) => {
      const dish = dishMap.get(ci.dish_id);
      if (!dish) return null;
      const qty = Number(ci.quantity);
      return {
        id: ci.id,
        dish_id: dish.id,
        dish_name: dish.name,
        restaurant_id: rest.id,
        restaurant_name: rest.name,
        veg_type: dish.veg_type,
        jain_friendly: dish.jain_friendly,
        spice_level: dish.spice_level,
        allergens: dish.allergens,
        unit_price: dish.price,
        quantity: qty,
        line_total: dish.price * qty,
        prep_minutes: dish.prep_minutes,
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  if (items.length === 0) {
    return {
      user_id: user.id,
      restaurant_id: null,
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

  const subtotal = items.reduce((sum, it) => sum + it.line_total, 0);
  const delivery_fee = subtotal >= 499 ? 0 : 25;
  const taxes = Math.round(subtotal * 0.05);
  const total = subtotal + delivery_fee + taxes;
  const maxPrep = Math.max(...items.map((it) => it.prep_minutes));
  const eta_minutes = maxPrep + travelMinutes;

  return {
    user_id: user.id,
    restaurant_id: rest.id,
    restaurant_name: rest.name,
    restaurant_city: rest.city,
    restaurant_is_open: rest.is_open,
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
  const { error: delErr } = await db.from('cart_items').delete().eq('user_id', user.id);
  assertNoDbError(delErr, 'clearCart items');

  const { error: upErr } = await db.from('carts').upsert(
    {
      user_id: user.id,
      restaurant_id: null,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'user_id' }
  );
  assertNoDbError(upErr, 'clearCart cart');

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

  const { data: dishRow, error: dErr } = await db
    .from('dishes')
    .select('*')
    .ilike('id', dishId)
    .maybeSingle();
  assertNoDbError(dErr, 'addToCart dish');
  if (!dishRow) {
    throw new CommerceError('DISH_NOT_FOUND', `Dish '${dishId}' not found`, 404);
  }
  const dish = rowToDish(dishRow as DishRow);

  const { data: restRow, error: rErr } = await db
    .from('restaurants')
    .select('*')
    .eq('id', dish.restaurant_id)
    .maybeSingle();
  assertNoDbError(rErr, 'addToCart restaurant');
  if (!restRow) {
    throw new CommerceError('RESTAURANT_NOT_FOUND', 'Restaurant not found', 404);
  }
  const rest = rowToRestaurant(restRow as RestaurantRow);

  if (quantity === 0) {
    const { error: delErr } = await db
      .from('cart_items')
      .delete()
      .eq('user_id', user.id)
      .eq('dish_id', dish.id);
    assertNoDbError(delErr, 'addToCart remove item');

    const { data: remaining, error: remErr } = await db
      .from('cart_items')
      .select('id')
      .eq('user_id', user.id);
    assertNoDbError(remErr, 'addToCart check remaining');

    if ((remaining ?? []).length === 0) {
      const { error: upErr } = await db
        .from('carts')
        .update({ restaurant_id: null, updated_at: new Date().toISOString() })
        .eq('user_id', user.id);
      assertNoDbError(upErr, 'addToCart reset cart');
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

  if (
    input.replace_cart &&
    currentCart.restaurant_id &&
    currentCart.restaurant_id !== rest.id
  ) {
    const { error: clrErr } = await db.from('cart_items').delete().eq('user_id', user.id);
    assertNoDbError(clrErr, 'addToCart clear previous restaurant');
  }

  const { error: cartUpErr } = await db.from('carts').upsert(
    {
      user_id: user.id,
      restaurant_id: rest.id,
      updated_at: now,
    },
    { onConflict: 'user_id' }
  );
  assertNoDbError(cartUpErr, 'addToCart upsert cart');

  const { data: existingItem, error: exErr } = await db
    .from('cart_items')
    .select('id, quantity')
    .eq('user_id', user.id)
    .eq('dish_id', dish.id)
    .maybeSingle();
  assertNoDbError(exErr, 'addToCart check existing item');

  if (existingItem) {
    const nextQty =
      mode === 'set' ? quantity : Math.min(50, Number(existingItem.quantity) + quantity);
    const { error: updErr } = await db
      .from('cart_items')
      .update({ quantity: nextQty })
      .eq('id', existingItem.id);
    assertNoDbError(updErr, 'addToCart update item');
  } else {
    const { error: insErr } = await db.from('cart_items').insert({
      id: `ci_${crypto.randomUUID()}`,
      user_id: user.id,
      dish_id: dish.id,
      quantity,
      created_at: now,
    });
    assertNoDbError(insErr, 'addToCart insert item');
  }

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

  const { data: restRow, error: rErr } = await db
    .from('restaurants')
    .select('*')
    .eq('id', cart.restaurant_id)
    .maybeSingle();
  assertNoDbError(rErr, 'previewOrder restaurant');
  if (!restRow || !restRow.is_open) {
    throw new CommerceError(
      'RESTAURANT_CLOSED',
      `${cart.restaurant_name} is closed and cannot accept orders.`,
      400
    );
  }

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

  const { error: insErr } = await db.from('order_previews').insert({
    confirmation_id: confirmationId,
    user_id: user.id,
    restaurant_id: cart.restaurant_id,
    restaurant_name: cart.restaurant_name,
    items_json: JSON.stringify(cart.items),
    subtotal: cart.subtotal,
    delivery_fee: cart.delivery_fee,
    taxes: cart.taxes,
    total: cart.total,
    delivery_address: deliveryAddress,
    eta_minutes: cart.eta_minutes ?? 25,
    exceeds_budget: Boolean(cart.exceeds_budget),
    requires_high_value_confirm: requiresHighValue,
    high_value_confirmed: highValueConfirmed,
    expires_at: expiresAt,
    used_at: null,
    created_at: now.toISOString(),
  });
  assertNoDbError(insErr, 'previewOrder insert');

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

  const { data: previewRow, error: pErr } = await db
    .from('order_previews')
    .select('*')
    .eq('confirmation_id', confirmationId)
    .maybeSingle();
  assertNoDbError(pErr, 'placeOrder preview lookup');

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
  const highValueOk =
    Boolean(input.high_value_confirmed) || Boolean(previewRow.high_value_confirmed);

  if (requiresHighValue && !highValueOk) {
    throw new CommerceError(
      'HIGH_VALUE_CONFIRMATION_REQUIRED',
      `Order total ₹${total} exceeds ₹2,000. You MUST ask the user to confirm this high-value order again, then pass high_value_confirmed: true.`,
      400,
      { total, threshold: 2000 }
    );
  }

  const { data: restRow, error: rErr } = await db
    .from('restaurants')
    .select('*')
    .eq('id', previewRow.restaurant_id)
    .maybeSingle();
  assertNoDbError(rErr, 'placeOrder restaurant');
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

  // Atomic optimistic consume of confirmation_id
  const { data: consumed, error: markErr } = await db
    .from('order_previews')
    .update({ used_at: now })
    .eq('confirmation_id', confirmationId)
    .is('used_at', null)
    .select('confirmation_id');
  assertNoDbError(markErr, 'placeOrder consume confirmation');

  if (!consumed || consumed.length === 0) {
    throw new CommerceError(
      'CONFIRMATION_ALREADY_USED',
      'This confirmation_id was already consumed.',
      409
    );
  }

  const { error: ordErr } = await db.from('orders').insert({
    id: orderId,
    user_id: user.id,
    restaurant_id: previewRow.restaurant_id,
    restaurant_name: previewRow.restaurant_name,
    items_json: previewRow.items_json,
    subtotal: previewRow.subtotal,
    delivery_fee: previewRow.delivery_fee,
    taxes: previewRow.taxes,
    total,
    delivery_address: previewRow.delivery_address,
    eta_minutes: previewRow.eta_minutes,
    status: 'PLACED',
    status_history_json: JSON.stringify(initialHistory),
    created_at: now,
    updated_at: now,
  });
  assertNoDbError(ordErr, 'placeOrder insert order');

  const { error: delItemsErr } = await db.from('cart_items').delete().eq('user_id', user.id);
  assertNoDbError(delItemsErr, 'placeOrder clear cart_items');

  const { error: updCartErr } = await db
    .from('carts')
    .update({ restaurant_id: null, updated_at: now })
    .eq('user_id', user.id);
  assertNoDbError(updCartErr, 'placeOrder reset cart');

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

export async function listOrders(db: DbClient, user: UserProfile): Promise<OrderRecord[]> {
  const { data: rows, error } = await db
    .from('orders')
    .select('*')
    .eq('user_id', user.id)
    .order('created_at', { ascending: false })
    .limit(20);
  assertNoDbError(error, 'listOrders');
  return ((rows ?? []) as OrderRow[]).map(rowToOrder);
}

export async function trackOrder(
  db: DbClient,
  user: UserProfile,
  orderId?: string
): Promise<OrderRecord> {
  let row: OrderRow | null = null;
  if (orderId) {
    const { data, error } = await db
      .from('orders')
      .select('*')
      .ilike('id', orderId.trim())
      .eq('user_id', user.id)
      .maybeSingle();
    assertNoDbError(error, 'trackOrder by id');
    row = data as OrderRow | null;
  } else {
    const { data, error } = await db
      .from('orders')
      .select('*')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    assertNoDbError(error, 'trackOrder latest');
    row = data as OrderRow | null;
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

  const { error } = await db
    .from('orders')
    .update({
      status: 'CANCELLED',
      status_history_json: JSON.stringify(nextHistory),
      updated_at: now,
    })
    .eq('id', order.id);
  assertNoDbError(error, 'cancelOrder update');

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
  const { data: rows, error } = await db
    .from('orders')
    .select('*')
    .eq('user_id', userId)
    .neq('status', 'CANCELLED')
    .order('created_at', { ascending: false })
    .limit(20);
  assertNoDbError(error, 'getUserPreferenceSummary');

  const orderRows = (rows ?? []) as OrderRow[];
  if (orderRows.length === 0) {
    return {
      total_orders: 0,
      favorite_restaurants: [],
      favorite_dishes: [],
      average_spice_level: null,
    };
  }

  const restCounts = new Map<
    string,
    { restaurant_id: string; restaurant_name: string; count: number }
  >();
  const dishCounts = new Map<
    string,
    { dish_id: string; dish_name: string; restaurant_name: string; count: number }
  >();
  let spiceSum = 0;
  let spiceItems = 0;

  for (const r of orderRows) {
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
    total_orders: orderRows.length,
    favorite_restaurants: Array.from(restCounts.values())
      .sort((a, b) => b.count - a.count)
      .slice(0, 3),
    favorite_dishes: Array.from(dishCounts.values())
      .sort((a, b) => b.count - a.count)
      .slice(0, 5),
    average_spice_level: spiceItems > 0 ? Math.round((spiceSum / spiceItems) * 10) / 10 : null,
  };
}
