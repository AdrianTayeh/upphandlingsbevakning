import { and, eq } from 'drizzle-orm';
import type { Database } from './client.ts';
import { monitorCheckpoints, publications, tenders } from './schema.ts';
import type { KnownTedPublication } from '../ted/corrections.ts';
import type { MonitorReport } from '../run-monitor.ts';

export async function knownTedPublications(db: Database): Promise<KnownTedPublication[]> {
  const current = await db.select({
    procedureId: tenders.procedureId,
    publicationNumber: tenders.currentPublicationNumber,
  }).from(tenders).where(eq(tenders.source, 'ted'));
  const history = await db.select({
    procedureId: tenders.procedureId,
    publicationNumber: publications.publicationNumber,
    noticeId: publications.noticeId,
    noticeVersion: publications.noticeVersion,
  }).from(publications).innerJoin(tenders, and(
    eq(publications.tenderId, tenders.id),
    eq(publications.source, tenders.source),
  )).where(eq(publications.source, 'ted'));
  return [
    ...current.map((row) => ({ ...row, noticeId: null, noticeVersion: null })),
    ...history,
  ];
}

export async function readTedCheckpoint(db: Database): Promise<string | null> {
  const rows = await db.select({ through: monitorCheckpoints.through })
    .from(monitorCheckpoints).where(eq(monitorCheckpoints.source, 'ted'));
  return rows[0]?.through ?? null;
}

export async function withTedCheckpoint(
  db: Database,
  expected: string | null,
  through: string,
  work: (transaction: Parameters<Parameters<Database['transaction']>[0]>[0]) => Promise<MonitorReport>,
): Promise<MonitorReport> {
  return db.transaction(async (tx) => {
    await tx.insert(monitorCheckpoints).values({ source: 'ted', through: null }).onConflictDoNothing();
    const rows = await tx.select({ through: monitorCheckpoints.through })
      .from(monitorCheckpoints).where(eq(monitorCheckpoints.source, 'ted')).for('update');
    if (!rows[0] || rows[0].through !== expected) {
      throw new Error('Bevakningsläget ändrades under hämtningen. Kör igen.');
    }

    const report = await work(tx);
    if (!report.entries.some((entry) => entry.result?.status === 'identity-conflict')) {
      await tx.update(monitorCheckpoints).set({ through })
        .where(eq(monitorCheckpoints.source, 'ted'));
    }
    return report;
  });
}
