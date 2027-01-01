import { afterAll, expect, it } from 'vitest';
import type { Tender } from '../tender.ts';
import { createDatabase } from './client.ts';
import { saveTender } from './repository.ts';
import { publications, tenderEvents, tenders } from './schema.ts';
import { readTenderStatuses } from './tender-status.ts';
import { parseTestDatabaseUrl } from './test-database-url.ts';

const database = parseTestDatabaseUrl(process.env.DATABASE_URL);
const { db, close } = createDatabase(database.url);
afterAll(async () => close());

function notice(number: string, noticeType: string, publicationDate: string): Tender {
  return {
    source: 'ted', procedureId: 'status-integration', publicationNumber: `${number}-2027`,
    publicationDate, noticeId: null, noticeVersion: null, previousNoticeReference: null, changeReason: null,
    formType: null, noticeType, title: null, buyerNames: null, buyerCountries: ['SWE'], cpvCodes: ['72000000'],
    deadlineDates: null, deadlineTimes: null, applicationDeadlineDates: null, applicationDeadlineTimes: null,
    noticeLinks: null,
  };
}

it('derives one status from all saved publications without changing the database', async () => {
  await saveTender(db, notice('990001', 'cn-standard', '2027-01-01Z'));
  await saveTender(db, notice('990002', 'can-standard', '2027-01-02Z'));
  const before = {
    tenders: await db.select().from(tenders),
    publications: await db.select().from(publications),
    events: await db.select().from(tenderEvents),
  };
  const result = await readTenderStatuses(db, new Date('2027-01-10T12:00:00Z'), async (tender) =>
    tender.noticeType === 'cn-standard'
      ? {
        descriptions: ['Beskrivning av konkurrensen'],
        lots: [
          { id: 'LOT-0001', deadlines: [{ date: '2027-01-20Z', time: '12:00:00Z' }] },
          { id: 'LOT-0002', deadlines: [{ date: '2027-01-20Z', time: '12:00:00Z' }] },
        ],
        results: [],
      }
      : { descriptions: ['Beskrivning av resultatet'], lots: [], results: [{ lotId: 'LOT-0001', outcome: 'selec-w' }] },
  async () => {});
  expect(result).toHaveLength(1);
  expect(result[0]).toMatchObject({
    procedureId: 'status-integration',
    publicationNumber: '990002-2027',
    assessment: { status: 'open', nextDeadline: { instant: '2027-01-20T12:00:00.000Z' } },
    currentData: { publicationNumber: '990002-2027' },
    descriptions: ['Beskrivning av konkurrensen'],
  });
  expect(await db.select().from(tenders)).toEqual(before.tenders);
  expect(await db.select().from(publications)).toEqual(before.publications);
  expect(await db.select().from(tenderEvents)).toEqual(before.events);
});
