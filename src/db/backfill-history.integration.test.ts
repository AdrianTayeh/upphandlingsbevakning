import { eq } from 'drizzle-orm';
import { afterAll, expect, it } from 'vitest';
import type { Tender } from '../tender.ts';
import { backfillTedHistory } from './backfill-history.ts';
import { createDatabase } from './client.ts';
import { saveTender } from './repository.ts';
import { publications, tedHistorySearches, tenderEvents, tenders } from './schema.ts';
import { readTenderStatuses } from './tender-status.ts';
import { parseTestDatabaseUrl } from './test-database-url.ts';
import type { StatusXml } from '../ted/status-xml.ts';

const database = parseTestDatabaseUrl(process.env.DATABASE_URL);
const { db, close } = createDatabase(database.url);
afterAll(async () => close());

const firstId = '00000000-0000-4000-8000-000000000001';
const secondId = '00000000-0000-4000-8000-000000000002';
const noDpsXml = async (): Promise<StatusXml> => ({ lots: [], results: [] });
const noWait = async () => {};
function notice(id: string, number: string, type: string, date: string, deadline: string | null = null): Tender {
  return {
    source: 'ted', procedureId: id, publicationNumber: `${number}-2027`, publicationDate: date,
    noticeId: null, noticeVersion: null, previousNoticeReference: null, changeReason: null,
    formType: null, noticeType: type, title: null, buyerNames: null, buyerCountries: ['SWE'],
    cpvCodes: ['72000000'], deadlineDates: deadline ? [deadline] : null, deadlineTimes: null,
    applicationDeadlineDates: null, applicationDeadlineTimes: null, noticeLinks: null,
  };
}

it('imports complete histories idempotently without generating deadline events', async () => {
  const first = notice(firstId, '990001', 'can-standard', '2027-01-03Z', '2027-01-20Z');
  const second = notice(secondId, '990002', 'can-standard', '2027-01-03Z');
  const older = notice(firstId, '990003', 'cn-standard', '2027-01-01Z', '2027-01-10Z');
  const newer = notice(firstId, '990004', 'can-standard', '2027-01-04Z', '2027-01-25Z');
  await saveTender(db, first);
  await saveTender(db, second);
  const beforeEvents = await db.select().from(tenderEvents);
  const fetch = async (ids: string[]) => [first, second, older, newer].filter((n) => ids.includes(n.procedureId!));

  const summary = await backfillTedHistory(db, fetch, noDpsXml, noWait);
  expect(summary).toEqual({
    searched: 2, skipped: 0, inserted: 2, competitionFound: 1, competitionNotFound: 1, competitionUnknown: 0, activeDps: 0, dpsUncertain: 0,
  });
  expect(await db.select().from(tenderEvents)).toEqual(beforeEvents);
  const [updated] = await db.select().from(tenders).where(eq(tenders.procedureId, firstId));
  expect(updated?.currentPublicationNumber).toBe(newer.publicationNumber);
  expect(updated?.deadlineChangedAt).toBeNull();
  expect(updated?.previousDeadlineDates).toBeNull();
  expect(await db.select().from(publications)).toHaveLength(4);
  const searches = await db.select().from(tedHistorySearches);
  expect(searches.map((item) => item.reason).sort()).toEqual(['competition-found', 'competition-not-found']);

  const statuses = await readTenderStatuses(db, new Date('2027-01-10T12:00:00Z'), async () => ({
    lots: [{ id: 'LOT-0001', deadlines: [{ date: '2027-01-20Z', time: '12:00:00Z' }], dps: 'no' }],
    results: [{ lotId: 'LOT-0001', outcome: 'selec-w' }],
  }), async () => {});
  expect(statuses.find((item) => item.procedureId === secondId)?.assessment).toEqual({
    status: 'not-tenderable', reason: 'ingen konkurrensannons hittades vid fullständig TED-sökning',
  });
  expect((await backfillTedHistory(db, fetch, noDpsXml, noWait)).inserted).toBe(0);
  expect(await db.select().from(tenderEvents)).toEqual(beforeEvents);

  await saveTender(db, notice(secondId, '990006', 'can-standard', '2027-01-05Z'));
  const afterNewPublication = await readTenderStatuses(db, new Date('2027-01-10T12:00:00Z'), async () => ({
    lots: [], results: [{ lotId: 'LOT-0001', outcome: 'selec-w' }],
  }), async () => {});
  expect(afterNewPublication.find((item) => item.procedureId === secondId)?.assessment.status).toBe('review');
});

it('refuses incomplete search results without writing history or search outcomes', async () => {
  await saveTender(db, notice('00000000-0000-4000-8000-000000000003', '990005', 'can-standard', '2027-01-03Z'));
  const beforePublications = await db.select().from(publications);
  const beforeSearches = await db.select().from(tedHistorySearches);
  await expect(backfillTedHistory(db, async () => [])).rejects.toThrow('saknas eller har motstridig identitet');
  expect(await db.select().from(publications)).toEqual(beforePublications);
  expect(await db.select().from(tedHistorySearches)).toEqual(beforeSearches);
});

it('rolls back all changes when a retrieved publication belongs to another procedure', async () => {
  const all = await db.select().from(publications);
  const beforeSearches = await db.select().from(tedHistorySearches);
  const secondHistory = all.filter((row) => row.data.procedureId === secondId).map((row) => row.data);
  const thirdHistory = all.filter((row) =>
    row.data.procedureId === '00000000-0000-4000-8000-000000000003').map((row) => row.data);
  const collision = notice(secondId, '990003', 'cn-standard', '2027-01-01Z');
  await expect(backfillTedHistory(db, async () => [...secondHistory, ...thirdHistory, collision], noDpsXml, noWait))
    .rejects.toThrow('kolliderar');
  expect(await db.select().from(publications)).toEqual(all);
  expect(await db.select().from(tedHistorySearches)).toEqual(beforeSearches);
});

it('persists active DPS review without events and invalidates it when history changes', async () => {
  const id = '00000000-0000-4000-8000-000000000004';
  const result = notice(id, '990007', 'can-standard', '2027-01-03Z');
  await saveTender(db, result);
  const eventsBefore = await db.select().from(tenderEvents);
  const all = (await db.select().from(publications)).map((row) => row.data);
  const fetch = async (ids: string[]) => all.filter((item) => item.procedureId !== null && ids.includes(item.procedureId));
  const xml = async (item: Tender): Promise<StatusXml> => item.procedureId === id
    ? { lots: [{ id: 'LOT-0001', deadlines: [], applicationDeadlines: [], dps: 'yes' }],
      results: [{ lotId: 'LOT-0001', outcome: 'selec-w', dpsTerminated: false }] }
    : noDpsXml();
  const first = await backfillTedHistory(db, fetch, xml, noWait);
  expect(first.activeDps).toBe(1);
  const [stored] = await db.select().from(tedHistorySearches).where(eq(tedHistorySearches.procedureId, id));
  expect(stored).toMatchObject({ dpsChecked: true, reviewReason: 'aktivt DPS, ansökningsfrist saknas' });
  expect((await backfillTedHistory(db, fetch, xml, noWait)).inserted).toBe(0);
  expect(await db.select().from(tenderEvents)).toEqual(eventsBefore);
  const statuses = await readTenderStatuses(db, new Date('2027-01-10T12:00:00Z'), xml, noWait);
  expect(statuses.find((item) => item.procedureId === id)?.assessment).toEqual({
    status: 'review', reason: 'aktivt DPS, ansökningsfrist saknas',
  });
  await saveTender(db, notice(id, '990008', 'can-standard', '2027-01-04Z'));
  const stale = await readTenderStatuses(db, new Date('2027-01-10T12:00:00Z'), xml, noWait);
  expect(stale.find((item) => item.procedureId === id)?.assessment.reason)
    .toBe('fullständig sökning efter konkurrensannons saknas');
});
