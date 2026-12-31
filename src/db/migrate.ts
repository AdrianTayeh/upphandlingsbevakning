import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDatabase, databaseUrl } from './client.ts';

const { db, close } = createDatabase(databaseUrl(process.env.DATABASE_URL));
try {
  await migrate(db, { migrationsFolder: './drizzle' });
  console.log('Databasmigreringarna är genomförda.');
} finally {
  await close();
}
