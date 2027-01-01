import { backfillTedHistory } from './db/backfill-history.ts';
import { createDatabase, databaseUrl } from './db/client.ts';

let connection: ReturnType<typeof createDatabase> | undefined;
try {
  connection = createDatabase(databaseUrl(process.env.DATABASE_URL));
  const summary = await backfillTedHistory(connection.db);
  console.log(`Sökta procedurer: ${summary.searched}; ej sökbara: ${summary.skipped}`);
  console.log(`Nya historiska publikationer: ${summary.inserted}`);
  console.log(`Konkurrensannons hittad: ${summary.competitionFound}; saknas: ${summary.competitionNotFound}; okänt: ${summary.competitionUnknown}`);
  console.log(`Aktiva DPS utan ansökningsfrist: ${summary.activeDps}; osäker DPS-status: ${summary.dpsUncertain}`);
  if (summary.skipped || summary.competitionUnknown || summary.dpsUncertain) process.exitCode = 1;
} catch (error) {
  console.error(`Historikkompletteringen misslyckades: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  if (connection) await connection.close();
}
