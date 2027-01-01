import { createDatabase, databaseUrl } from './db/client.ts';
import { readTenderStatuses } from './db/tender-status.ts';
import { activeDpsReviewReason, type TenderStatus } from './tender-status.ts';
import { tedNoticeUrl } from './ted/links.ts';

let connection: ReturnType<typeof createDatabase> | undefined;
try {
  const now = new Date();
  connection = createDatabase(databaseUrl(process.env.DATABASE_URL));
  const statuses = await readTenderStatuses(connection.db, now, undefined, undefined, (completed, total) => {
    if (completed % 25 === 0 || completed === total) console.error(`TED-XML: ${completed}/${total}`);
  });
  const labels: Record<TenderStatus, string> = {
    open: 'Öppen',
    closed: 'Stängd',
    review: 'Manuell granskning',
    'not-tenderable': 'Ej anbudsbar',
  };
  for (const item of statuses) {
    console.log(`${labels[item.assessment.status]}: ${item.procedureId ?? item.publicationNumber} (${item.assessment.reason})`);
  }
  for (const [status, label] of Object.entries(labels)) {
    console.log(`${label}: ${statuses.filter((item) => item.assessment.status === status).length}`);
  }
  const activeDps = statuses.filter((item) => item.assessment.reason === activeDpsReviewReason);
  console.log(`Aktivt DPS, ansökningsfrist saknas: ${activeDps.length}`);
  for (const item of activeDps) {
    console.log(`${tedNoticeUrl(item.publicationNumber)} (systemets slutdatum: ej verifierat)`);
  }
  console.log(`Totalt: ${statuses.length}; bedömningstid: ${now.toISOString()}`);
} catch (error) {
  console.error(`Statusberäkningen misslyckades: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  if (connection) await connection.close();
}
