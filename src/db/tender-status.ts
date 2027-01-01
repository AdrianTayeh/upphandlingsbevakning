import { eq } from 'drizzle-orm';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Tender } from '../tender.ts';
import { assessDpsWithoutCompetition, assessTenderStatus, type StatusAssessment, type StatusPublication } from '../tender-status.ts';
import { fetchStatusXml } from '../ted/status-fetch.ts';
import type { StatusXml } from '../ted/status-xml.ts';
import type { Database } from './client.ts';
import { publications, tedHistorySearches, tenders } from './schema.ts';
import { comparePublicationOrder } from './publication-state.ts';

export interface StoredTenderStatus {
  publicationNumber: string;
  procedureId: string | null;
  assessment: StatusAssessment;
  currentData: Tender | null;
  descriptions: string[];
}

export async function readTenderStatuses(
  db: Database,
  now: Date,
  fetchXml: (tender: Tender) => Promise<StatusXml> = fetchStatusXml,
  wait: (milliseconds: number) => Promise<void> = sleep,
  progress: (completed: number, total: number) => void = () => {},
): Promise<StoredTenderStatus[]> {
  const rows = await db.select({
    id: tenders.id,
    source: tenders.source,
    procedureId: tenders.procedureId,
    currentPublicationNumber: tenders.currentPublicationNumber,
    currentData: tenders.currentData,
    data: publications.data,
    search: tedHistorySearches,
  }).from(tenders).leftJoin(publications, eq(tenders.id, publications.tenderId))
    .leftJoin(tedHistorySearches, eq(tenders.id, tedHistorySearches.tenderId));
  const groups = new Map<string, {
    source: string;
    publicationNumber: string;
    procedureId: string | null;
    search: typeof tedHistorySearches.$inferSelect | null;
    currentData: Tender | null;
    history: StatusPublication[];
  }>();
  const total = rows.filter((row) => row.source === 'ted'
    && ['cn-standard', 'cn-social', 'can-standard', 'can-social'].includes(row.data?.noticeType ?? '')).length;
  let completed = 0;
  for (const row of rows) {
    const group = groups.get(row.id) ?? {
      source: row.source,
      publicationNumber: row.currentPublicationNumber,
      procedureId: row.procedureId,
      search: row.search,
      currentData: row.currentData,
      history: [],
    };
    groups.set(row.id, group);
    if (!row.data) continue;
    let xml: StatusXml | null = null;
    if (row.source === 'ted'
      && ['cn-standard', 'cn-social', 'can-standard', 'can-social'].includes(row.data.noticeType ?? '')) {
      if (completed) await wait(1000);
      xml = await fetchXml(row.data);
      completed += 1;
      progress(completed, total);
    }
    group.history.push({ tender: row.data, xml });
  }
  return [...groups.values()].map((group) => {
    const numbers = group.history.map(({ tender }) => tender.publicationNumber).sort();
    const noCompetitionFound = group.search?.reason === 'competition-not-found'
      && group.procedureId?.toLowerCase() === group.search.procedureId.toLowerCase()
      && JSON.stringify(numbers) === JSON.stringify([...group.search.publicationNumbers].sort());
    const currentDps = noCompetitionFound ? assessDpsWithoutCompetition(group.history) : null;
    const dpsReview = noCompetitionFound
      ? !group.search?.dpsChecked || currentDps === 'uncertain'
        || (currentDps === 'active') !== (group.search.reviewReason !== null)
        ? 'unchecked'
        : group.search.reviewReason ? 'active' : null
      : null;
    const competition = group.history.filter(({ tender, xml }) =>
      xml && (tender.noticeType === 'cn-standard' || tender.noticeType === 'cn-social'));
    const eligibleHistory = competition.length ? competition : group.history.filter(({ xml }) => xml !== null);
    const latest = eligibleHistory.reduce<StatusPublication | undefined>((previous, item) =>
      !previous || comparePublicationOrder(previous.tender, item.tender).order === 'newer' ? item : previous, undefined);
    return {
      publicationNumber: group.publicationNumber,
      procedureId: group.procedureId,
      currentData: group.currentData
        ?? group.history.find(({ tender }) => tender.publicationNumber === group.publicationNumber)?.tender ?? null,
      descriptions: latest?.xml?.descriptions ?? [],
      assessment: group.source === 'ted'
        ? assessTenderStatus(group.history, now, noCompetitionFound, dpsReview)
        : { status: 'review', reason: 'statusberäkning saknas för källan' },
    };
  });
}
