import { assertNoDbError, DbClient } from './client.js';

export async function initializeSchema(db: DbClient): Promise<void> {
  const { error } = await db
    .from('restaurants')
    .select('id')
    .limit(1);
  assertNoDbError(error, 'initializeSchema');
}
