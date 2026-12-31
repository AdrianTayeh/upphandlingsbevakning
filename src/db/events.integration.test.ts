import { and, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Tender } from '../tender.ts';
import { createDatabase } from './client.ts';
import { saveTender } from './repository.ts';
import { publications, tenderEvents, tenders } from './schema.ts';
import { parseTestDatabaseUrl } from './test-database-url.ts';

const testDatabase = parseTestDatabaseUrl(process.env.DATABASE_URL);
const { db, close } = createDatabase(testDatabase.url);

function notice(number: string, overrides: Partial<Tender> = {}): Tender {
  return {
    source: 'ted',
    procedureId: `events-${number}`,
    publicationNumber: `${number}-2026`,
    publicationDate: '2026-12-01Z',
    noticeId: `10000000-0000-4000-8000-${number.padStart(12, '0')}`,
    noticeVersion: 1,
    previousNoticeReference: null,
    changeReason: null,
    formType: null,
    noticeType: null,
    title: { swe: 'Webbplats' },
    buyerNames: { swe: ['Kommun'] },
    buyerCountries: ['SWE'],
    cpvCodes: ['72000000'],
    deadlineDates: ['2027-01-15Z'],
    deadlineTimes: ['12:00:00Z'],
    applicationDeadlineDates: null,
    applicationDeadlineTimes: null,
    noticeLinks: null,
    ...overrides,
  };
}

beforeAll(async () => {
  const state = await db.execute(sql`
    SELECT current_database() AS database_name,
      (SELECT count(*)::int FROM tenders) AS tender_count,
      (SELECT count(*)::int FROM tender_events) AS event_count
  `);
  expect(state.rows[0]).toMatchObject({
    database_name: testDatabase.databaseName,
    tender_count: 0,
    event_count: 0,
  });
});

afterAll(async () => close());

describe('durable tender events', () => {
  it('records a new tender once under concurrent saves and retains its snapshot', async () => {
    const input = notice('910001');
    const results = await Promise.all(Array.from({ length: 8 }, () => saveTender(db, input)));
    expect(results.filter((result) => result.status === 'inserted')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'duplicate')).toHaveLength(7);
    const events = await db.select().from(tenderEvents)
      .where(eq(tenderEvents.publicationNumber, input.publicationNumber));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      kind: 'new_tender',
      reviewReason: '',
      payload: { notice: input, currentTender: input, result: { status: 'inserted' } },
    });
  });

  it('rolls back events and source data together, then records them on retry', async () => {
    const input = notice('910002');
    await expect(db.transaction(async (tx) => {
      await saveTender(tx, input);
      throw new Error('rollback-test');
    })).rejects.toThrow('rollback-test');
    expect(await db.select().from(tenderEvents)
      .where(eq(tenderEvents.publicationNumber, input.publicationNumber))).toHaveLength(0);
    expect(await db.select().from(tenders)
      .where(eq(tenders.procedureId, input.procedureId ?? ''))).toHaveLength(0);
    await saveTender(db, input);
    expect(await db.select().from(tenderEvents)
      .where(eq(tenderEvents.publicationNumber, input.publicationNumber))).toHaveLength(1);
  });

  it('rolls back source data when storing an event fails', async () => {
    const input = notice('910003');
    await db.transaction(async (tx) => {
      await tx.execute(sql`
        ALTER TABLE tender_events ADD CONSTRAINT event_test_failure
        CHECK (publication_number <> '910003-2026')
      `);
      await expect(saveTender(tx, input)).rejects.toThrow();
      expect(await tx.select().from(tenders)
        .where(eq(tenders.procedureId, input.procedureId ?? ''))).toHaveLength(0);
      await tx.execute(sql`ALTER TABLE tender_events DROP CONSTRAINT event_test_failure`);
    });
  });

  it('retains each deadline change, including a reversal, without duplicates', async () => {
    const first = notice('910004');
    const changed = notice('910005', {
      procedureId: first.procedureId,
      publicationDate: '2026-12-02Z',
      deadlineDates: ['2027-01-20Z'],
    });
    const reversed = notice('910006', {
      procedureId: first.procedureId,
      publicationDate: '2026-12-03Z',
    });
    await saveTender(db, first);
    await saveTender(db, changed);
    await saveTender(db, reversed);
    await saveTender(db, changed);

    const events = await db.select().from(tenderEvents)
      .where(and(
        eq(tenderEvents.kind, 'deadline_changed'),
        inArray(tenderEvents.publicationNumber, [changed.publicationNumber, reversed.publicationNumber]),
      ));
    expect(events).toHaveLength(2);
    const firstChange = events.find((event) => event.publicationNumber === changed.publicationNumber);
    const reversal = events.find((event) => event.publicationNumber === reversed.publicationNumber);
    expect(firstChange?.payload.result).toMatchObject({
      deadlineChange: { previousDates: ['2027-01-15Z'], currentDates: ['2027-01-20Z'] },
    });
    expect(firstChange?.payload.currentTender?.deadlineDates).toEqual(['2027-01-20Z']);
    expect(reversal?.payload.result).toMatchObject({
      deadlineChange: { previousDates: ['2027-01-20Z'], currentDates: ['2027-01-15Z'] },
    });
  });

  it('stores application deadlines and flags changes without treating them as missing', async () => {
    const first = notice('910011', {
      formType: 'competition',
      noticeType: 'cn-standard',
      deadlineDates: null,
      deadlineTimes: null,
      applicationDeadlineDates: ['2027-01-08Z'],
      applicationDeadlineTimes: ['22:59:59Z'],
    });
    const updated = notice('910012', {
      ...first,
      publicationNumber: '910012-2026',
      noticeId: '10000000-0000-4000-8000-000000910012',
      publicationDate: '2026-12-02Z',
      applicationDeadlineDates: ['2027-01-28Z'],
    });
    await saveTender(db, first);
    await saveTender(db, updated);

    const [stored] = await db.select().from(tenders)
      .where(eq(tenders.procedureId, first.procedureId ?? ''));
    expect(stored?.currentData).toMatchObject({
      formType: 'competition',
      noticeType: 'cn-standard',
      applicationDeadlineDates: ['2027-01-28Z'],
    });
    const events = await db.select().from(tenderEvents)
      .where(inArray(tenderEvents.publicationNumber, [first.publicationNumber, updated.publicationNumber]));
    expect(events.some((event) => event.reviewReason === 'missing-deadline')).toBe(false);
    expect(events.some((event) => event.reviewReason === 'application-deadline-changed')).toBe(true);
  });

  it('records unresolved identity and incomplete data as separate review events', async () => {
    const input = notice('910007', {
      procedureId: null,
      previousNoticeReference: 'unknown-reference',
      buyerCountries: null,
      cpvCodes: null,
    });
    expect((await saveTender(db, input)).status).toBe('reference-unresolved');
    await saveTender(db, input);
    const events = await db.select().from(tenderEvents)
      .where(eq(tenderEvents.publicationNumber, input.publicationNumber));
    expect(events.filter((event) => event.kind === 'new_tender')).toHaveLength(1);
    expect(events.filter((event) => event.kind === 'manual_review').map((event) => event.reviewReason).sort())
      .toEqual(['missing-buyer-country', 'missing-cpv', 'missing-procedure-id', 'reference-unresolved']);
  });

  it('records identity conflicts without creating an incorrect tender or duplicate event', async () => {
    const owner = notice('910008');
    await saveTender(db, owner);
    const conflict = notice('910009', { noticeId: owner.noticeId, noticeVersion: owner.noticeVersion });
    expect((await saveTender(db, conflict)).status).toBe('identity-conflict');
    expect((await saveTender(db, conflict)).status).toBe('identity-conflict');
    expect(await db.select().from(publications)
      .where(eq(publications.publicationNumber, conflict.publicationNumber))).toHaveLength(0);
    const events = await db.select().from(tenderEvents)
      .where(eq(tenderEvents.publicationNumber, conflict.publicationNumber));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      kind: 'manual_review',
      reviewReason: 'identity-conflict',
      payload: { notice: conflict, currentTender: null, result: { status: 'identity-conflict' } },
    });
  });

  it('persists an unlinked correction for review without inserting a guessed match', async () => {
    const input = notice('910010', { buyerCountries: ['DNK'] });
    const result = await saveTender(db, input, { requireExistingIdentity: true });
    expect(result.status).toBe('identity-conflict');
    expect(await db.select().from(tenders)
      .where(eq(tenders.procedureId, input.procedureId ?? ''))).toHaveLength(0);
    const events = await db.select().from(tenderEvents)
      .where(eq(tenderEvents.publicationNumber, input.publicationNumber));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: 'manual_review', reviewReason: 'identity-conflict' });
  });
});
