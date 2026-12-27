export const ALLERGENS_LIST = [
  'peanut',
  'dairy',
  'gluten',
  'soy',
  'egg',
  'shellfish',
  'tree_nut',
] as const;

export const CITIES_LIST = [
  'Bengaluru',
  'Mumbai',
  'Delhi',
  'Hyderabad',
  'Chennai',
  'Pune',
] as const;

export async function apiFetch<T>(
  path: string,
  options: RequestInit & { token?: string } = {}
): Promise<T> {
  const { token, headers, ...rest } = options;
  const h = new Headers(headers);
  if (!h.has('Content-Type') && rest.body) {
    h.set('Content-Type', 'application/json');
  }
  if (token) {
    h.set('Authorization', `Bearer ${token}`);
  }
  const res = await fetch(path, { ...rest, headers: h });
  const text = await res.text();
  let parsed: any = {};
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = { error: text };
  }
  if (!res.ok) {
    throw new Error(parsed.error || parsed.message || `Request failed (${res.status})`);
  }
  return parsed as T;
}
