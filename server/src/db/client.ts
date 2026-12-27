import { createClient, SupabaseClient } from '@supabase/supabase-js';

export type DbClient = SupabaseClient<any, 'public', any>;

export function assertNoDbError(
  error: { message: string; code?: string } | null,
  context: string
): void {
  if (!error) return;
  if (error.code === 'PGRST205') {
    throw new Error(
      `Supabase table missing (${error.message}). Run supabase/schema.sql in your Supabase SQL Editor first.`
    );
  }
  throw new Error(`Supabase error (${context}): ${error.message}`);
}

export async function createDbClient(options?: {
  url?: string;
  secretKey?: string;
}): Promise<DbClient> {
  const url = (
    options?.url ??
    process.env.SUPABASE_URL ??
    process.env.NEXT_PUBLIC_SUPABASE_URL ??
    ''
  ).trim();

  const secretKey = (
    options?.secretKey ??
    process.env.SUPABASE_SECRET_KEY ??
    process.env.SUPABASE_SERVICE_ROLE_KEY ??
    ''
  ).trim();

  if (!url || !/^https?:\/\//i.test(url)) {
    throw new Error(
      'NEXT_PUBLIC_SUPABASE_URL (or SUPABASE_URL) is required in .env.'
    );
  }

  if (!secretKey) {
    throw new Error(
      'SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY) is required in .env for backend Supabase access (publishable keys cannot access protected tables).'
    );
  }

  const client = createClient(url, secretKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });

  // Verify connectivity and schema presence immediately (GET rather than HEAD so PGRST205 body is returned)
  const { error } = await client.from('restaurants').select('id').limit(1);
  assertNoDbError(error, 'connectivity check');

  return client;
}
