import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { parseOptions, publicationWindow, resumedPublicationWindow } from './options.ts';

describe('parseOptions', () => {
  it('uses 30 days by default', () => {
    expect(parseOptions([])).toEqual({ days: 30, resume: false, daysSpecified: false });
  });

  it('accepts a specified positive integer', () => {
    expect(parseOptions(['--days', '7'])).toEqual({ days: 7, resume: false, daysSpecified: true });
    expect(parseOptions(['--days=1'])).toEqual({ days: 1, resume: false, daysSpecified: true });
    expect(parseOptions(['--resume'])).toEqual({ days: 30, resume: true, daysSpecified: false });
  });

  it.each([
    ['--days'],
    ['--days', '0'],
    ['--days', '-1'],
    ['--days', '1.5'],
    ['--days', 'abc'],
    ['--days', '9007199254740992'],
    ['--days', '1', '--days', '2'],
    ['--resume', '--resume'],
    ['--unknown'],
    ['extra'],
  ])('rejects invalid arguments: %j', (...args) => {
    expect(() => parseOptions(args)).toThrow();
  });
});

describe('resumedPublicationWindow', () => {
  const now = new Date('2026-12-31T12:00:00Z');

  it('starts with the requested lookback and resumes with one day of overlap', () => {
    expect(resumedPublicationWindow(30, now, null, false))
      .toEqual({ from: '2026-12-02', through: '2026-12-31' });
    expect(resumedPublicationWindow(30, now, '2026-12-20', false))
      .toEqual({ from: '2026-12-19', through: '2026-12-31' });
  });

  it('allows explicit backfill without skipping a missed interval', () => {
    expect(resumedPublicationWindow(30, now, '2026-12-30', true).from).toBe('2026-12-02');
    expect(resumedPublicationWindow(2, now, '2026-12-20', true).from).toBe('2026-12-19');
  });

  it('rejects invalid and future checkpoints', () => {
    expect(() => resumedPublicationWindow(30, now, '2027-01-01', false)).toThrow('framtiden');
    expect(() => resumedPublicationWindow(30, now, 'not-a-date', false)).toThrow('ogiltigt');
  });
});

describe('publicationWindow', () => {
  it('includes the Stockholm calendar day and the preceding 29 days', () => {
    expect(publicationWindow(30, new Date('2026-12-30T12:00:00Z'))).toEqual({
      from: '2026-12-01',
      through: '2026-12-30',
    });
  });

  it('uses Stockholm time near midnight and across daylight saving changes', () => {
    expect(publicationWindow(2, new Date('2026-03-29T22:30:00Z'))).toEqual({
      from: '2026-03-29',
      through: '2026-03-30',
    });
    expect(publicationWindow(1, new Date('2026-12-30T23:30:00Z'))).toEqual({
      from: '2026-12-31',
      through: '2026-12-31',
    });
  });

  it('rejects an interval outside the supported calendar', () => {
    expect(() => publicationWindow(Number.MAX_SAFE_INTEGER, new Date('2026-12-30T12:00:00Z'))).toThrow(
      '--days är för stort',
    );
  });
});

describe('CLI', () => {
  it('requires a database URL before attempting a fetch', () => {
    const result = spawnSync(process.execPath, ['src/cli.ts', '--days', '7'], {
      encoding: 'utf8',
      env: { ...process.env, DATABASE_URL: '' },
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('DATABASE_URL måste vara en giltig PostgreSQL-URL.');
    expect(result.stderr).not.toContain('TED-anropet');
  });

  it('reports invalid arguments without claiming a fetch', () => {
    const result = spawnSync(process.execPath, ['src/cli.ts', '--days', '0'], { encoding: 'utf8' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('--days måste vara ett positivt heltal.');
    expect(result.stderr).not.toContain('Publiceringsintervall:');
  });
});
