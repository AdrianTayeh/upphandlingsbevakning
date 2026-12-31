import { and, eq } from 'drizzle-orm';
import type { Database } from './client.ts';
import { publications, tenders } from './schema.ts';
import type { Tender } from '../tender.ts';

export type SaveTenderResult =
  | { status: 'inserted'; tenderId: string; publicationId: string }
  | { status: 'duplicate'; tenderId: string }
  | { status: 'reference-linked'; tenderId: string; publicationId: string }
  | { status: 'reference-unresolved'; tenderId: string; publicationId: string }
  | { status: 'reference-conflict'; tenderId: string; publicationId: string };

function parseNoticeReference(reference: string | null): { noticeId: string; noticeVersion: number } | null {
  if (!reference) return null;
  const match = /^(.+)-([0-9]+)$/.exec(reference);
  if (!match?.[1]) return null;
  const noticeVersion = Number(match[2]);
  return noticeVersion > 0 ? { noticeId: match[1], noticeVersion } : null;
}

async function addPublication(
  db: Pick<Database, 'select' | 'insert'>,
  tenderId: string,
  tender: Tender,
): Promise<{ publicationId: string; inserted: boolean } | null> {
  const existing = await db.select({ id: publications.id })
    .from(publications)
    .where(and(
      eq(publications.source, tender.source),
      eq(publications.publicationNumber, tender.publicationNumber),
    ))
    .limit(1);
  if (existing[0]) return { publicationId: existing[0].id, inserted: false };

  const inserted = await db.insert(publications).values({
    tenderId,
    source: tender.source,
    publicationNumber: tender.publicationNumber,
    noticeId: tender.noticeId,
    noticeVersion: tender.noticeVersion,
    data: tender,
  }).onConflictDoNothing().returning({ id: publications.id });

  const row = inserted[0];
  return row ? { publicationId: row.id, inserted: true } : null;
}

export async function saveTender(db: Database, tender: Tender): Promise<SaveTenderResult> {
  return db.transaction(async (tx) => {
    if (tender.procedureId !== null) {
      let found = await tx.select()
        .from(tenders)
        .where(and(
          eq(tenders.source, tender.source),
          eq(tenders.procedureId, tender.procedureId),
        ))
        .limit(1);

      if (!found[0]) {
        const inserted = await tx.insert(tenders).values({
          source: tender.source,
          procedureId: tender.procedureId,
          missingProcedureId: false,
          currentPublicationNumber: tender.publicationNumber,
          currentPublicationDate: tender.publicationDate,
          status: 'unknown',
          previousDeadlineDates: tender.deadlineDates,
          previousDeadlineTimes: tender.deadlineTimes,
        }).onConflictDoNothing().returning();
        found = inserted.length ? inserted : await tx.select()
          .from(tenders)
          .where(and(
            eq(tenders.source, tender.source),
            eq(tenders.procedureId, tender.procedureId),
          ))
          .limit(1);
      }

      const tenderRow = found[0];
      if (!tenderRow) throw new Error('Tendern kunde inte identifieras under transaktionen.');
      const publication = await addPublication(tx, tenderRow.id, tender);
      if (!publication) {
        const existing = await tx.select({ id: tenders.id })
          .from(tenders)
          .where(eq(tenders.id, tenderRow.id))
          .limit(1);
        return { status: 'duplicate', tenderId: existing[0]?.id ?? tenderRow.id };
      }
      if (!publication.inserted) return { status: 'duplicate', tenderId: tenderRow.id };
      return { status: 'inserted', tenderId: tenderRow.id, publicationId: publication.publicationId };
    }

    const existingPublication = await tx.select({ id: publications.id, tenderId: publications.tenderId })
      .from(publications)
      .where(and(
        eq(publications.source, tender.source),
        eq(publications.publicationNumber, tender.publicationNumber),
      ))
      .limit(1);
    if (existingPublication[0]) {
      return { status: 'duplicate', tenderId: existingPublication[0].tenderId };
    }

    let fallbackTenderId: string | null = null;
    let referenceStatus: 'none' | 'linked' | 'unresolved' | 'conflict' = 'none';
    const parsedReference = parseNoticeReference(tender.previousNoticeReference);

    if (parsedReference) {
      const matches = await tx.select({ tenderId: publications.tenderId })
        .from(publications)
        .where(and(
          eq(publications.source, tender.source),
          eq(publications.noticeId, parsedReference.noticeId),
          eq(publications.noticeVersion, parsedReference.noticeVersion),
        ))
        .limit(2);
      const uniqueIds = [...new Set(matches.map((match) => match.tenderId))];
      if (uniqueIds.length === 1) {
        fallbackTenderId = uniqueIds[0] ?? null;
        referenceStatus = 'linked';
      } else if (uniqueIds.length > 1) {
        referenceStatus = 'conflict';
      } else {
        referenceStatus = 'unresolved';
      }
    } else if (tender.previousNoticeReference) {
      const matches = await tx.select({ tenderId: publications.tenderId })
        .from(publications)
        .where(and(
          eq(publications.source, tender.source),
          eq(publications.publicationNumber, tender.previousNoticeReference),
        ))
        .limit(2);
      const uniqueIds = [...new Set(matches.map((match) => match.tenderId))];
      if (uniqueIds.length === 1) {
        fallbackTenderId = uniqueIds[0] ?? null;
        referenceStatus = 'linked';
      } else if (uniqueIds.length > 1) {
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
        status: 'unknown',
        previousDeadlineDates: tender.deadlineDates,
        previousDeadlineTimes: tender.deadlineTimes,
      }).onConflictDoNothing().returning({ id: tenders.id });
      if (fallback[0]) fallbackTenderId = fallback[0].id;
      else {
        const existingFallback = await tx.select({ id: tenders.id })
          .from(tenders)
          .where(and(
            eq(tenders.source, tender.source),
            eq(tenders.currentPublicationNumber, tender.publicationNumber),
          ))
          .limit(1);
        fallbackTenderId = existingFallback[0]?.id ?? null;
      }
    }
    if (!fallbackTenderId) throw new Error('Reservidentiteten kunde inte skapas.');

    const publication = await addPublication(tx, fallbackTenderId, tender);
    if (!publication) throw new Error('Publikationstypen kunde inte identifieras.');

    if (referenceStatus === 'linked') {
      return { status: 'reference-linked', tenderId: fallbackTenderId, publicationId: publication.publicationId };
    }
    if (referenceStatus === 'conflict') {
      return { status: 'reference-conflict', tenderId: fallbackTenderId, publicationId: publication.publicationId };
    }
    if (referenceStatus === 'unresolved') {
      return { status: 'reference-unresolved', tenderId: fallbackTenderId, publicationId: publication.publicationId };
    }
    return publication.inserted
      ? { status: 'inserted', tenderId: fallbackTenderId, publicationId: publication.publicationId }
      : { status: 'duplicate', tenderId: fallbackTenderId };
  });
}
