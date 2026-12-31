import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { expect, it } from 'vitest';
import { z } from 'zod';
import { createDatabase } from './client.ts';
import { parseTestDatabaseUrl } from './test-database-url.ts';

const journalSchema = z.object({
  entries: z.array(z.object({
    tag: z.string().regex(/^\d+_[a-z0-9_]+$/),
  }).passthrough()).min(2),
}).passthrough();

it('upgrades the original schema and preserves existing publication data', async () => {
  const testDatabase = parseTestDatabaseUrl(process.env.DATABASE_URL);
  const { db, close } = createDatabase(testDatabase.url);
  let temporaryMigrations: string | undefined;

  try {
    const state = await db.execute(sql`
      SELECT current_database() AS database_name,
        to_regclass('public.tenders') AS tenders,
        to_regclass('drizzle.__drizzle_migrations') AS migrations,
        (SELECT count(*)::int FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\'
            AND n.nspname <> 'information_schema'
            AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')) AS existing_relations
    `);
    expect(state.rows[0]).toMatchObject({
      database_name: testDatabase.databaseName,
      tenders: null,
      migrations: null,
      existing_relations: 0,
    });

    const journal = journalSchema.parse(JSON.parse(await readFile('drizzle/meta/_journal.json', 'utf8')));
    const firstMigration = journal.entries[0];
    if (!firstMigration) throw new Error('Den första migreringen saknas.');

    temporaryMigrations = await mkdtemp(join(tmpdir(), 'tender-migrations-'));
    await mkdir(join(temporaryMigrations, 'meta'));
    await copyFile(
      join('drizzle', `${firstMigration.tag}.sql`),
      join(temporaryMigrations, `${firstMigration.tag}.sql`),
    );
    await writeFile(
      join(temporaryMigrations, 'meta', '_journal.json'),
      JSON.stringify({ ...journal, entries: [firstMigration] }),
    );
    await migrate(db, { migrationsFolder: temporaryMigrations });

    const data = { title: { swe: 'Befintlig upphandling' } };
    await db.execute(sql`
      INSERT INTO tenders (id, source, procedure_id, missing_procedure_id,
        current_publication_number, current_publication_date)
      VALUES ('00000000-0000-4000-8000-000000000001', 'ted', 'migration-test', false,
        '900001-2026', '2026-01-01')
    `);
    await db.execute(sql`
      INSERT INTO publications (tender_id, source, publication_number, data)
      VALUES ('00000000-0000-4000-8000-000000000001', 'ted', '900001-2026',
        ${JSON.stringify(data)}::jsonb)
    `);

    await migrate(db, { migrationsFolder: 'drizzle' });
    await migrate(db, { migrationsFolder: 'drizzle' });
    const result = await db.execute(sql`
      SELECT current_data FROM tenders WHERE procedure_id = 'migration-test'
    `);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.current_data).toEqual(data);
  } finally {
    await close();
    if (temporaryMigrations) await rm(temporaryMigrations, { recursive: true });
  }
});
