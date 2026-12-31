import { createDatabase, databaseUrl } from './db/client.ts';
import { backfillTedMetadata } from './db/backfill-ted.ts';

const { db, close } = createDatabase(databaseUrl(process.env.DATABASE_URL));
try {
  const result = await backfillTedMetadata(db);
  console.log(`Kompletterade publikationer: ${result.updatedPublications}; upphandlingar: ${result.updatedTenders}`);
  console.log('Formulärtyp | Annonstyp | Antal publikationer | Saknar både anbuds- och ansökningsfrist');
  for (const group of result.types) {
    console.log(`${group.formType ?? 'saknas'} | ${group.noticeType ?? 'saknas'} | ${group.count} | ${group.missingDeadline}`);
  }
  if (result.conflicts.length) {
    console.error(`Befintliga värden skiljer sig från TED och behölls:\n${result.conflicts.join('\n')}`);
    process.exitCode = 1;
  }
} finally {
  await close();
}
