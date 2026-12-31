import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { z } from 'zod';
import * as schema from './schema.ts';

export type Database = NodePgDatabase<typeof schema>;

export function databaseUrl(value: unknown): string {
  const parsed = z.url().safeParse(value);
  if (!parsed.success || !['postgres:', 'postgresql:'].includes(new URL(parsed.data).protocol)) {
    throw new Error('DATABASE_URL måste vara en giltig PostgreSQL-URL.');
  }
  return parsed.data;
}

export function createDatabase(url: string): { db: Database; close: () => Promise<void> } {
  const pool = new pg.Pool({ connectionString: databaseUrl(url) });
  return { db: drizzle(pool, { schema }), close: () => pool.end() };
}
