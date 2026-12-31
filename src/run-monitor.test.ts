import { describe, expect, it, vi } from 'vitest';
import type { SaveTenderResult } from './db/repository.ts';
import type { Tender } from './tender.ts';
import { formatMonitorReport, monitorExitCode, runMonitor } from './run-monitor.ts';

const window = { from: '2026-12-01', through: '2026-12-31' };

function tender(overrides: Partial<Tender> = {}): Tender {
  return {
    source: 'ted',
    procedureId: 'procedure-1',
    publicationNumber: '100001-2026',
    publicationDate: '2026-12-10Z',
    noticeId: '10000000-0000-4000-8000-000000000001',
    noticeVersion: 1,
    previousNoticeReference: null,
    changeReason: null,
    formType: null,
    noticeType: null,
    title: { swe: 'Webbplatsupphandling' },
    buyerNames: { swe: ['Exempelkommun'] },
    buyerCountries: ['SWE'],
    cpvCodes: ['72000000'],
    deadlineDates: ['2027-01-15Z'],
    deadlineTimes: ['12:00:00Z'],
    applicationDeadlineDates: null,
    applicationDeadlineTimes: null,
    noticeLinks: null,
    ...overrides,
  };
}

const inserted: SaveTenderResult = {
  status: 'inserted',
  tenderId: 'tender-1',
  publicationId: 'publication-1',
  manualReview: [],
};

describe('runMonitor', () => {
  it('fetches all notices before saving matches and keeps missing filter data for review', async () => {
    const events: string[] = [];
    const relevant = tender();
    const unknown = tender({
      publicationNumber: '100002-2026',
      procedureId: null,
      buyerCountries: null,
      cpvCodes: null,
    });
    const irrelevant = tender({
      publicationNumber: '100003-2026',
      buyerCountries: ['DNK'],
    });
    const saveTender = vi.fn(async () => {
      events.push('save');
      return inserted;
    });
    const report = await runMonitor(window, {
      fetchNotices: async (requestedWindow) => {
        events.push('fetch');
        expect(requestedWindow).toEqual(window);
        return [relevant, unknown, irrelevant];
      },
      withTransaction: (work) => work(saveTender),
    });

    expect(events).toEqual(['fetch', 'save', 'save']);
    expect(report.fetchedCount).toBe(3);
    expect(report.excludedCount).toBe(1);
    expect(saveTender).toHaveBeenCalledTimes(2);
    expect(report.entries[1]?.result?.status).toBe('inserted');
  });

  it('formats new tenders, changed deadlines, and run-level review counts', async () => {
    const newTender = tender();
    const changedTender = tender({
      publicationNumber: '100002-2026',
      publicationDate: '2026-12-11Z',
      procedureId: null,
    });
    const reviewResult: SaveTenderResult = {
      status: 'updated',
      tenderId: 'tender-2',
      publicationId: 'publication-2',
      manualReview: ['same-day-publication-number-fallback', 'deadline-removal-unverified'],
      deadlineChanged: true,
      deadlineChange: {
        previousDates: ['2027-01-10Z'],
        previousTimes: ['10:00:00Z'],
        currentDates: ['2027-01-15Z'],
        currentTimes: ['12:00:00Z'],
      },
    };
    const report = await runMonitor(window, {
      fetchNotices: async () => [newTender, changedTender],
      withTransaction: (work) => work(vi.fn()
        .mockResolvedValueOnce(inserted)
        .mockResolvedValueOnce(reviewResult)),
    });

    const output = formatMonitorReport(report, new Date('2026-12-31T12:00:00Z'));
    expect(output).toContain('Nya upphandlingar: 1');
    expect(output).toContain('Närmsta fristdatum (tid ej säkert kopplad): 2027-01-15');
    expect(output).toContain('Ändrade frister: 1');
    expect(output).toContain('Datum: 2027-01-10Z → 2027-01-15Z');
    expect(output).toContain('Tider (ej kopplade till datum): 10:00:00Z → 12:00:00Z');
    expect(output).toContain('Saknade procedur-ID: 1');
    expect(output).toContain('numerisk reservordning 1');
    expect(output).toContain('fristborttagning behöver verifieras: 1');
    expect(output).toContain('Körning slutförd.');
    expect(monitorExitCode(report)).toBe(0);
  });

  it('distinguishes missing deadlines from only-past deadlines', async () => {
    const report = await runMonitor(window, {
      fetchNotices: async () => [
        tender({ publicationNumber: '100002-2026', deadlineDates: null }),
        tender({ publicationNumber: '100003-2026', deadlineDates: ['2026-12-30Z'] }),
      ],
      withTransaction: (work) => work(vi.fn().mockResolvedValue(inserted)),
    });

    const output = formatMonitorReport(report, new Date('2026-12-31T12:00:00Z'));
    expect(output).toContain('Fristdatum saknas; okopplade tider: 12:00:00Z');
    expect(output).toContain('Endast passerade frister: 2026-12-30');
  });

  it('shows an application deadline separately when a tender deadline is missing', async () => {
    const report = await runMonitor(window, {
      fetchNotices: async () => [tender({
        deadlineDates: null,
        deadlineTimes: null,
        applicationDeadlineDates: ['2027-01-08Z'],
        applicationDeadlineTimes: ['22:59:59Z'],
      })],
      withTransaction: (work) => work(async () => inserted),
    });

    const output = formatMonitorReport(report, new Date('2026-12-31T12:00:00Z'));
    expect(output).toContain('Anbud: Frist saknas');
    expect(output).toContain('Anbudsansökan: Närmsta fristdatum (tid ej säkert kopplad): 2027-01-08');
    expect(output).not.toContain('fristdatum: 1');
  });

  it('does not save or report partial results when fetch fails', async () => {
    const saveTender = vi.fn();
    const withTransaction = vi.fn((work: Parameters<Parameters<typeof runMonitor>[1]['withTransaction']>[0]) =>
      work(saveTender));
    await expect(runMonitor(window, {
      fetchNotices: async () => {
        throw new Error('partial pagination');
      },
      withTransaction,
    })).rejects.toThrow('partial pagination');
    expect(withTransaction).not.toHaveBeenCalled();
    expect(saveTender).not.toHaveBeenCalled();
  });

  it('saves known corrections even when their country or CPV no longer matches', async () => {
    const correction = tender({ buyerCountries: ['DNK'], cpvCodes: ['30000000'] });
    const updated: SaveTenderResult = {
      status: 'updated',
      tenderId: 'tender-1',
      publicationId: 'publication-2',
      manualReview: [],
      deadlineChanged: false,
    };
    const save = vi.fn().mockResolvedValue(updated);
    const report = await runMonitor(window, {
      fetchNotices: async () => [correction],
      isKnownCorrection: () => true,
      withTransaction: (work) => work(save),
    });
    expect(save).toHaveBeenCalledWith(correction, { requireExistingIdentity: true });
    expect(report.excludedCount).toBe(0);
  });

  it('fails rather than inserting a correction that cannot be linked safely', async () => {
    await expect(runMonitor(window, {
      fetchNotices: async () => [tender({ buyerCountries: ['DNK'] })],
      isKnownCorrection: () => true,
      withTransaction: (work) => work(async () => inserted),
    })).rejects.toThrow('kunde inte säkert kopplas');
  });

  it('marks identity conflicts as a failed run', async () => {
    const conflict: SaveTenderResult = {
      status: 'identity-conflict',
      publicationNumber: '100001-2026',
      reason: 'collision',
    };
    const report = await runMonitor(window, {
      fetchNotices: async () => [tender()],
      withTransaction: (work) => work(async () => conflict),
    });

    const output = formatMonitorReport(report, new Date('2026-12-31T12:00:00Z'));
    expect(output).toContain('Identitetskonflikter: 1');
    expect(output).toContain('100001-2026: collision');
    expect(monitorExitCode(report)).toBe(1);
  });
});
