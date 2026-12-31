import { describe, expect, it, vi } from 'vitest';
import type { Tender } from '../tender.ts';
import { fetchTedWithCorrections, type KnownTedPublication } from './corrections.ts';
import type { fetchTedCorrections } from './adapter.ts';

const window = { from: '2026-12-01', through: '2026-12-31' };
const oldId = '10000000-0000-4000-8000-000000000001';
const newId = '10000000-0000-4000-8000-000000000002';

function tender(overrides: Partial<Tender>): Tender {
  return {
    source: 'ted',
    procedureId: newId,
    publicationNumber: '100001-2026',
    publicationDate: '2026-12-01Z',
    noticeId: null,
    noticeVersion: null,
    previousNoticeReference: null,
    changeReason: null,
    formType: null,
    noticeType: null,
    title: null,
    buyerNames: null,
    buyerCountries: ['SWE'],
    cpvCodes: ['72000000'],
    deadlineDates: null,
    deadlineTimes: null,
    applicationDeadlineDates: null,
    applicationDeadlineTimes: null,
    noticeLinks: null,
    ...overrides,
  };
}

const known: KnownTedPublication[] = [{
  procedureId: oldId,
  publicationNumber: '100000-2026',
  noticeId: null,
  noticeVersion: null,
}];

describe('fetchTedWithCorrections', () => {
  it('finds changed filters and follows exact correction chains without duplicates', async () => {
    const initial = tender({});
    const correction = tender({
      procedureId: oldId,
      publicationNumber: '100002-2026',
      buyerCountries: ['DNK'],
      cpvCodes: ['30000000'],
    });
    const next = tender({
      procedureId: null,
      publicationNumber: '100003-2026',
      previousNoticeReference: correction.publicationNumber,
      buyerCountries: ['DNK'],
    });
    const fetchCorrections = vi.fn<typeof fetchTedCorrections>(async (_window, field, values) => {
      if (field === 'procedure-identifier') {
        return [
          ...(values.includes(oldId) ? [correction] : []),
          ...(values.includes(newId) ? [initial] : []),
        ];
      }
      return values.includes(correction.publicationNumber) ? [next] : [];
    });

    const result = await fetchTedWithCorrections(window, known, {
      fetchNotices: async () => [correction, initial],
      fetchCorrections,
    });

    expect(result.notices.map((notice) => notice.publicationNumber))
      .toEqual(['100001-2026', '100002-2026', '100003-2026']);
    expect([...result.corrections]).toEqual(['100002-2026', '100003-2026']);
    expect(fetchCorrections.mock.calls.some(([, field, values]) =>
      field === 'change-notice-version-identifier' && values.includes('100002-2026'))).toBe(true);
  });

  it('fails without returning partial results when a correction search fails', async () => {
    await expect(fetchTedWithCorrections(window, known, {
      fetchNotices: async () => [tender({})],
      fetchCorrections: async () => { throw new Error('incomplete page'); },
    })).rejects.toThrow('incomplete page');
  });

  it('rejects unsearchable identities and unexpected search matches', async () => {
    await expect(fetchTedWithCorrections(window, [{ ...known[0]!, procedureId: 'unsafe OR SWE' }], {
      fetchNotices: async () => [],
      fetchCorrections: async () => [],
    })).rejects.toThrow('kan inte sökas säkert');
    await expect(fetchTedWithCorrections(window, known, {
      fetchNotices: async () => [],
      fetchCorrections: async () => [tender({ procedureId: newId })],
    })).rejects.toThrow('utan sökt procedur-ID');
  });
});
