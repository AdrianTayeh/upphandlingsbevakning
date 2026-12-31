import { asc, eq } from 'drizzle-orm';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { fetchTedPublications } from '../ted/adapter.ts';
import type { Tender } from '../tender.ts';
import type { Database } from './client.ts';
import { publications, tenders } from './schema.ts';

const storedMetadataSchema = z.object({
  publicationNumber: z.string().regex(/^\d+-\d{4}$/),
  formType: z.string().nullable().optional(),
  noticeType: z.string().nullable().optional(),
  deadlineDates: z.array(z.string()).nullable().optional(),
  applicationDeadlineDates: z.array(z.string()).nullable().optional(),
  applicationDeadlineTimes: z.array(z.string()).nullable().optional(),
});

type MetadataField = 'formType' | 'noticeType' | 'applicationDeadlineDates' | 'applicationDeadlineTimes';
const metadataFields: MetadataField[] = [
  'formType',
  'noticeType',
  'applicationDeadlineDates',
  'applicationDeadlineTimes',
];

export interface BackfillSummary {
  updatedPublications: number;
  updatedTenders: number;
  conflicts: string[];
  types: { formType: string | null; noticeType: string | null; count: number; missingDeadline: number }[];
}

function enrich(
  existing: Tender,
  incoming: Tender,
  context: string,
  conflicts: string[],
): Tender | null {
  const parsed = storedMetadataSchema.parse(existing);
  const patch: Partial<Pick<Tender, MetadataField>> = {};
  for (const field of metadataFields) {
    const oldValue = parsed[field];
    const newValue = incoming[field];
    if (oldValue == null && newValue != null) {
      if (field === 'formType' || field === 'noticeType') {
        patch[field] = incoming[field];
      } else {
        patch[field] = incoming[field];
      }
    } else if (oldValue != null && newValue != null && !isDeepStrictEqual(oldValue, newValue)) {
      conflicts.push(`${context}: ${field}`);
    }
  }
  return Object.keys(patch).length ? { ...existing, ...patch } : null;
}

export async function backfillTedMetadata(
  db: Database,
  fetchPublications: typeof fetchTedPublications = fetchTedPublications,
): Promise<BackfillSummary> {
  const selected = await db.select({ publicationNumber: publications.publicationNumber })
    .from(publications).where(eq(publications.source, 'ted'));
  const selectedNumbers = new Set(selected.map((row) => row.publicationNumber));
  const notices = await fetchPublications([...selectedNumbers]);
  const byNumber = new Map(notices.map((notice) => [notice.publicationNumber, notice]));
  if (notices.length !== selectedNumbers.size || byNumber.size !== selectedNumbers.size
    || [...selectedNumbers].some((number) => !byNumber.has(number))) {
    throw new Error('TED-resultatet innehåller inte exakt de begärda publikationerna.');
  }

  return db.transaction(async (tx) => {
    const currentTenders = await tx.select().from(tenders)
      .where(eq(tenders.source, 'ted')).orderBy(asc(tenders.id)).for('update');
    const currentPublications = await tx.select().from(publications)
      .where(eq(publications.source, 'ted')).orderBy(asc(publications.id)).for('update');
    if (currentPublications.length !== selectedNumbers.size
      || currentPublications.some((row) => !selectedNumbers.has(row.publicationNumber))) {
      throw new Error('Publikationerna ändrades under hämtningen. Kör kompletteringen igen.');
    }

    const conflicts: string[] = [];
    let updatedPublications = 0;
    let updatedTenders = 0;
    const groups = new Map<string, BackfillSummary['types'][number]>();
    for (const row of currentPublications) {
      const notice = byNumber.get(row.publicationNumber);
      if (!notice) throw new Error(`TED-data saknas för ${row.publicationNumber}.`);
      if (storedMetadataSchema.parse(row.data).publicationNumber !== row.publicationNumber) {
        throw new Error(`Motstridigt publikationsnummer i sparad data för ${row.publicationNumber}.`);
      }
      const enriched = enrich(row.data, notice, `Publikation ${row.publicationNumber}`, conflicts);
      if (enriched) {
        await tx.update(publications).set({ data: enriched }).where(eq(publications.id, row.id));
        updatedPublications += 1;
      }
      const data = storedMetadataSchema.parse(enriched ?? row.data);
      const formType = data.formType ?? null;
      const noticeType = data.noticeType ?? null;
      const key = JSON.stringify([formType, noticeType]);
      const group = groups.get(key) ?? { formType, noticeType, count: 0, missingDeadline: 0 };
      group.count += 1;
      if (!data.deadlineDates?.length && !data.applicationDeadlineDates?.length) group.missingDeadline += 1;
      groups.set(key, group);
    }

    for (const row of currentTenders) {
      if (!row.currentData) throw new Error(`Aktuell data saknas för ${row.currentPublicationNumber}.`);
      if (storedMetadataSchema.parse(row.currentData).publicationNumber !== row.currentPublicationNumber) {
        throw new Error(`Motstridigt publikationsnummer i aktuell data för ${row.currentPublicationNumber}.`);
      }
      const notice = byNumber.get(row.currentPublicationNumber);
      if (!notice) throw new Error(`Aktuell publikation ${row.currentPublicationNumber} saknas i TED-resultatet.`);
      const enriched = enrich(row.currentData, notice, `Upphandling ${row.currentPublicationNumber}`, conflicts);
      if (enriched) {
        await tx.update(tenders).set({ currentData: enriched }).where(eq(tenders.id, row.id));
        updatedTenders += 1;
      }
    }
    return {
      updatedPublications,
      updatedTenders,
      conflicts,
      types: [...groups.values()].sort((a, b) =>
        (a.formType ?? '').localeCompare(b.formType ?? '')
        || (a.noticeType ?? '').localeCompare(b.noticeType ?? '')),
    };
  });
}
