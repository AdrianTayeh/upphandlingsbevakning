import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Tender } from '../tender.ts';
import { backfillTedMetadata } from './backfill-ted.ts';
import { createDatabase } from './client.ts';
import { saveTender } from './repository.ts';
import { publications, tenderEvents, tenders } from './schema.ts';
import { parseTestDatabaseUrl } from './test-database-url.ts';

const testDatabase = parseTestDatabaseUrl(process.env.DATABASE_URL);
const { db, close } = createDatabase(testDatabase.url);

function notice(number: string, overrides: Partial<Tender> = {}): Tender {
  return {
    source: 'ted',
    procedureId: `backfill-${number}`,
    publicationNumber: `${number}-2026`,
    publicationDate: '2026-12-01Z',
    noticeId: null,
    noticeVersion: null,
    previousNoticeReference: null,
    changeReason: null,
    formType: null,
    noticeType: null,
    title: { swe: 'Webbplats' },
    buyerNames: { swe: ['Kommun'] },
    buyerCountries: ['SWE'],
    cpvCodes: ['72000000'],
    deadlineDates: null,
    deadlineTimes: null,
    applicationDeadlineDates: null,
    applicationDeadlineTimes: null,
    noticeLinks: null,
    ...overrides,
  };
}

beforeAll(async () => {
  const result = await db.execute(sql`
    SELECT current_database() AS database_name,
      (SELECT count(*)::int FROM tenders) AS tender_count,
      (SELECT count(*)::int FROM tender_events) AS event_count
  `);
  expect(result.rows[0]).toMatchObject({
    database_name: testDatabase.databaseName,
    tender_count: 0,
    event_count: 0,
  });
});

afterAll(async () => close());

describe('TED metadata backfill', () => {
  it('fills only missing values without events and is idempotent', async () => {
    const first = notice('930001');
    const known = notice('930002', {
      formType: 'competition',
      noticeType: 'cn-standard',
      applicationDeadlineDates: ['2027-01-08Z'],
    });
    const result = notice('930003');
    await saveTender(db, first);
    await saveTender(db, known);
    await saveTender(db, result);
    const beforeEvents = await db.select().from(tenderEvents);
    const beforeTenders = await db.select().from(tenders);
    const fetched = [
      notice('930001', {
        formType: 'competition',
        noticeType: 'cn-standard',
        applicationDeadlineDates: ['2027-01-28Z'],
        applicationDeadlineTimes: ['22:59:59Z'],
      }),
      notice('930002'),
      notice('930003', { formType: 'result', noticeType: 'can-standard' }),
    ];
    const fetch = async () => fetched;

    const firstRun = await backfillTedMetadata(db, fetch);
    expect(firstRun).toMatchObject({ updatedPublications: 2, updatedTenders: 2, conflicts: [] });
    expect(firstRun.types).toEqual([
      { formType: 'competition', noticeType: 'cn-standard', count: 2, missingDeadline: 0 },
      { formType: 'result', noticeType: 'can-standard', count: 1, missingDeadline: 1 },
    ]);
    const [storedFirst] = await db.select().from(tenders).where(eq(tenders.procedureId, 'backfill-930001'));
    const [storedPublication] = await db.select().from(publications)
      .where(eq(publications.publicationNumber, first.publicationNumber));
    const [storedKnown] = await db.select().from(tenders).where(eq(tenders.procedureId, 'backfill-930002'));
    expect(storedFirst?.currentData).toMatchObject(fetched[0]!);
    expect(storedPublication?.data).toMatchObject(fetched[0]!);
    expect(storedKnown?.currentData).toMatchObject(known);
    expect(await db.select().from(tenderEvents)).toEqual(beforeEvents);
    expect(storedFirst?.deadlineChangedAt).toEqual(beforeTenders.find((row) => row.id === storedFirst?.id)?.deadlineChangedAt);

    const secondRun = await backfillTedMetadata(db, fetch);
    expect(secondRun).toMatchObject({ updatedPublications: 0, updatedTenders: 0, conflicts: [] });
    expect(secondRun.types).toEqual(firstRun.types);
    expect(await db.select().from(tenderEvents)).toEqual(beforeEvents);
  });

  it('preserves differing known values and reports conflicts', async () => {
    const all = await db.select().from(publications);
    const fetched = all.map((row) => row.publicationNumber === '930002-2026'
      ? notice('930002', { formType: 'result', noticeType: 'can-standard', applicationDeadlineDates: ['2027-02-01Z'] })
      : row.data);
    const summary = await backfillTedMetadata(db, async () => fetched);
    const [stored] = await db.select().from(tenders).where(eq(tenders.procedureId, 'backfill-930002'));
    expect(stored?.currentData).toMatchObject({
      formType: 'competition',
      noticeType: 'cn-standard',
      applicationDeadlineDates: ['2027-01-08Z'],
    });
    expect(summary.conflicts).toContain('Upphandling 930002-2026: applicationDeadlineDates');
    expect(summary.conflicts).toContain('Publikation 930002-2026: noticeType');
    expect(summary.updatedPublications).toBe(0);
    expect(summary.updatedTenders).toBe(0);
  });

  it('does not write anything when a requested publication is missing', async () => {
    const before = await db.select().from(publications);
    const beforeEvents = await db.select().from(tenderEvents);
    await expect(backfillTedMetadata(db, async () => [])).rejects.toThrow('inte exakt');
    expect(await db.select().from(publications)).toEqual(before);
    expect(await db.select().from(tenderEvents)).toEqual(beforeEvents);
  });

  it('rolls back publication changes if current data has a conflicting identity', async () => {
    const additional = notice('930004');
    await saveTender(db, additional);
    const [existing] = await db.select().from(tenders).where(eq(tenders.procedureId, 'backfill-930001'));
    if (!existing?.currentData) throw new Error('Testupphandling saknas.');
    await db.update(tenders)
      .set({ currentData: { ...existing.currentData, publicationNumber: '999999-2026' } })
      .where(eq(tenders.id, existing.id));
    const before = await db.select().from(publications).where(eq(publications.publicationNumber, '930004-2026'));
    const all = await db.select().from(publications);
    const fetched = all.map((row) => row.publicationNumber === '930004-2026'
      ? notice('930004', { formType: 'competition', noticeType: 'cn-standard' })
      : row.data);

    await expect(backfillTedMetadata(db, async () => fetched)).rejects.toThrow('Motstridigt publikationsnummer');
    expect(await db.select().from(publications).where(eq(publications.publicationNumber, '930004-2026'))).toEqual(before);
  });
});
