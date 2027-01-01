import { readFile } from 'node:fs/promises';
import { createDatabase, databaseUrl } from './db/client.ts';
import { readTenderStatuses } from './db/tender-status.ts';
import { rankEligibleTenders, relevanceConfigSchema, type RankedTender } from './relevance.ts';
import { createStatusXmlCache } from './ted/status-cache.ts';
import { tedNoticeUrl } from './ted/links.ts';

function printTender(item: RankedTender): void {
  const { status, relevance } = item;
  const title = status.currentData?.title;
  const name = title?.swe ?? title?.eng ?? Object.values(title ?? {})[0] ?? '(titel saknas)';
  const state = status.assessment.status === 'open' ? 'Öppen' : 'Aktivt DPS — manuell granskning';
  console.log(`\n${relevance.score} poäng | ${state} | ${name.replace(/\s+/g, ' ').trim()}`);
  console.log(`Frist: ${status.assessment.nextDeadline?.display ?? 'saknas eller ej verifierad'}`);
  console.log(`TED: ${tedNoticeUrl(status.publicationNumber)}`);
  if (relevance.missingDescription) console.log('Beskrivning saknas i den valda TED-publikationen.');
  if (!relevance.reasons.length) console.log('Inga relevansregler matchade.');
  for (const reason of relevance.reasons) {
    console.log(`  ${reason.points > 0 ? '+' : ''}${reason.points} ${reason.label}: ${reason.evidence.join(', ')}`);
  }
}

let connection: ReturnType<typeof createDatabase> | undefined;
try {
  const config = relevanceConfigSchema.parse(JSON.parse(await readFile('relevance.config.json', 'utf8')));
  const now = new Date();
  connection = createDatabase(databaseUrl(process.env.DATABASE_URL));
  const fetchXml = createStatusXmlCache('.cache/ted-xml');
  const statuses = await readTenderStatuses(connection.db, now, fetchXml, async () => {}, (completed, total) => {
    if (completed % 25 === 0 || completed === total) console.error(`TED-XML: ${completed}/${total}`);
  });
  const { matches, excluded } = rankEligibleTenders(statuses, config);
  console.log(`Relevanta öppna upphandlingar och aktiva DPS: ${matches.length}`);
  for (const item of matches) printTender(item);
  console.log(`\nBortfiltrerade öppna upphandlingar och aktiva DPS (högst 10): ${excluded.length}`);
  for (const item of excluded) printTender(item);
  console.log(`\nBedömningstid: ${now.toISOString()}`);
} catch (error) {
  console.error(`Relevansfiltreringen misslyckades: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  if (connection) await connection.close();
}
