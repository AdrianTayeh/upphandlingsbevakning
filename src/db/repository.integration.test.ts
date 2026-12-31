import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { createDatabase, databaseUrl, type Database } from './client.ts';
import { publications, tenders } from './schema.ts';
import { saveTender } from './repository.ts';
import type { Tender } from '../tender.ts';

const testUrl = process.env.DATABASE_URL;
if (!testUrl || !/(_test)(\?|$)/.test(testUrl)) {
  throw new Error('test:db kräver DATABASE_URL som pekar på en separat *_test-databas.');
}

const { db, close } = createDatabase(databaseUrl(testUrl));
const procedureIds = [
  'step5-new-procedure',
  'step5-repeat-procedure',
  'step5-missing-procedure',
  'step5-safe-reference-parent',
  'step5-safe-reference-child',
  'step5-concurrent-procedure',
];

function tender(overrides: Partial<Tender>): Tender {
  return {
    source: 'ted',
    procedureId: 'step5-new-procedure',
    publicationNumber: '900001-2026',
    publicationDate: '2026-12-01Z',
    noticeId: 'step5-notice-new',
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

beforeAll(async () => {
  await cleanupTestDatabase(db);
});

afterAll(async () => {
  await cleanupTestDatabase(db);
  await close();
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
      noticeId: 'step5-notice-repeat',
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
      noticeId: 'step5-notice-missing',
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
      noticeId: 'step5-safe-notice',
      noticeVersion: 3,
    });
    expect((await saveTender(db, parent)).status).toBe('inserted');

    const child = tender({
      procedureId: null,
      publicationNumber: '900005-2026',
      noticeId: 'step5-safe-notice-correction',
      noticeVersion: 4,
      previousNoticeReference: 'step5-safe-notice-03',
    });
    const result = await saveTender(db, child);
    expect(result.status).toBe('reference-linked');
  });

  it('reports an unresolved missing-ID reference instead of guessing', async () => {
    const input = tender({
      procedureId: null,
      publicationNumber: '900006-2026',
      noticeId: 'step5-notice-unresolved',
      noticeVersion: 6,
      previousNoticeReference: 'unknown-notice-99',
    });
    expect((await saveTender(db, input)).status).toBe('reference-unresolved');
  });

  it('protects concurrent inserts with database constraints', async () => {
    const input = tender({
      procedureId: 'step5-concurrent-procedure',
      publicationNumber: '900007-2026',
      noticeId: 'step5-notice-concurrent',
      noticeVersion: 7,
    });
    const results = await Promise.all(Array.from({ length: 8 }, () => saveTender(db, input)));
    expect(results.filter((result) => result.status === 'inserted')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'duplicate')).toHaveLength(7);

    const rows = await db.select().from(tenders)
      .where(eq(tenders.procedureId, input.procedureId ?? ''));
    expect(rows).toHaveLength(1);
  });
});
