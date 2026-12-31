import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { createDatabase, type Database } from './client.ts';
import { publications, tenders } from './schema.ts';
import { saveTender } from './repository.ts';
import { parseTestDatabaseUrl } from './test-database-url.ts';
import type { Tender } from '../tender.ts';

const testDatabase = parseTestDatabaseUrl(process.env.DATABASE_URL);
const { db, close } = createDatabase(testDatabase.url);
const procedureIds = [
  'step5-new-procedure',
  'step5-repeat-procedure',
  'step5-missing-procedure',
  'step5-safe-reference-parent',
  'step5-safe-reference-child',
  'step5-concurrent-procedure',
  'step5-conflicting-procedure',
  'step5-promote-procedure',
  'step5-promote-conflict-procedure',
  'step5-reference-number-parent',
  'step5-reference-race-parent',
];

function tender(overrides: Partial<Tender>): Tender {
  return {
    source: 'ted',
    procedureId: 'step5-new-procedure',
    publicationNumber: '900001-2026',
    publicationDate: '2026-12-01Z',
    noticeId: '10000000-0000-4000-8000-000000000001',
    noticeVersion: 1,
    previousNoticeReference: null,
    changeReason: null,
    title: { swe: 'Steg 5-test' },
    buyerNames: { swe: ['Testkommun'] },
    buyerCountries: ['SWE'],
    cpvCodes: ['72000000'],
    deadlineDates: ['2026-12-31Z'],
    deadlineTimes: ['23:59:59Z'],
    noticeLinks: null,
    ...overrides,
  };
}

async function cleanupTestDatabase(database: Database): Promise<void> {
  const fallbackNumbers = [
    '900001-2026',
    '900002-2026',
    '900003-2026',
    '900004-2026',
    '900005-2026',
    '900006-2026',
    '900007-2026',
    '900008-2026',
    '900009-2026',
    '900010-2026',
    '900011-2026',
    '900012-2026',
    '900013-2026',
    '900014-2026',
    '900015-2026',
    '900016-2026',
    '900017-2026',
  ];
  const procedureRows = await database.select({ id: tenders.id })
    .from(tenders)
    .where(and(
      eq(tenders.source, 'ted'),
      tenderProcedureIds(procedureIds),
    ));
  const fallbackRows = await database.select({ id: tenders.id })
    .from(tenders)
    .where(and(
      eq(tenders.source, 'ted'),
      inArray(tenders.currentPublicationNumber, fallbackNumbers),
    ));
  const ids = [...new Set([...procedureRows, ...fallbackRows].map((row) => row.id))];
  if (ids.length) {
    await database.delete(publications).where(inArray(publications.tenderId, ids));
  }
  await database.delete(tenders).where(and(
    eq(tenders.source, 'ted'),
    tenderProcedureIds(procedureIds),
  ));
  await database.delete(tenders).where(and(
    eq(tenders.source, 'ted'),
    inArray(tenders.currentPublicationNumber, fallbackNumbers),
  ));
}

function tenderProcedureIds(ids: string[]) {
  return inArray(tenders.procedureId, ids);
}

async function assertConnectedToTestDatabase(): Promise<void> {
  const result = await db.execute(sql`SELECT current_database() AS database_name`);
  const actualDatabaseName = result.rows[0]?.database_name;
  if (actualDatabaseName !== testDatabase.databaseName) {
    throw new Error(
      `test:db anslöt till ${String(actualDatabaseName)}, inte den verifierade testdatabasen.`,
    );
  }
}

beforeAll(async () => {
  await assertConnectedToTestDatabase();
  await cleanupTestDatabase(db);
});

afterAll(async () => {
  try {
    await assertConnectedToTestDatabase();
    await cleanupTestDatabase(db);
  } finally {
    await close();
  }
});

describe('saveTender', () => {
  it('inserts a new tender once and stores an immutable publication snapshot', async () => {
    const input = tender({});
    const result = await saveTender(db, input);
    expect(result.status).toBe('inserted');

    const rows = await db.select().from(publications)
      .where(eq(publications.publicationNumber, input.publicationNumber));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.data).toEqual(input);
  });

  it('returns duplicate for the same procedure and publication', async () => {
    const input = tender({
      procedureId: 'step5-repeat-procedure',
      publicationNumber: '900002-2026',
      noticeId: '10000000-0000-4000-8000-000000000002',
      noticeVersion: 2,
    });
    const first = await saveTender(db, input);
    const second = await saveTender(db, input);
    expect(first.status).toBe('inserted');
    expect(second.status).toBe('duplicate');

    const rows = await db.select().from(publications)
      .where(eq(publications.publicationNumber, input.publicationNumber));
    expect(rows).toHaveLength(1);
  });

  it('uses publication number as fallback when procedure ID is missing', async () => {
    const input = tender({
      procedureId: null,
      publicationNumber: '900003-2026',
      noticeId: '10000000-0000-4000-8000-000000000003',
      noticeVersion: 2,
    });
    const first = await saveTender(db, input);
    const second = await saveTender(db, input);
    expect(first.status).toBe('inserted');
    expect(second.status).toBe('duplicate');

    const rows = await db.select().from(tenders)
      .where(eq(tenders.currentPublicationNumber, input.publicationNumber));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.missingProcedureId).toBe(true);
  });

  it('links a missing-ID tender only through an exact notice reference', async () => {
    const parent = tender({
      procedureId: 'step5-safe-reference-parent',
      publicationNumber: '900004-2026',
      noticeId: '10000000-0000-4000-8000-000000000004',
      noticeVersion: 3,
    });
    expect((await saveTender(db, parent)).status).toBe('inserted');

    const child = tender({
      procedureId: null,
      publicationNumber: '900005-2026',
      noticeId: '10000000-0000-4000-8000-000000000005',
      noticeVersion: 4,
      previousNoticeReference: '10000000-0000-4000-8000-000000000004-03',
    });
    const result = await saveTender(db, child);
    expect(result.status).toBe('reference-linked');
  });

  it('reports an unresolved missing-ID reference instead of guessing', async () => {
    const input = tender({
      procedureId: null,
      publicationNumber: '900006-2026',
      noticeId: '10000000-0000-4000-8000-000000000006',
      noticeVersion: 6,
      previousNoticeReference: 'unknown-notice-99',
    });
    expect((await saveTender(db, input)).status).toBe('reference-unresolved');
  });

  it('protects concurrent inserts with database constraints', async () => {
    const input = tender({
      procedureId: 'step5-concurrent-procedure',
      publicationNumber: '900007-2026',
      noticeId: '10000000-0000-4000-8000-000000000007',
      noticeVersion: 7,
    });
    const results = await Promise.all(Array.from({ length: 8 }, () => saveTender(db, input)));
    expect(results.filter((result) => result.status === 'inserted')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'duplicate')).toHaveLength(7);

    const rows = await db.select().from(tenders)
      .where(eq(tenders.procedureId, input.procedureId ?? ''));
    expect(rows).toHaveLength(1);
  });

  it('rolls back a newly created tender when its notice identity belongs to another tender', async () => {
    const stored = tender({
      procedureId: 'step5-repeat-procedure',
      publicationNumber: '900008-2026',
      noticeId: '10000000-0000-4000-8000-000000000008',
      noticeVersion: 8,
    });
    expect((await saveTender(db, stored)).status).toBe('inserted');

    const conflict = tender({
      procedureId: 'step5-conflicting-procedure',
      publicationNumber: '900009-2026',
      noticeId: stored.noticeId,
      noticeVersion: stored.noticeVersion,
    });
    expect((await saveTender(db, conflict)).status).toBe('identity-conflict');

    const orphan = await db.select({ id: tenders.id }).from(tenders)
      .where(eq(tenders.procedureId, conflict.procedureId ?? ''));
    expect(orphan).toHaveLength(0);
  });

  it('resolves a publication-number reference without splitting its year suffix', async () => {
    const parent = tender({
      procedureId: 'step5-reference-number-parent',
      publicationNumber: '900010-2026',
      noticeId: '10000000-0000-4000-8000-000000000010',
      noticeVersion: 1,
    });
    expect((await saveTender(db, parent)).status).toBe('inserted');

    const correction = tender({
      procedureId: null,
      publicationNumber: '900011-2026',
      noticeId: '10000000-0000-4000-8000-000000000011',
      noticeVersion: 1,
      previousNoticeReference: '900010-2026',
    });
    const result = await saveTender(db, correction);
    expect(result.status).toBe('reference-linked');
    if (result.status === 'reference-linked') {
      const owner = await db.select({ procedureId: tenders.procedureId })
        .from(tenders)
        .where(eq(tenders.id, result.tenderId));
      expect(owner[0]?.procedureId).toBe('step5-reference-number-parent');
    }
  });

  it('returns one insert and one duplicate for concurrent corrections to the same parent', async () => {
    const parent = tender({
      procedureId: 'step5-reference-race-parent',
      publicationNumber: '900012-2026',
      noticeId: '10000000-0000-4000-8000-000000000012',
      noticeVersion: 1,
    });
    expect((await saveTender(db, parent)).status).toBe('inserted');

    const correction = tender({
      procedureId: null,
      publicationNumber: '900013-2026',
      noticeId: '10000000-0000-4000-8000-000000000013',
      noticeVersion: 1,
      previousNoticeReference: '10000000-0000-4000-8000-000000000012-01',
    });
    const results = await Promise.all([saveTender(db, correction), saveTender(db, correction)]);
    expect(results.filter((result) => result.status === 'reference-linked')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'duplicate')).toHaveLength(1);
  });

  it('promotes an exact fallback publication when a procedure ID becomes available', async () => {
    const fallback = tender({
      procedureId: null,
      publicationNumber: '900014-2026',
      noticeId: '10000000-0000-4000-8000-000000000014',
      noticeVersion: 1,
    });
    expect((await saveTender(db, fallback)).status).toBe('inserted');

    const identified = { ...fallback, procedureId: 'step5-promote-procedure' };
    expect((await saveTender(db, identified)).status).toBe('duplicate');
    const rows = await db.select({
      procedureId: tenders.procedureId,
      missingProcedureId: tenders.missingProcedureId,
    }).from(tenders).where(eq(tenders.currentPublicationNumber, fallback.publicationNumber));
    expect(rows).toEqual([{ procedureId: identified.procedureId, missingProcedureId: false }]);
  });

  it('does not promote a fallback when its procedure ID belongs to another tender', async () => {
    const established = tender({
      procedureId: 'step5-promote-conflict-procedure',
      publicationNumber: '900016-2026',
      noticeId: '10000000-0000-4000-8000-000000000016',
      noticeVersion: 1,
    });
    const fallback = tender({
      procedureId: null,
      publicationNumber: '900017-2026',
      noticeId: '10000000-0000-4000-8000-000000000017',
      noticeVersion: 1,
    });
    expect((await saveTender(db, established)).status).toBe('inserted');
    expect((await saveTender(db, fallback)).status).toBe('inserted');

    const conflict = await saveTender(db, {
      ...fallback,
      procedureId: established.procedureId,
    });
    expect(conflict.status).toBe('identity-conflict');

    const rows = await db.select({
      procedureId: tenders.procedureId,
      missingProcedureId: tenders.missingProcedureId,
    }).from(tenders).where(eq(tenders.currentPublicationNumber, fallback.publicationNumber));
    expect(rows).toEqual([{ procedureId: null, missingProcedureId: true }]);
  });
});
