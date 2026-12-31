import { sql } from 'drizzle-orm';
import { createDatabase, databaseUrl } from './db/client.ts';
import { knownTedPublications, readTedCheckpoint, withTedCheckpoint } from './db/monitor.ts';
import { saveTender } from './db/repository.ts';
import { fetchTedWithCorrections } from './ted/corrections.ts';
import { parseOptions, publicationWindow, resumedPublicationWindow } from './options.ts';
import { formatMonitorReport, monitorExitCode, runMonitor } from './run-monitor.ts';

let database: ReturnType<typeof createDatabase> | undefined;

try {
  const { days, resume, daysSpecified } = parseOptions(process.argv.slice(2));
  const now = new Date();
  const connection = createDatabase(databaseUrl(process.env.DATABASE_URL));
  database = connection;
  await connection.db.execute(sql`SELECT current_data FROM tenders LIMIT 0`);
  await connection.db.execute(sql`SELECT id FROM tender_events LIMIT 0`);
  const checkpoint = resume ? await readTedCheckpoint(connection.db) : null;
  const window = resume
    ? resumedPublicationWindow(days, now, checkpoint, daysSpecified)
    : publicationWindow(days, now);
  const known = await knownTedPublications(connection.db);
  let correctionNumbers = new Set<string>();

  const report = await runMonitor(window, {
    fetchNotices: async (requestedWindow) => {
      const fetched = await fetchTedWithCorrections(requestedWindow, known);
      correctionNumbers = fetched.corrections;
      return fetched.notices;
    },
    isKnownCorrection: (tender) => correctionNumbers.has(tender.publicationNumber),
    withTransaction: (work) => resume
      ? withTedCheckpoint(connection.db, checkpoint, window.through, (tx) =>
        work((tender, options) => saveTender(tx, tender, options)))
      : connection.db.transaction((tx) => work((tender, options) => saveTender(tx, tender, options))),
  });
  const withoutProcedure = new Set(known.filter((row) => row.procedureId === null)
    .map((row) => row.publicationNumber)).size;
  const output = `${formatMonitorReport(report, new Date())}\n`
    + `Tidigare publikationer utan procedur-ID: ${withoutProcedure}. `
    + 'Rättelser utan sökbar koppling kan missas.';
  database = undefined;
  await connection.close();
  console.log(output);
  process.exitCode = monitorExitCode(report);
} catch (error) {
  console.error(`Körningen misslyckades: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  if (database) {
    try {
      await database.close();
    } catch (error) {
      console.error(`Kunde inte stänga databasanslutningen: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    }
  }
}
