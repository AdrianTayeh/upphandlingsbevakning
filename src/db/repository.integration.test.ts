import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { createDatabase, type Database } from './client.ts';
import { publications, tenderEvents, tenders } from './schema.ts';
import { saveTender } from './repository.ts';
import { parseTestDatabaseUrl } from './test-database-url.ts';
import { formatMonitorReport, runMonitor } from '../run-monitor.ts';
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
  'step5-rollback-stored-procedure',
  'step6-older-publication',
  'step6-missing-fields',
  'step6-same-day-order',
  'step6-same-day-tie',
  'step6-deadline-changes',
  'step6-deadline-removal',
  'step6-cancel-review',
  'step6-concurrent-order',
  'monitor-rollback-first',
  'monitor-rollback-second',
  'monitor-rollback-deadline',
  'monitor-rollback-later',
  'step2-linked-procedure',
  'step2-conflict-procedure',
];

function tender(overrides: Partial<Tender>): Tender {
  const publicationNumber = overrides.publicationNumber ?? '900001-2026';
  const noticeSuffix = publicationNumber.split('-')[0]?.padStart(12, '0').slice(-12) ?? '000000000001';
  return {
    source: 'ted',
    procedureId: 'step5-new-procedure',
    publicationNumber,
    publicationDate: '2026-12-01Z',
    noticeId: `10000000-0000-4000-8000-${noticeSuffix}`,
    noticeVersion: 1,
    previousNoticeReference: null,
    changeReason: null,
    formType: null,
    noticeType: null,
    title: { swe: 'Steg 5-test' },
    buyerNames: { swe: ['Testkommun'] },
    buyerCountries: ['SWE'],
    cpvCodes: ['72000000'],
    deadlineDates: ['2026-12-31Z'],
    deadlineTimes: ['23:59:59Z'],
    applicationDeadlineDates: null,
    applicationDeadlineTimes: null,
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
    '900046-2026',
    '900048-2026',
  ];
  const eventNumbers = [
    ...fallbackNumbers,
    '900018-2026', '900019-2026', '900020-2026', '900021-2026',
    '900022-2026', '900023-2026', '900024-2026', '090025-2026', '90025-2026',
    '900026-2026', '900027-2026', '900028-2026', '900029-2026',
    '900030-2026', '900031-2026', '900032-2026', '900033-2026',
    '900034-2026', '900035-2026', '900041-2026', '900042-2026',
    '900043-2026', '900044-2026', '900045-2026', '900047-2026',
    '900049-2026', '900050-2026',
  ];
  await database.delete(tenderEvents).where(and(
    eq(tenderEvents.source, 'ted'),
    inArray(tenderEvents.publicationNumber, eventNumbers),
  ));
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
  it('rolls back earlier writes on a later failure so a retry reports new tenders', async () => {
    const first = tender({ procedureId: 'monitor-rollback-first', publicationNumber: '900041-2026' });
    const second = tender({ procedureId: 'monitor-rollback-second', publicationNumber: '900042-2026' });
    const window = { from: '2026-12-01', through: '2026-12-31' };
    const fetchNotices = async () => [first, second];

    await expect(runMonitor(window, {
      fetchNotices,
      withTransaction: (work) => db.transaction((tx) => work(async (notice) => {
        if (notice.procedureId === second.procedureId) throw new Error('test storage failure');
        return saveTender(tx, notice);
      })),
    })).rejects.toThrow('test storage failure');

    const rows = await db.select({ id: tenders.id }).from(tenders)
      .where(inArray(tenders.procedureId, ['monitor-rollback-first', 'monitor-rollback-second']));
    expect(rows).toHaveLength(0);

    const report = await runMonitor(window, {
      fetchNotices,
      withTransaction: (work) => db.transaction((tx) => work((notice) => saveTender(tx, notice))),
    });
    expect(report.entries.map((entry) => entry.result?.status)).toEqual(['inserted', 'inserted']);
    expect(formatMonitorReport(report, new Date('2026-12-01T12:00:00Z')))
      .toContain('Nya upphandlingar: 2');
  });

  it('rolls back a deadline change after a later storage failure and detects it on retry', async () => {
    const original = tender({
      procedureId: 'monitor-rollback-deadline',
      publicationNumber: '900043-2026',
    });
    const changed = tender({
      procedureId: original.procedureId,
      publicationNumber: '900044-2026',
      publicationDate: '2026-12-02Z',
      deadlineDates: ['2027-01-31Z'],
    });
    const second = tender({ procedureId: 'monitor-rollback-later', publicationNumber: '900045-2026' });
    const window = { from: '2026-12-01', through: '2026-12-31' };
    const fetchNotices = async () => [changed, second];
    expect((await saveTender(db, original)).status).toBe('inserted');

    await expect(runMonitor(window, {
      fetchNotices,
      withTransaction: (work) => db.transaction((tx) => work(async (notice) => {
        if (notice.procedureId === second.procedureId) throw new Error('test storage failure');
        return saveTender(tx, notice);
      })),
    })).rejects.toThrow('test storage failure');

    const rows = await db.select({
      publicationNumber: tenders.currentPublicationNumber,
      deadlineChangedAt: tenders.deadlineChangedAt,
    }).from(tenders).where(eq(tenders.procedureId, 'monitor-rollback-deadline'));
    expect(rows).toEqual([{ publicationNumber: original.publicationNumber, deadlineChangedAt: null }]);

    const report = await runMonitor(window, {
      fetchNotices,
      withTransaction: (work) => db.transaction((tx) => work((notice) => saveTender(tx, notice))),
    });
    expect(formatMonitorReport(report, new Date('2026-12-01T12:00:00Z')))
      .toContain('Ändrade frister: 1');
  });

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
    if (result.status === 'reference-linked') {
      expect(result.publicationStatus).toBe('updated');
      expect(result.deadlineChanged).toBe(false);
    }
  });

  it('promotes a missing-ID tender when a correction supplies a procedure ID and exact reference', async () => {
    const parent = tender({
      procedureId: null,
      publicationNumber: '900046-2026',
      noticeVersion: 1,
    });
    const correction = tender({
      procedureId: 'step2-linked-procedure',
      publicationNumber: '900047-2026',
      publicationDate: '2026-12-02Z',
      previousNoticeReference: `${parent.noticeId}-01`,
      deadlineDates: ['2027-01-31Z'],
    });
    const initial = await saveTender(db, parent);
    const result = await saveTender(db, correction);
    expect(initial.status).toBe('inserted');
    expect(result).toMatchObject({
      status: 'reference-linked',
      tenderId: 'tenderId' in initial ? initial.tenderId : '',
      deadlineChanged: true,
    });
    const rows = await db.select().from(tenders)
      .where(eq(tenders.procedureId, 'step2-linked-procedure'));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.currentPublicationNumber).toBe(correction.publicationNumber);
  });

  it('does not merge a referenced fallback with an already-owned procedure ID', async () => {
    const parent = tender({
      procedureId: null,
      publicationNumber: '900048-2026',
      noticeVersion: 1,
    });
    const other = tender({
      procedureId: 'step2-conflict-procedure',
      publicationNumber: '900049-2026',
    });
    await saveTender(db, parent);
    await saveTender(db, other);
    const result = await saveTender(db, tender({
      procedureId: other.procedureId,
      publicationNumber: '900050-2026',
      previousNoticeReference: `${parent.noticeId}-01`,
    }));
    expect(result.status).toBe('identity-conflict');
    expect(await db.select().from(publications)
      .where(eq(publications.publicationNumber, '900050-2026'))).toHaveLength(0);
    const parentRows = await db.select().from(tenders)
      .where(eq(tenders.currentPublicationNumber, parent.publicationNumber));
    expect(parentRows[0]?.procedureId).toBeNull();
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
      procedureId: 'step5-rollback-stored-procedure',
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

  it('keeps the newest publication when an older publication arrives later', async () => {
    const identity = 'step6-older-publication';
    const first = tender({
      procedureId: identity,
      publicationNumber: '900018-2026',
      publicationDate: '2026-12-01Z',
    });
    const newest = tender({
      procedureId: identity,
      publicationNumber: '900020-2026',
      publicationDate: '2026-12-03Z',
      title: { swe: 'Senaste titel' },
    });
    const older = tender({
      procedureId: identity,
      publicationNumber: '900019-2026',
      publicationDate: '2026-12-02Z',
      title: { swe: 'Äldre titel' },
    });

    expect((await saveTender(db, first)).status).toBe('inserted');
    expect((await saveTender(db, newest)).status).toBe('updated');
    expect((await saveTender(db, older)).status).toBe('older-publication');

    const row = await db.select({
      publicationNumber: tenders.currentPublicationNumber,
      currentData: tenders.currentData,
    }).from(tenders).where(eq(tenders.procedureId, identity));
    expect(row[0]?.publicationNumber).toBe(newest.publicationNumber);
    expect(row[0]?.currentData?.title).toEqual(newest.title);
    const snapshots = await db.select({ publicationNumber: publications.publicationNumber })
      .from(publications).where(eq(publications.tenderId, (await db.select({ id: tenders.id })
        .from(tenders).where(eq(tenders.procedureId, identity)))[0]!.id));
    expect(snapshots.map((snapshot) => snapshot.publicationNumber).sort()).toEqual([
      first.publicationNumber,
      newest.publicationNumber,
      older.publicationNumber,
    ].sort());
  });

  it('preserves known values when a newer publication omits fields', async () => {
    const identity = 'step6-missing-fields';
    const first = tender({
      procedureId: identity,
      publicationNumber: '900021-2026',
      title: { swe: 'Behåll titeln' },
      buyerNames: { swe: ['Behåll köparen'] },
      noticeLinks: { SWE: 'https://ted.europa.eu/notice/900021-2026' },
    });
    const newer = tender({
      procedureId: identity,
      publicationNumber: '900022-2026',
      publicationDate: '2026-12-02Z',
      title: null,
      buyerNames: null,
      cpvCodes: null,
      deadlineDates: null,
      deadlineTimes: null,
      noticeLinks: null,
    });

    expect((await saveTender(db, first)).status).toBe('inserted');
    const result = await saveTender(db, newer);
    expect(result.status).toBe('updated');
    if (result.status === 'updated') {
      expect(result.manualReview).toContain('deadline-field-missing');
    }

    const row = await db.select({ currentData: tenders.currentData })
      .from(tenders).where(eq(tenders.procedureId, identity));
    expect(row[0]?.currentData?.publicationNumber).toBe(newer.publicationNumber);
    expect(row[0]?.currentData?.title).toEqual(first.title);
    expect(row[0]?.currentData?.buyerNames).toEqual(first.buyerNames);
    expect(row[0]?.currentData?.cpvCodes).toEqual(first.cpvCodes);
    expect(row[0]?.currentData?.deadlineDates).toEqual(first.deadlineDates);
    expect(row[0]?.currentData?.noticeLinks).toEqual(first.noticeLinks);
  });

  it('uses numeric publication numbers as a same-day ordering fallback', async () => {
    const identity = 'step6-same-day-order';
    const first = tender({ procedureId: identity, publicationNumber: '900023-2026' });
    const newer = tender({ procedureId: identity, publicationNumber: '900024-2026' });

    expect((await saveTender(db, first)).status).toBe('inserted');
    const result = await saveTender(db, newer);
    expect(result.status).toBe('updated');
    if (result.status === 'updated') {
      expect(result.manualReview).toContain('same-day-publication-number-fallback');
    }
    const row = await db.select({ publicationNumber: tenders.currentPublicationNumber })
      .from(tenders).where(eq(tenders.procedureId, identity));
    expect(row[0]?.publicationNumber).toBe(newer.publicationNumber);
  });

  it('does not choose a current publication when same-day numeric order ties', async () => {
    const identity = 'step6-same-day-tie';
    const first = tender({ procedureId: identity, publicationNumber: '90025-2026' });
    const tied = tender({
      procedureId: identity,
      publicationNumber: '090025-2026',
      noticeId: '10000000-0000-4000-8000-000000000250',
    });

    expect((await saveTender(db, first)).status).toBe('inserted');
    const result = await saveTender(db, tied);
    expect(result.status).toBe('manual-review');
    if (result.status === 'manual-review') {
      expect(result.manualReview).toContain('same-day-publication-number-tie');
    }
    const row = await db.select({ publicationNumber: tenders.currentPublicationNumber })
      .from(tenders).where(eq(tenders.procedureId, identity));
    expect(row[0]?.publicationNumber).toBe(first.publicationNumber);
  });

  it('records previous deadlines only when the unordered deadline sets change', async () => {
    const identity = 'step6-deadline-changes';
    const first = tender({
      procedureId: identity,
      publicationNumber: '900026-2026',
      deadlineDates: ['2027-01-10Z', '2027-01-20Z'],
      deadlineTimes: ['10:00:00Z'],
    });
    const reordered = tender({
      procedureId: identity,
      publicationNumber: '900027-2026',
      publicationDate: '2026-12-02Z',
      deadlineDates: ['2027-01-20Z', '2027-01-10Z', '2027-01-10Z'],
      deadlineTimes: ['10:00:00Z'],
    });
    const changed = tender({
      procedureId: identity,
      publicationNumber: '900028-2026',
      publicationDate: '2026-12-03Z',
      deadlineDates: ['2027-02-01Z'],
      deadlineTimes: ['12:00:00Z'],
    });

    expect((await saveTender(db, first)).status).toBe('inserted');
    const reorderedResult = await saveTender(db, reordered);
    expect(reorderedResult.status).toBe('updated');
    if (reorderedResult.status === 'updated') {
      expect(reorderedResult.deadlineChanged).toBe(false);
    }
    const changedResult = await saveTender(db, changed);
    expect(changedResult.status).toBe('updated');
    if (changedResult.status === 'updated') {
      expect(changedResult.deadlineChanged).toBe(true);
      expect(changedResult.deadlineChange).toEqual({
        previousDates: reordered.deadlineDates,
        previousTimes: first.deadlineTimes,
        currentDates: changed.deadlineDates,
        currentTimes: changed.deadlineTimes,
      });
    }

    const row = await db.select({
      previousDeadlineDates: tenders.previousDeadlineDates,
      previousDeadlineTimes: tenders.previousDeadlineTimes,
      deadlineChangedAt: tenders.deadlineChangedAt,
      currentData: tenders.currentData,
    }).from(tenders).where(eq(tenders.procedureId, identity));
    expect(row[0]?.previousDeadlineDates).toEqual(reordered.deadlineDates);
    expect(row[0]?.previousDeadlineTimes).toEqual(first.deadlineTimes);
    expect(row[0]?.deadlineChangedAt).toBeInstanceOf(Date);
    expect(row[0]?.currentData?.deadlineDates).toEqual(changed.deadlineDates);
  });

  it('preserves deadlines when a newer notice omits or empties them', async () => {
    const identity = 'step6-deadline-removal';
    const first = tender({ procedureId: identity, publicationNumber: '900029-2026' });
    const newer = tender({
      procedureId: identity,
      publicationNumber: '900030-2026',
      publicationDate: '2026-12-02Z',
      deadlineDates: [],
      deadlineTimes: null,
    });

    expect((await saveTender(db, first)).status).toBe('inserted');
    const result = await saveTender(db, newer);
    expect(result.status).toBe('updated');
    if (result.status === 'updated') {
      expect(result.deadlineChanged).toBe(false);
      expect(result.manualReview).toContain('deadline-removal-unverified');
      expect(result.manualReview).toContain('deadline-field-missing');
    }
    const row = await db.select({ currentData: tenders.currentData })
      .from(tenders).where(eq(tenders.procedureId, identity));
    expect(row[0]?.currentData?.deadlineDates).toEqual(first.deadlineDates);
    expect(row[0]?.currentData?.deadlineTimes).toEqual(first.deadlineTimes);
  });

  it('reports notice cancellation codes for review without cancelling the procedure', async () => {
    const identity = 'step6-cancel-review';
    const first = tender({ procedureId: identity, publicationNumber: '900031-2026' });
    const cancelNotice = tender({
      procedureId: identity,
      publicationNumber: '900032-2026',
      publicationDate: '2026-12-02Z',
      changeReason: 'cancel',
    });

    expect((await saveTender(db, first)).status).toBe('inserted');
    const result = await saveTender(db, cancelNotice);
    expect(result.status).toBe('updated');
    if (result.status === 'updated') {
      expect(result.manualReview).toContain('notice-cancel-not-procedure-cancel');
    }
    const row = await db.select({ status: tenders.status, currentData: tenders.currentData })
      .from(tenders).where(eq(tenders.procedureId, identity));
    expect(row[0]?.status).toBe('unknown');
    expect(row[0]?.currentData?.changeReason).toBe('cancel');
  });

  it('prevents concurrent same-day publications from regressing current state', async () => {
    const identity = 'step6-concurrent-order';
    const first = tender({ procedureId: identity, publicationNumber: '900033-2026' });
    const lower = tender({ procedureId: identity, publicationNumber: '900034-2026' });
    const higher = tender({ procedureId: identity, publicationNumber: '900035-2026' });

    expect((await saveTender(db, first)).status).toBe('inserted');
    await Promise.all([saveTender(db, higher), saveTender(db, lower)]);

    const row = await db.select({ publicationNumber: tenders.currentPublicationNumber })
      .from(tenders).where(eq(tenders.procedureId, identity));
    expect(row[0]?.publicationNumber).toBe(higher.publicationNumber);
  });
});
