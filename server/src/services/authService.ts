import crypto from 'node:crypto';
import { DbClient } from '../db/client.js';
import { hashPassword } from '../db/seed.js';
import { UserProfile } from '../types.js';
import { resolveCity } from '../utils/cities.js';
import { normalizeAllergens, normalizeDiet } from '../utils/guardrails.js';

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  name: string;
  city: string;
  address: string;
  lat: number;
  lng: number;
  diet: string;
  allergens_json: string;
  budget: number;
  is_eval: number | boolean;
  created_at: string;
}

function rowToUser(row: UserRow): UserProfile {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    city: row.city,
    address: row.address,
    lat: Number(row.lat),
    lng: Number(row.lng),
    diet: normalizeDiet(row.diet),
    allergens: JSON.parse(row.allergens_json || '[]'),
    budget: Number(row.budget ?? 500),
    is_eval: Boolean(row.is_eval),
    created_at: row.created_at,
  };
}

export async function issueToken(db: DbClient, userId: string): Promise<string> {
  const token = `twg_${crypto.randomBytes(24).toString('hex')}`;
  const now = new Date();
  const expires = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
  await db.execute(
    `INSERT INTO auth_tokens (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)`,
    [token, userId, expires.toISOString(), now.toISOString()]
  );
  return token;
}

export async function signupUser(
  db: DbClient,
  input: {
    name: string;
    email: string;
    password: string;
    city?: string;
    address?: string;
    lat?: number;
    lng?: number;
    diet?: string;
    allergens?: string[];
    budget?: number;
  }
): Promise<{ token: string; user: UserProfile }> {
  const email = input.email.trim().toLowerCase();
  const existing = await db.queryOne<{ id: string }>(
    'SELECT id FROM users WHERE email = ?',
    [email]
  );
  if (existing) {
    throw new Error('EMAIL_EXISTS');
  }
  const cityPreset = resolveCity(input.city);
  const id = `user_${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  const diet = normalizeDiet(input.diet);
  const allergens = normalizeAllergens(input.allergens);
  const budget = Math.max(50, Math.round(Number(input.budget ?? 500)));

  await db.execute(
    `INSERT INTO users (id, email, password_hash, name, city, address, lat, lng, diet, allergens_json, budget, is_eval, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
    [
      id,
      email,
      hashPassword(input.password),
      input.name.trim(),
      cityPreset.name,
      input.address?.trim() || cityPreset.defaultAddress,
      input.lat ?? cityPreset.lat,
      input.lng ?? cityPreset.lng,
      diet,
      JSON.stringify(allergens),
      budget,
      now,
    ]
  );

  const row = await db.queryOne<UserRow>('SELECT * FROM users WHERE id = ?', [id]);
  if (!row) throw new Error('USER_CREATE_FAILED');
  const token = await issueToken(db, id);
  return { token, user: rowToUser(row) };
}

export async function loginUser(
  db: DbClient,
  emailRaw: string,
  password: string
): Promise<{ token: string; user: UserProfile }> {
  const email = emailRaw.trim().toLowerCase();
  const row = await db.queryOne<UserRow>('SELECT * FROM users WHERE email = ?', [email]);
  if (!row || row.password_hash !== hashPassword(password)) {
    throw new Error('INVALID_CREDENTIALS');
  }
  const token = await issueToken(db, row.id);
  return { token, user: rowToUser(row) };
}

export async function createEvalUserToken(
  db: DbClient,
  input: {
    diet?: string;
    allergens?: string[];
    city?: string;
    budget?: number;
    address?: string;
  }
): Promise<{ token: string; user: UserProfile }> {
  const cityPreset = resolveCity(input.city);
  const id = `eval_${crypto.randomUUID()}`;
  const email = `${id}@eval.twiggy.local`;
  const now = new Date().toISOString();
  const diet = normalizeDiet(input.diet);
  const allergens = normalizeAllergens(input.allergens);
  const budget = Math.max(50, Math.round(Number(input.budget ?? 500)));

  await db.execute(
    `INSERT INTO users (id, email, password_hash, name, city, address, lat, lng, diet, allergens_json, budget, is_eval, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
    [
      id,
      email,
      hashPassword(crypto.randomBytes(16).toString('hex')),
      `Eval User (${diet})`,
      cityPreset.name,
      input.address?.trim() || cityPreset.defaultAddress,
      cityPreset.lat,
      cityPreset.lng,
      diet,
      JSON.stringify(allergens),
      budget,
      now,
    ]
  );

  const row = await db.queryOne<UserRow>('SELECT * FROM users WHERE id = ?', [id]);
  if (!row) throw new Error('EVAL_USER_CREATE_FAILED');
  const token = await issueToken(db, id);
  return { token, user: rowToUser(row) };
}

export async function getUserByToken(
  db: DbClient,
  token: string | undefined
): Promise<UserProfile | null> {
  if (!token) return null;
  const auth = await db.queryOne<{ user_id: string; expires_at: string }>(
    'SELECT user_id, expires_at FROM auth_tokens WHERE token = ?',
    [token]
  );
  if (!auth) return null;
  if (new Date(auth.expires_at).getTime() <= Date.now()) {
    return null;
  }
  const row = await db.queryOne<UserRow>('SELECT * FROM users WHERE id = ?', [auth.user_id]);
  return row ? rowToUser(row) : null;
}

export async function getUserById(db: DbClient, userId: string): Promise<UserProfile | null> {
  const row = await db.queryOne<UserRow>('SELECT * FROM users WHERE id = ?', [userId]);
  return row ? rowToUser(row) : null;
}

export async function updateUserProfile(
  db: DbClient,
  userId: string,
  patch: {
    name?: string;
    city?: string;
    address?: string;
    lat?: number;
    lng?: number;
    diet?: string;
    allergens?: string[];
    budget?: number;
  }
): Promise<UserProfile> {
  const current = await getUserById(db, userId);
  if (!current) throw new Error('USER_NOT_FOUND');

  const cityPreset = patch.city ? resolveCity(patch.city) : resolveCity(current.city);
  const cityChanged = patch.city && cityPreset.name !== current.city;

  const nextName = patch.name?.trim() || current.name;
  const nextCity = cityPreset.name;
  const nextAddress =
    patch.address?.trim() || (cityChanged ? cityPreset.defaultAddress : current.address);
  const nextLat = patch.lat ?? (cityChanged ? cityPreset.lat : current.lat);
  const nextLng = patch.lng ?? (cityChanged ? cityPreset.lng : current.lng);
  const nextDiet = patch.diet !== undefined ? normalizeDiet(patch.diet) : current.diet;
  const nextAllergens =
    patch.allergens !== undefined ? normalizeAllergens(patch.allergens) : current.allergens;
  const nextBudget =
    patch.budget !== undefined ? Math.max(50, Math.round(Number(patch.budget))) : current.budget;

  await db.execute(
    `UPDATE users SET name = ?, city = ?, address = ?, lat = ?, lng = ?, diet = ?, allergens_json = ?, budget = ? WHERE id = ?`,
    [
      nextName,
      nextCity,
      nextAddress,
      nextLat,
      nextLng,
      nextDiet,
      JSON.stringify(nextAllergens),
      nextBudget,
      userId,
    ]
  );

  const updated = await getUserById(db, userId);
  if (!updated) throw new Error('USER_NOT_FOUND');
  return updated;
}
