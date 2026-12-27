import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { createDbClient } from './client.js';
import { seedDatabase } from './seed.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
dotenv.config();

async function main() {
  const db = await createDbClient();
  const force = process.argv.includes('--force');
  const res = await seedDatabase(db, force);
  console.log('Twiggy Supabase seed complete:', res);
}

main().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
