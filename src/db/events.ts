import { eq } from 'drizzle-orm';
import { incompleteTenderFields, type Tender } from '../tender.ts';
import type { Database } from './client.ts';
import type { SaveTenderResult } from './repository.ts';
import { tenderEvents, tenders } from './schema.ts';

export type TenderEventKind = 'new_tender' | 'deadline_changed' | 'manual_review';

export interface TenderEventPayload {
  notice: Tender;
  currentTender: Tender | null;
  result: SaveTenderResult;
}

export function isNewTender(result: SaveTenderResult): boolean {
  return result.status === 'inserted'
    || result.status === 'reference-unresolved'
    || result.status === 'reference-conflict'
    || (result.status === 'reference-linked' && result.publicationStatus === 'inserted');
}

export function changedDeadlines(result: SaveTenderResult): boolean {
  return (result.status === 'updated' || result.status === 'reference-linked')
    && result.deadlineChanged;
}

export async function recordTenderEvents(
  db: Pick<Database, 'select' | 'insert'>,
  notice: Tender,
  result: SaveTenderResult,
): Promise<void> {
  if (result.status === 'duplicate') return;

  const reviewReasons = new Set<string>('manualReview' in result ? result.manualReview : []);
  if (notice.procedureId === null) reviewReasons.add('missing-procedure-id');
  for (const field of incompleteTenderFields(notice)) reviewReasons.add(`missing-${field}`);
  if (result.status === 'reference-unresolved' || result.status === 'reference-conflict'
    || result.status === 'identity-conflict') reviewReasons.add(result.status);

  const kinds: { kind: TenderEventKind; reviewReason: string }[] = [];
  if (isNewTender(result)) kinds.push({ kind: 'new_tender', reviewReason: '' });
  if (changedDeadlines(result)) {
    if (!('deadlineChange' in result) || !result.deadlineChange) {
      throw new Error(`Friständringen för ${notice.publicationNumber} saknar tidigare och nya frister.`);
    }
    kinds.push({ kind: 'deadline_changed', reviewReason: '' });
  }
  for (const reviewReason of reviewReasons) kinds.push({ kind: 'manual_review', reviewReason });
  if (!kinds.length) return;

  let currentTender: Tender | null = null;
  if ('tenderId' in result) {
    const rows = await db.select({ currentData: tenders.currentData })
      .from(tenders).where(eq(tenders.id, result.tenderId)).limit(1);
    if (!rows[0]) throw new Error(`Upphandlingen för ${notice.publicationNumber} saknas vid händelselagring.`);
    currentTender = rows[0].currentData;
  }
  const payload: TenderEventPayload = { notice, currentTender, result };
  await db.insert(tenderEvents).values(kinds.map(({ kind, reviewReason }) => ({
    source: notice.source,
    publicationNumber: notice.publicationNumber,
    kind,
    reviewReason,
    payload,
  }))).onConflictDoNothing({
    target: [tenderEvents.source, tenderEvents.publicationNumber, tenderEvents.kind, tenderEvents.reviewReason],
  });
}
