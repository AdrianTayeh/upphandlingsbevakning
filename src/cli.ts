import { sql } from 'drizzle-orm';
import { createDatabase, databaseUrl } from './db/client.ts';
import { saveTender } from './db/repository.ts';
import { fetchTedNotices } from './ted/adapter.ts';
import { parseOptions, publicationWindow } from './options.ts';
import { formatMonitorReport, monitorExitCode, runMonitor } from './run-monitor.ts';

let database: ReturnType<typeof createDatabase> | undefined;

try {
  const { days } = parseOptions(process.argv.slice(2));
  const window = publicationWindow(days, new Date());
  const connection = createDatabase(databaseUrl(process.env.DATABASE_URL));
  database = connection;
  await connection.db.execute(sql`SELECT current_data FROM tenders LIMIT 0`);

  const report = await runMonitor(window, {
    fetchNotices: fetchTedNotices,
    withTransaction: (work) => connection.db.transaction(
      (tx) => work((tender) => saveTender(tx, tender)),
    ),
  });
  const output = formatMonitorReport(report, new Date());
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
