import 'dotenv/config';
import { createDbClient } from './client.js';
import { seedDatabase } from './seed.js';

async function main() {
  const db = await createDbClient();
  const force = process.argv.includes('--force');
  const res = await seedDatabase(db, force);
  console.log('Twiggy database seed complete:', res);
  await db.close();
}

main().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
