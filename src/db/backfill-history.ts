import { asc, eq, inArray } from 'drizzle-orm';
import { setTimeout as sleep } from 'node:timers/promises';
import { fetchTedProcedureHistory, isSearchableTedProcedureId } from '../ted/adapter.ts';
import { fetchStatusXml } from '../ted/status-fetch.ts';
import { activeDpsReviewReason, assessDpsWithoutCompetition, type StatusPublication } from '../tender-status.ts';
import type { Tender } from '../tender.ts';
import type { Database } from './client.ts';
import { importHistoricalPublications } from './repository.ts';
import { publications, tedHistorySearches, tenders } from './schema.ts';

interface Candidate {
  id: string;
  procedureId: string | null;
  history: Tender[];
}

export interface HistoryBackfillSummary {
  searched: number;
  skipped: number;
  inserted: number;
  competitionFound: number;
  competitionNotFound: number;
  competitionUnknown: number;
  activeDps: number;
  dpsUncertain: number;
}

function isCompetition(notice: Tender): boolean {
  return notice.noticeType === 'cn-standard' || notice.noticeType === 'cn-social';
}

function isResult(notice: Tender): boolean {
  return notice.noticeType === 'can-standard' || notice.noticeType === 'can-social';
}

export async function backfillTedHistory(
  db: Database,
  fetchHistory: typeof fetchTedProcedureHistory = fetchTedProcedureHistory,
  fetchXml: typeof fetchStatusXml = fetchStatusXml,
  wait: (milliseconds: number) => Promise<void> = sleep,
): Promise<HistoryBackfillSummary> {
  const rows = await db.select({
    id: tenders.id,
    procedureId: tenders.procedureId,
    data: publications.data,
  }).from(tenders).innerJoin(publications, eq(tenders.id, publications.tenderId))
    .where(eq(tenders.source, 'ted'));
  const groups = new Map<string, Candidate>();
  for (const row of rows) {
    const candidate = groups.get(row.id) ?? { id: row.id, procedureId: row.procedureId, history: [] };
    candidate.history.push(row.data);
    groups.set(row.id, candidate);
  }
  const candidates = [...groups.values()].filter((group) =>
    group.history.some(isResult) && !group.history.some(isCompetition));
  const searchable = candidates.filter((group): group is Candidate & { procedureId: string } =>
    group.procedureId !== null && isSearchableTedProcedureId(group.procedureId));
  const procedureIds = searchable.map((group) => group.procedureId.toLowerCase());
  if (new Set(procedureIds).size !== procedureIds.length) {
    throw new Error('Flera upphandlingar har samma TED-proceduridentitet.');
  }
  const fetched = await fetchHistory(procedureIds);
  const fetchedNumbers = new Set<string>();
  const byProcedure = new Map(procedureIds.map((id) => [id, [] as Tender[]]));
  for (const notice of fetched) {
    const list = notice.procedureId === null ? undefined : byProcedure.get(notice.procedureId.toLowerCase());
    if (!list || notice.source !== 'ted' || fetchedNumbers.has(notice.publicationNumber)) {
      throw new Error(`Oväntad eller upprepad TED-publikation: ${notice.publicationNumber}.`);
    }
    fetchedNumbers.add(notice.publicationNumber);
    list.push(notice);
  }
  for (const group of searchable) {
    const notices = byProcedure.get(group.procedureId.toLowerCase()) ?? [];
    for (const saved of group.history) {
      const notice = notices.find((item) => item.publicationNumber === saved.publicationNumber);
      if (!notice
        || (saved.noticeId !== null && notice.noticeId !== null && saved.noticeId !== notice.noticeId)
        || (saved.noticeVersion !== null && notice.noticeVersion !== null && saved.noticeVersion !== notice.noticeVersion)) {
        throw new Error(`Sparad publikation ${saved.publicationNumber} saknas eller har motstridig identitet i TED.`);
      }
    }
  }

  const dpsAssessments = new Map<string, ReturnType<typeof assessDpsWithoutCompetition>>();
  let fetchedXml = 0;
  for (const group of searchable) {
    const notices = byProcedure.get(group.procedureId.toLowerCase());
    if (!notices) throw new Error('Sökresultatet för proceduren saknas.');
    if (notices.some(isCompetition) || notices.some((notice) => notice.noticeType === null)) continue;
    const history: StatusPublication[] = [];
    for (const notice of notices.filter(isResult)) {
      if (fetchedXml) await wait(1000);
      history.push({ tender: notice, xml: await fetchXml(notice) });
      fetchedXml += 1;
    }
    dpsAssessments.set(group.id, assessDpsWithoutCompetition(history));
  }

  const summary: HistoryBackfillSummary = {
    searched: searchable.length,
    skipped: candidates.length - searchable.length,
    inserted: 0,
    competitionFound: 0,
    competitionNotFound: 0,
    competitionUnknown: 0,
    activeDps: 0,
    dpsUncertain: 0,
  };
  if (!searchable.length) return summary;
  return db.transaction(async (tx) => {
    const ids = searchable.map((group) => group.id);
    const locked = await tx.select().from(tenders).where(inArray(tenders.id, ids))
      .orderBy(asc(tenders.id)).for('update');
    const savedPublications = await tx.select().from(publications).where(inArray(publications.tenderId, ids))
      .orderBy(asc(publications.id)).for('update');
    if (locked.length !== ids.length) throw new Error('Upphandlingarna ändrades under historiksökningen.');
    for (const group of searchable) {
      const current = locked.find((row) => row.id === group.id);
      const currentNumbers = savedPublications.filter((row) => row.tenderId === group.id)
        .map((row) => row.publicationNumber).sort();
      const initialNumbers = group.history.map((item) => item.publicationNumber).sort();
      if (!current || current.procedureId?.toLowerCase() !== group.procedureId.toLowerCase()
        || JSON.stringify(currentNumbers) !== JSON.stringify(initialNumbers)) {
        throw new Error('Upphandlingshistoriken ändrades under sökningen; kör igen.');
      }
      const notices = byProcedure.get(group.procedureId.toLowerCase());
      if (!notices) throw new Error('Sökresultatet för proceduren saknas.');
      summary.inserted += await importHistoricalPublications(tx, group.id, notices);
      const reason: typeof tedHistorySearches.$inferInsert.reason = notices.some(isCompetition) ? 'competition-found'
        : notices.some((notice) => notice.noticeType === null) ? 'competition-unknown'
          : 'competition-not-found';
      if (reason === 'competition-found') summary.competitionFound += 1;
      else if (reason === 'competition-not-found') summary.competitionNotFound += 1;
      else summary.competitionUnknown += 1;
      const dps = dpsAssessments.get(group.id);
      if (dps === 'active') summary.activeDps += 1;
      if (dps === 'uncertain') summary.dpsUncertain += 1;
      const data = {
        tenderId: group.id,
        procedureId: group.procedureId,
        publicationNumbers: notices.map((notice) => notice.publicationNumber).sort(),
        reason,
        reviewReason: dps === 'active' ? activeDpsReviewReason : null,
        dpsChecked: dps === 'active' || dps === 'none',
        searchedAt: new Date(),
      };
      await tx.insert(tedHistorySearches).values(data).onConflictDoUpdate({
        target: tedHistorySearches.tenderId,
        set: data,
      });
    }
    return summary;
  });
}
