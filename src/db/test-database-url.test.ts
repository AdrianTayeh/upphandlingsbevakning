import { describe, expect, it } from 'vitest';
import { parseTestDatabaseUrl } from './test-database-url.ts';

describe('parseTestDatabaseUrl', () => {
  it('accepts a URL whose decoded database path ends in _test', () => {
    expect(parseTestDatabaseUrl('postgresql://user:pass@localhost:5432/procurement%5Ftest'))
      .toEqual({
        url: 'postgresql://user:pass@localhost:5432/procurement%5Ftest',
        databaseName: 'procurement_test',
      });
  });

  it('rejects a production database even when another query parameter contains _test', () => {
    expect(() => parseTestDatabaseUrl(
      'postgresql://user:pass@localhost:5432/procurement?application_name=review_test',
    )).toThrow(/databasnamn slutar på _test/);
  });

  it.each(['db', 'database', 'dbname'])('rejects a %s query parameter', (parameter) => {
    expect(() => parseTestDatabaseUrl(
      `postgresql://user:pass@localhost:5432/procurement_test?${parameter}=production`,
    )).toThrow(/query-parametrar/);
  });
});
