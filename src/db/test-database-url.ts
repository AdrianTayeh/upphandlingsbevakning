import { databaseUrl } from './client.ts';

export interface TestDatabaseConnection {
  url: string;
  databaseName: string;
}

export function parseTestDatabaseUrl(value: unknown): TestDatabaseConnection {
  const url = databaseUrl(value);
  const parsed = new URL(url);
  const databaseOverrides = new Set(['db', 'database', 'dbname']);
  if ([...parsed.searchParams.keys()].some((key) => databaseOverrides.has(key.toLowerCase()))) {
    throw new Error('test:db tillåter inte query-parametrar som anger databasen.');
  }

  const databaseName = decodeURI(parsed.pathname.slice(1));
  if (!databaseName.endsWith('_test')) {
    throw new Error('test:db kräver DATABASE_URL vars databasnamn slutar på _test.');
  }

  return { url, databaseName };
}
