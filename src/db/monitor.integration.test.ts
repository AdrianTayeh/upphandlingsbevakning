import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { monitorExitCode, runMonitor, type MonitorReport } from '../run-monitor.ts';
import type { Tender } from '../tender.ts';
import { fetchTedWithCorrections } from '../ted/corrections.ts';
import { createDatabase } from './client.ts';
import { knownTedPublications, readTedCheckpoint, withTedCheckpoint } from './monitor.ts';
import { saveTender } from './repository.ts';
import { parseTestDatabaseUrl } from './test-database-url.ts';
import { tenderEvents, tenders } from './schema.ts';

const testDatabase = parseTestDatabaseUrl(process.env.DATABASE_URL);
const { db, close } = createDatabase(testDatabase.url);
const notice: Tender = {
  source: 'ted',
  procedureId: '10000000-0000-4000-8000-000000000001',
  publicationNumber: '900001-2026',
  publicationDate: '2026-12-01Z',
  noticeId: '20000000-0000-4000-8000-000000000001',
  noticeVersion: 1,
  previousNoticeReference: null,
  changeReason: null,
  formType: null,
  noticeType: null,
  title: null,
  buyerNames: null,
  buyerCountries: ['SWE'],
  cpvCodes: ['72000000'],
  deadlineDates: ['2027-01-15Z'],
  deadlineTimes: null,
  applicationDeadlineDates: null,
  applicationDeadlineTimes: null,
  noticeLinks: null,
};
const emptyReport: MonitorReport = {
  window: { from: '2026-12-01', through: '2026-12-31' },
  fetchedCount: 0,
  excludedCount: 0,
  entries: [],
};

beforeAll(async () => {
  const state = await db.execute(sql`
    SELECT current_database() AS database_name,
      (SELECT count(*)::int FROM tenders) AS tender_count,
      (SELECT count(*)::int FROM monitor_checkpoints) AS checkpoint_count
  `);
  expect(state.rows[0]).toMatchObject({
    database_name: testDatabase.databaseName,
    tender_count: 0,
    checkpoint_count: 0,
  });
});

afterAll(async () => close());

describe('TED checkpoint', () => {
  it('rolls back both data and checkpoint when processing fails', async () => {
    await expect(withTedCheckpoint(db, null, '2026-12-31', async (tx) => {
      await saveTender(tx, notice);
      throw new Error('lagringsfel');
    })).rejects.toThrow('lagringsfel');
    expect(await readTedCheckpoint(db)).toBeNull();
    expect(await knownTedPublications(db)).toEqual([]);
    expect(await db.select().from(tenderEvents)).toHaveLength(0);
  });

  it('saves data and advances the checkpoint atomically', async () => {
    await withTedCheckpoint(db, null, '2026-12-20', async (tx) => {
      const result = await saveTender(tx, notice);
      return { ...emptyReport, entries: [{ tender: notice, result }] };
    });
    expect(await readTedCheckpoint(db)).toBe('2026-12-20');
    expect(await knownTedPublications(db)).toContainEqual({
      procedureId: notice.procedureId,
      publicationNumber: notice.publicationNumber,
      noticeId: notice.noticeId,
      noticeVersion: notice.noticeVersion,
    });
  });

  it('stores out-of-order corrections once and detects both deadline changes', async () => {
    const correction: Tender = {
      ...notice,
      publicationNumber: '900002-2026',
      publicationDate: '2026-12-02Z',
      noticeId: '20000000-0000-4000-8000-000000000002',
      buyerCountries: ['DNK'],
      cpvCodes: ['30000000'],
      deadlineDates: ['2027-01-20Z'],
    };
    const reversal: Tender = {
      ...correction,
      publicationNumber: '900003-2026',
      publicationDate: '2026-12-03Z',
      noticeId: '20000000-0000-4000-8000-000000000003',
      deadlineDates: ['2027-01-15Z'],
    };
    const known = await knownTedPublications(db);
    async function run(expected: string) {
      let corrections = new Set<string>();
      return runMonitor(emptyReport.window, {
        fetchNotices: async (window) => {
          const fetched = await fetchTedWithCorrections(window, known, {
            fetchNotices: async () => [notice],
            fetchCorrections: async (_window, field, values) =>
              field === 'procedure-identifier' && values.includes(notice.procedureId ?? '')
                ? [reversal, notice, correction]
                : [],
          });
          corrections = fetched.corrections;
          return fetched.notices;
        },
        isKnownCorrection: (item) => corrections.has(item.publicationNumber),
        withTransaction: (work) => withTedCheckpoint(db, expected, '2026-12-21', (tx) =>
          work((item, options) => saveTender(tx, item, options))),
      });
    }

    const first = await run('2026-12-20');
    expect(first.entries.map((entry) => entry.result?.status)).toEqual(['duplicate', 'updated', 'updated']);
    expect(first.entries[1]?.result).toMatchObject({ deadlineChanged: true });
    expect(first.entries[2]?.result).toMatchObject({ deadlineChanged: true });
    const second = await run('2026-12-21');
    expect(second.entries.map((entry) => entry.result?.status)).toEqual(['duplicate', 'duplicate', 'duplicate']);
    expect(await readTedCheckpoint(db)).toBe('2026-12-21');
  });

  it('does not advance on an identity conflict', async () => {
    await withTedCheckpoint(db, '2026-12-21', '2026-12-31', async () => ({
      ...emptyReport,
      entries: [{
        tender: notice,
        result: { status: 'identity-conflict', publicationNumber: notice.publicationNumber, reason: 'test' },
      }],
    }));
    expect(await readTedCheckpoint(db)).toBe('2026-12-21');
  });

  it('retains an unsafe correction for review without advancing the checkpoint', async () => {
    const unsafe: Tender = {
      ...notice,
      procedureId: '30000000-0000-4000-8000-000000000001',
      publicationNumber: '900004-2026',
      noticeId: '20000000-0000-4000-8000-000000000004',
      buyerCountries: ['DNK'],
    };
    const report = await runMonitor(emptyReport.window, {
      fetchNotices: async () => [unsafe],
      isKnownCorrection: () => true,
      withTransaction: (work) => withTedCheckpoint(db, '2026-12-21', '2026-12-31', (tx) =>
        work((item, options) => saveTender(tx, item, options))),
    });
    expect(monitorExitCode(report)).toBe(1);
    expect(await readTedCheckpoint(db)).toBe('2026-12-21');
    expect(await db.select().from(tenders)
      .where(eq(tenders.procedureId, unsafe.procedureId ?? ''))).toHaveLength(0);
    const events = await db.select().from(tenderEvents)
      .where(eq(tenderEvents.publicationNumber, unsafe.publicationNumber));
    expect(events.some((event) => event.reviewReason === 'identity-conflict')).toBe(true);
  });

  it('allows only one concurrent run based on an outdated checkpoint', async () => {
    const run = () => withTedCheckpoint(db, '2026-12-21', '2026-12-31', async () => emptyReport);
    const results = await Promise.allSettled([run(), run()]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    expect(await readTedCheckpoint(db)).toBe('2026-12-31');

    const work = vi.fn(async () => emptyReport);
    await expect(withTedCheckpoint(db, '2026-12-21', '2026-12-31', work))
      .rejects.toThrow('ändrades under hämtningen');
    expect(work).not.toHaveBeenCalled();
  });
});
