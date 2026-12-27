import crypto from 'node:crypto';
import { assertNoDbError, DbClient } from '../db/client.js';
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
  is_eval: boolean;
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
  const { error } = await db.from('auth_tokens').insert({
    token,
    user_id: userId,
    expires_at: expires.toISOString(),
    created_at: now.toISOString(),
  });
  assertNoDbError(error, 'issueToken');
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
  const { data: existing, error: exErr } = await db
    .from('users')
    .select('id')
    .eq('email', email)
    .maybeSingle();
  assertNoDbError(exErr, 'signup check existing');
  if (existing) {
    throw new Error('EMAIL_EXISTS');
  }

  const cityPreset = resolveCity(input.city);
  const id = `user_${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  const diet = normalizeDiet(input.diet);
  const allergens = normalizeAllergens(input.allergens);
  const budget = Math.max(50, Math.round(Number(input.budget ?? 500)));

  const { data: row, error: insErr } = await db
    .from('users')
    .insert({
      id,
      email,
      password_hash: hashPassword(input.password),
      name: input.name.trim(),
      city: cityPreset.name,
      address: input.address?.trim() || cityPreset.defaultAddress,
      lat: input.lat ?? cityPreset.lat,
      lng: input.lng ?? cityPreset.lng,
      diet,
      allergens_json: JSON.stringify(allergens),
      budget,
      is_eval: false,
      created_at: now,
    })
    .select('*')
    .single();
  assertNoDbError(insErr, 'signup insert');
  if (!row) throw new Error('USER_CREATE_FAILED');

  const token = await issueToken(db, id);
  return { token, user: rowToUser(row as UserRow) };
}

export async function loginUser(
  db: DbClient,
  emailRaw: string,
  password: string
): Promise<{ token: string; user: UserProfile }> {
  const email = emailRaw.trim().toLowerCase();
  const { data: row, error } = await db
    .from('users')
    .select('*')
    .eq('email', email)
    .maybeSingle();
  assertNoDbError(error, 'loginUser');

  const userRow = row as UserRow | null;
  if (!userRow || userRow.password_hash !== hashPassword(password)) {
    throw new Error('INVALID_CREDENTIALS');
  }
  const token = await issueToken(db, userRow.id);
  return { token, user: rowToUser(userRow) };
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

  const { data: row, error } = await db
    .from('users')
    .insert({
      id,
      email,
      password_hash: hashPassword(crypto.randomBytes(16).toString('hex')),
      name: `Eval User (${diet})`,
      city: cityPreset.name,
      address: input.address?.trim() || cityPreset.defaultAddress,
      lat: cityPreset.lat,
      lng: cityPreset.lng,
      diet,
      allergens_json: JSON.stringify(allergens),
      budget,
      is_eval: true,
      created_at: now,
    })
    .select('*')
    .single();
  assertNoDbError(error, 'createEvalUserToken');
  if (!row) throw new Error('EVAL_USER_CREATE_FAILED');

  const token = await issueToken(db, id);
  return { token, user: rowToUser(row as UserRow) };
}

export async function getUserByToken(
  db: DbClient,
  token: string | undefined
): Promise<UserProfile | null> {
  if (!token) return null;
  const { data: auth, error: tokErr } = await db
    .from('auth_tokens')
    .select('user_id, expires_at')
    .eq('token', token)
    .maybeSingle();
  assertNoDbError(tokErr, 'getUserByToken');
  if (!auth) return null;

  if (new Date(auth.expires_at).getTime() <= Date.now()) {
    return null;
  }

  const { data: row, error: userErr } = await db
    .from('users')
    .select('*')
    .eq('id', auth.user_id)
    .maybeSingle();
  assertNoDbError(userErr, 'getUserByToken user');
  return row ? rowToUser(row as UserRow) : null;
}

export async function getUserById(db: DbClient, userId: string): Promise<UserProfile | null> {
  const { data: row, error } = await db
    .from('users')
    .select('*')
    .eq('id', userId)
    .maybeSingle();
  assertNoDbError(error, 'getUserById');
  return row ? rowToUser(row as UserRow) : null;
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

  const { data: updated, error } = await db
    .from('users')
    .update({
      name: nextName,
      city: nextCity,
      address: nextAddress,
      lat: nextLat,
      lng: nextLng,
      diet: nextDiet,
      allergens_json: JSON.stringify(nextAllergens),
      budget: nextBudget,
    })
    .eq('id', userId)
    .select('*')
    .single();
  assertNoDbError(error, 'updateUserProfile');
  if (!updated) throw new Error('USER_NOT_FOUND');
  return rowToUser(updated as UserRow);
}
