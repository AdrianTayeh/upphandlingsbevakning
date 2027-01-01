import { and, eq, isNull } from 'drizzle-orm';
import type { Database } from './client.ts';
import { publications, tenders } from './schema.ts';
import { recordTenderEvents } from './events.ts';
import type { Tender } from '../tender.ts';
import {
  comparePublicationOrder,
  getPublicationReviewReasons,
  mergePublicationState,
  type ManualReviewReason,
} from './publication-state.ts';

export interface DeadlineChange {
  previousDates: string[] | null;
  previousTimes: string[] | null;
  currentDates: string[] | null;
  currentTimes: string[] | null;
}

export type SaveTenderResult =
  | { status: 'inserted'; tenderId: string; publicationId: string; manualReview: ManualReviewReason[] }
  | { status: 'duplicate'; tenderId: string }
  | {
    status: 'reference-linked';
    tenderId: string;
    publicationId: string;
    manualReview: ManualReviewReason[];
    publicationStatus: 'inserted' | 'updated' | 'older-publication' | 'manual-review';
    deadlineChanged: boolean;
    deadlineChange?: DeadlineChange;
  }
  | { status: 'reference-unresolved'; tenderId: string; publicationId: string; manualReview: ManualReviewReason[] }
  | { status: 'reference-conflict'; tenderId: string; publicationId: string; manualReview: ManualReviewReason[] }
  | {
    status: 'updated' | 'older-publication' | 'manual-review';
    tenderId: string;
    publicationId: string;
    manualReview: ManualReviewReason[];
    deadlineChanged: boolean;
    deadlineChange?: DeadlineChange;
  }
  | { status: 'identity-conflict'; publicationNumber: string; reason: string };

type ExistingTenderResult =
  | Extract<SaveTenderResult, { status: 'updated' | 'older-publication' | 'manual-review' }>
  | Extract<SaveTenderResult, { status: 'duplicate' }>;

class IdentityConflict extends Error {}

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
export interface SaveTenderOptions {
  requireExistingIdentity?: boolean;
}

export async function importHistoricalPublications(
  tx: Transaction,
  tenderId: string,
  notices: Tender[],
): Promise<number> {
  let current = await lockTender(tx, tenderId);
  if (!current || current.source !== 'ted' || current.procedureId === null) {
    throw new Error('Upphandlingen saknar en säker TED-proceduridentitet.');
  }
  const procedureId = current.procedureId.toLowerCase();
  const ordered = [...notices].sort((a, b) => {
    const { order } = comparePublicationOrder(a, b);
    return order === 'newer' ? -1 : order === 'older' ? 1 : 0;
  });
  let inserted = 0;
  for (const notice of ordered) {
    if (notice.source !== 'ted' || notice.procedureId?.toLowerCase() !== procedureId) {
      throw new Error(`Fel proceduridentitet för ${notice.publicationNumber}.`);
    }
    const result = await addPublication(tx, tenderId, notice);
    if (!result.inserted) continue;
    inserted += 1;
    if (comparePublicationOrder({
      publicationDate: current.currentPublicationDate,
      publicationNumber: current.currentPublicationNumber,
    }, notice).order !== 'newer') continue;
    const merged = mergePublicationState(current.currentData, {
      dates: current.previousDeadlineDates,
      times: current.previousDeadlineTimes,
    }, notice);
    const updated = await tx.update(tenders).set({
      currentPublicationNumber: notice.publicationNumber,
      currentPublicationDate: notice.publicationDate,
      currentData: merged.data,
    }).where(eq(tenders.id, tenderId)).returning();
    current = updated[0];
    if (!current) throw new Error('Upphandlingen försvann under historikimporten.');
  }
  return inserted;
}

class UnlinkedCorrection extends Error {}

function parseNoticeReference(reference: string): { noticeId: string; noticeVersion: number } | null {
  const match = /^([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})-([0-9]+)$/i.exec(reference);
  if (!match?.[1] || !match[2]) return null;
  const noticeVersion = Number(match[2]);
  return Number.isSafeInteger(noticeVersion) && noticeVersion > 0
    ? { noticeId: match[1], noticeVersion }
    : null;
}

function isPostgresUniqueViolation(error: unknown): boolean {
  return typeof error === 'object'
    && error !== null
    && 'code' in error
    && error.code === '23505';
}

async function findPublicationByNumber(
  db: Pick<Database, 'select'>,
  source: string,
  publicationNumber: string,
): Promise<{ id: string; tenderId: string; publicationNumber: string } | undefined> {
  const rows = await db.select({
    id: publications.id,
    tenderId: publications.tenderId,
    publicationNumber: publications.publicationNumber,
  })
    .from(publications)
    .where(and(
      eq(publications.source, source),
      eq(publications.publicationNumber, publicationNumber),
    ))
    .limit(1);
  return rows[0];
}

async function findReferenceTenderIds(
  db: Pick<Database, 'select'>,
  source: string,
  reference: string,
): Promise<string[]> {
  const publication = await findPublicationByNumber(db, source, reference);
  if (publication) return [publication.tenderId];

  const parsed = parseNoticeReference(reference);
  if (!parsed) return [];
  const matches = await db.select({ tenderId: publications.tenderId })
    .from(publications)
    .where(and(
      eq(publications.source, source),
      eq(publications.noticeId, parsed.noticeId),
      eq(publications.noticeVersion, parsed.noticeVersion),
    ))
    .limit(2);
  return [...new Set(matches.map((match) => match.tenderId))];
}

async function addPublication(
  db: Pick<Database, 'select' | 'insert'>,
  tenderId: string,
  tender: Tender,
): Promise<{ publicationId: string; inserted: boolean }> {
  const inserted = await db.insert(publications).values({
    tenderId,
    source: tender.source,
    publicationNumber: tender.publicationNumber,
    noticeId: tender.noticeId,
    noticeVersion: tender.noticeVersion,
    data: tender,
  }).onConflictDoNothing().returning({ id: publications.id });

  const row = inserted[0];
  if (row) return { publicationId: row.id, inserted: true };

  const conflicts = new Map<string, { id: string; tenderId: string; publicationNumber: string }>();
  const byNumber = await findPublicationByNumber(db, tender.source, tender.publicationNumber);
  if (byNumber) conflicts.set(byNumber.id, byNumber);

  if (tender.noticeId !== null && tender.noticeVersion !== null) {
    const byNotice = await db.select({
      id: publications.id,
      tenderId: publications.tenderId,
      publicationNumber: publications.publicationNumber,
    })
      .from(publications)
      .where(and(
        eq(publications.source, tender.source),
        eq(publications.noticeId, tender.noticeId),
        eq(publications.noticeVersion, tender.noticeVersion),
      ))
      .limit(2);
    for (const publication of byNotice) conflicts.set(publication.id, publication);
  }

  const existing = [...conflicts.values()];
  if (
    existing.length === 1
    && existing[0]?.tenderId === tenderId
    && existing[0].publicationNumber === tender.publicationNumber
  ) {
    return { publicationId: existing[0].id, inserted: false };
  }
  if (existing.length > 0) {
    throw new IdentityConflict(
      `Publikationen ${tender.publicationNumber} kolliderar med en annan publikationsidentitet eller tender.`,
    );
  }

  throw new Error(`Unikhetskonflikt för ${tender.publicationNumber} saknade en motsvarande publikation.`);
}

async function lockTender(tx: Transaction, tenderId: string) {
  const rows = await tx.select()
    .from(tenders)
    .where(eq(tenders.id, tenderId))
    .limit(1)
    .for('update');
  return rows[0];
}

async function updateExistingTender(
  tx: Transaction,
  tenderRow: NonNullable<Awaited<ReturnType<typeof lockTender>>>,
  tender: Tender,
): Promise<ExistingTenderResult> {
  const publication = await addPublication(tx, tenderRow.id, tender);
  if (!publication.inserted) return { status: 'duplicate', tenderId: tenderRow.id };

  const order = comparePublicationOrder(
    {
      publicationDate: tenderRow.currentPublicationDate,
      publicationNumber: tenderRow.currentPublicationNumber,
    },
    tender,
  );
  const manualReview = new Set(getPublicationReviewReasons(tender));
  if (order.sameDayFallback) manualReview.add('same-day-publication-number-fallback');

  if (order.order === 'older') {
    return {
      status: 'older-publication',
      tenderId: tenderRow.id,
      publicationId: publication.publicationId,
      manualReview: [...manualReview],
      deadlineChanged: false,
    };
  }
  if (order.order === 'same') {
    manualReview.add('same-day-publication-number-tie');
    return {
      status: 'manual-review',
      tenderId: tenderRow.id,
      publicationId: publication.publicationId,
      manualReview: [...manualReview],
      deadlineChanged: false,
    };
  }

  const merged = mergePublicationState(
    tenderRow.currentData ?? null,
    {
      dates: tenderRow.previousDeadlineDates,
      times: tenderRow.previousDeadlineTimes,
    },
    tender,
  );
  for (const reason of merged.manualReview) manualReview.add(reason);
  await tx.update(tenders)
    .set({
      currentPublicationNumber: tender.publicationNumber,
      currentPublicationDate: tender.publicationDate,
      currentData: merged.data,
      ...(merged.deadlineChanged
        ? {
          previousDeadlineDates: merged.previousDeadlineDates,
          previousDeadlineTimes: merged.previousDeadlineTimes,
          deadlineChangedAt: new Date(),
        }
        : {}),
    })
    .where(eq(tenders.id, tenderRow.id));

  return {
    status: 'updated',
    tenderId: tenderRow.id,
    publicationId: publication.publicationId,
    manualReview: [...manualReview],
    deadlineChanged: merged.deadlineChanged,
    ...(merged.deadlineChanged
      ? {
        deadlineChange: {
          previousDates: merged.previousDeadlineDates,
          previousTimes: merged.previousDeadlineTimes,
          currentDates: merged.data.deadlineDates,
          currentTimes: merged.data.deadlineTimes,
        },
      }
      : {}),
  };
}

async function ensureProcedureIdentity(
  tx: Parameters<Parameters<Database['transaction']>[0]>[0],
  tender: Tender,
  tenderId: string,
): Promise<void> {
  if (tender.procedureId === null) throw new Error('Procedur-ID saknas vid identitetskontroll.');
  const owners = await tx.select({
    id: tenders.id,
    procedureId: tenders.procedureId,
    missingProcedureId: tenders.missingProcedureId,
    currentData: tenders.currentData,
  })
    .from(tenders)
    .where(eq(tenders.id, tenderId))
    .limit(1)
    .for('update');
  const owner = owners[0];
  if (!owner) throw new Error('Publikationen refererar till en saknad tender.');
  if (owner.procedureId === tender.procedureId) return;
  if (owner.procedureId !== null || !owner.missingProcedureId) {
    throw new IdentityConflict(
      `Publikationen ${tender.publicationNumber} ägs redan av en annan proceduridentitet.`,
    );
  }

  const procedureOwners = await tx.select({ id: tenders.id })
    .from(tenders)
    .where(and(
      eq(tenders.source, tender.source),
      eq(tenders.procedureId, tender.procedureId),
    ))
    .limit(1);
  if (procedureOwners[0]) {
    throw new IdentityConflict(
      `Procedur-ID ${tender.procedureId} ägs redan av en annan tender; reservposten uppgraderas inte.`,
    );
  }

  const promoted = await tx.update(tenders)
    .set({
      procedureId: tender.procedureId,
      missingProcedureId: false,
      currentData: owner.currentData
        ? { ...owner.currentData, procedureId: tender.procedureId }
        : null,
    })
    .where(and(eq(tenders.id, owner.id), isNull(tenders.procedureId)))
    .returning({ id: tenders.id });
  if (promoted[0]) return;

  const currentOwner = await tx.select({ procedureId: tenders.procedureId })
    .from(tenders)
    .where(eq(tenders.id, owner.id))
    .limit(1);
  if (currentOwner[0]?.procedureId === tender.procedureId) return;
  throw new IdentityConflict(
    `Reservposten för ${tender.publicationNumber} kunde inte säkert uppgraderas.`,
  );
}

async function existingPublicationResult(
  tx: Parameters<Parameters<Database['transaction']>[0]>[0],
  tender: Tender,
  existing: { id: string; tenderId: string },
): Promise<SaveTenderResult> {
  if (tender.procedureId !== null) await ensureProcedureIdentity(tx, tender, existing.tenderId);
  return { status: 'duplicate', tenderId: existing.tenderId };
}

async function saveTenderData(db: Database, tender: Tender): Promise<SaveTenderResult> {
  try {
    return await db.transaction(async (tx) => {
      const byNumber = await findPublicationByNumber(tx, tender.source, tender.publicationNumber);
      if (byNumber) return existingPublicationResult(tx, tender, byNumber);

      if (tender.procedureId !== null) {
        if (tender.previousNoticeReference) {
          const referencedIds = await findReferenceTenderIds(tx, tender.source, tender.previousNoticeReference);
          if (referencedIds.length > 1) {
            throw new IdentityConflict(`Referensen för ${tender.publicationNumber} är inte entydig.`);
          }
          const referencedId = referencedIds[0];
          if (referencedId) {
            await ensureProcedureIdentity(tx, tender, referencedId);
            const referencedTender = await lockTender(tx, referencedId);
            if (!referencedTender) throw new Error('Tender för referensen saknas efter låsning.');
            const result = await updateExistingTender(tx, referencedTender, tender);
            if (result.status === 'duplicate') return result;
            return {
              status: 'reference-linked',
              tenderId: result.tenderId,
              publicationId: result.publicationId,
              manualReview: result.manualReview,
              publicationStatus: result.status,
              deadlineChanged: result.deadlineChanged,
              ...(result.deadlineChange ? { deadlineChange: result.deadlineChange } : {}),
            };
          }
        }
        let found = await tx.select()
          .from(tenders)
          .where(and(
            eq(tenders.source, tender.source),
            eq(tenders.procedureId, tender.procedureId),
          ))
          .limit(1);

        let created = false;
        if (!found[0]) {
          const inserted = await tx.insert(tenders).values({
            source: tender.source,
            procedureId: tender.procedureId,
            missingProcedureId: false,
            currentPublicationNumber: tender.publicationNumber,
            currentPublicationDate: tender.publicationDate,
            currentData: tender,
            status: 'unknown',
            previousDeadlineDates: null,
            previousDeadlineTimes: null,
          }).onConflictDoNothing().returning();
          created = inserted.length > 0;
          found = inserted.length ? inserted : await tx.select()
            .from(tenders)
            .where(and(
              eq(tenders.source, tender.source),
              eq(tenders.procedureId, tender.procedureId),
            ))
            .limit(1);
        }

        const foundTender = found[0];
        if (!foundTender) {
          throw new IdentityConflict(
            `Procedur-ID ${tender.procedureId} eller publikationsnummer ${tender.publicationNumber} kolliderar med en annan tender.`,
          );
        }
        const tenderRow = await lockTender(tx, foundTender.id);
        if (!tenderRow) throw new Error('Tender för procedur-ID saknas efter låsning.');
        if (created) {
          const publication = await addPublication(tx, tenderRow.id, tender);
          if (!publication.inserted) return { status: 'duplicate', tenderId: tenderRow.id };
          return {
            status: 'inserted',
            tenderId: tenderRow.id,
            publicationId: publication.publicationId,
            manualReview: getPublicationReviewReasons(tender),
          };
        }
        return updateExistingTender(tx, tenderRow, tender);
      }

      let fallbackTenderId: string | null = null;
      let createdFallback = false;
      let referenceStatus: 'none' | 'linked' | 'unresolved' | 'conflict' = 'none';

      if (tender.previousNoticeReference) {
        const referencedTenderIds = await findReferenceTenderIds(
          tx,
          tender.source,
          tender.previousNoticeReference,
        );
        if (referencedTenderIds.length === 1) {
          fallbackTenderId = referencedTenderIds[0] ?? null;
          referenceStatus = 'linked';
        } else if (referencedTenderIds.length > 1) {
          referenceStatus = 'conflict';
        } else {
          referenceStatus = 'unresolved';
        }
      }

      if (!fallbackTenderId) {
        const fallback = await tx.insert(tenders).values({
          source: tender.source,
          procedureId: null,
          missingProcedureId: true,
          currentPublicationNumber: tender.publicationNumber,
          currentPublicationDate: tender.publicationDate,
          currentData: tender,
          status: 'unknown',
          previousDeadlineDates: null,
          previousDeadlineTimes: null,
        }).onConflictDoNothing().returning({ id: tenders.id });
        if (fallback[0]) {
          fallbackTenderId = fallback[0].id;
          createdFallback = true;
        }
        else {
          const existingFallback = await tx.select({
            id: tenders.id,
            procedureId: tenders.procedureId,
            missingProcedureId: tenders.missingProcedureId,
          })
            .from(tenders)
            .where(and(
              eq(tenders.source, tender.source),
              eq(tenders.currentPublicationNumber, tender.publicationNumber),
            ))
            .limit(1);
          const existing = existingFallback[0];
          if (!existing || existing.procedureId !== null || !existing.missingProcedureId) {
            throw new IdentityConflict(
              `Publikationsnummer ${tender.publicationNumber} används redan av en annan tender.`,
            );
          }
          fallbackTenderId = existing.id;
        }
      }
      if (!fallbackTenderId) throw new Error('Reservidentiteten kunde inte skapas.');

      const tenderRow = await lockTender(tx, fallbackTenderId);
      if (!tenderRow) throw new Error('Tender för reservidentitet saknas efter låsning.');

      if (createdFallback) {
        const publication = await addPublication(tx, fallbackTenderId, tender);
        if (!publication.inserted) return { status: 'duplicate', tenderId: fallbackTenderId };
        const result = {
          tenderId: fallbackTenderId,
          publicationId: publication.publicationId,
          manualReview: getPublicationReviewReasons(tender),
        };
        if (referenceStatus === 'linked') {
          return {
            status: 'reference-linked',
            ...result,
            publicationStatus: 'inserted',
            deadlineChanged: false,
          };
        }
        if (referenceStatus === 'conflict') return { status: 'reference-conflict', ...result };
        if (referenceStatus === 'unresolved') return { status: 'reference-unresolved', ...result };
        return { status: 'inserted', ...result };
      }
      const result = await updateExistingTender(tx, tenderRow, tender);
      if (referenceStatus !== 'linked' || result.status === 'duplicate') return result;
      return {
        status: 'reference-linked',
        tenderId: result.tenderId,
        publicationId: result.publicationId,
        manualReview: result.manualReview,
        publicationStatus: result.status,
        deadlineChanged: result.deadlineChanged,
        ...(result.deadlineChange ? { deadlineChange: result.deadlineChange } : {}),
      };
    });
  } catch (error) {
    if (error instanceof IdentityConflict) {
      return {
        status: 'identity-conflict',
        publicationNumber: tender.publicationNumber,
        reason: error.message,
      };
    }
    if (isPostgresUniqueViolation(error)) {
      return {
        status: 'identity-conflict',
        publicationNumber: tender.publicationNumber,
        reason: 'En samtidig unikhetskonflikt gjorde identiteten osäker; transaktionen rullades tillbaka.',
      };
    }
    throw error;
  }
}

export async function saveTender(
  db: Database,
  tender: Tender,
  options: SaveTenderOptions = {},
): Promise<SaveTenderResult> {
  return db.transaction(async (tx) => {
    let result: SaveTenderResult;
    if (options.requireExistingIdentity) {
      try {
        result = await tx.transaction(async (candidate) => {
          const saved = await saveTenderData(candidate, tender);
          if (saved.status === 'inserted'
            || saved.status === 'reference-unresolved'
            || saved.status === 'reference-conflict') {
            throw new UnlinkedCorrection(
              `Rättelsen ${tender.publicationNumber} kunde inte säkert kopplas till en känd upphandling.`,
            );
          }
          return saved;
        });
      } catch (error) {
        if (!(error instanceof UnlinkedCorrection)) throw error;
        result = { status: 'identity-conflict', publicationNumber: tender.publicationNumber, reason: error.message };
      }
    } else {
      result = await saveTenderData(tx, tender);
    }
    await recordTenderEvents(tx, tender, result);
    return result;
  });
}
