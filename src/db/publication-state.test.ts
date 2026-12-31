import { describe, expect, it } from 'vitest';
import type { Tender } from '../tender.ts';
import { comparePublicationOrder, mergePublicationState } from './publication-state.ts';

function tender(overrides: Partial<Tender>): Tender {
  return {
    source: 'ted',
    procedureId: 'procedure-1',
    publicationNumber: '100001-2026',
    publicationDate: '2026-12-01Z',
    noticeId: '10000000-0000-4000-8000-000000000001',
    noticeVersion: 1,
    previousNoticeReference: null,
    changeReason: null,
    formType: null,
    noticeType: null,
    title: { swe: 'Känd titel' },
    buyerNames: { swe: ['Känd köpare'] },
    buyerCountries: ['SWE'],
    cpvCodes: ['72000000'],
    deadlineDates: ['2027-01-10Z', '2027-01-20Z'],
    deadlineTimes: ['10:00:00Z'],
    applicationDeadlineDates: null,
    applicationDeadlineTimes: null,
    noticeLinks: { SWE: 'https://ted.europa.eu/en/notice/100001-2026' },
    ...overrides,
  };
}

describe('comparePublicationOrder', () => {
  it('orders by publication date before considering publication number', () => {
    expect(comparePublicationOrder(
      { publicationDate: '2026-12-02Z', publicationNumber: '900000-2026' },
      { publicationDate: '2026-12-01Z', publicationNumber: '999999-2026' },
    )).toEqual({ order: 'older', sameDayFallback: false });
  });

  it('uses numeric publication order on the same day and reports the fallback', () => {
    expect(comparePublicationOrder(
      { publicationDate: '2026-12-01Z', publicationNumber: '99999-2026' },
      { publicationDate: '2026-12-01+01:00', publicationNumber: '100000-2026' },
    )).toEqual({ order: 'newer', sameDayFallback: true });
    expect(comparePublicationOrder(
      { publicationDate: '2026-12-01Z', publicationNumber: '100000-2026' },
      { publicationDate: '2026-12-01Z', publicationNumber: '99999-2026' },
    )).toEqual({ order: 'older', sameDayFallback: true });
  });

  it('returns an unresolved tie when distinct publication numbers compare equally', () => {
    expect(comparePublicationOrder(
      { publicationDate: '2026-12-01Z', publicationNumber: '0100-2026' },
      { publicationDate: '2026-12-01Z', publicationNumber: '100-2026' },
    )).toEqual({ order: 'same', sameDayFallback: true });
  });
});

describe('mergePublicationState', () => {
  it('keeps known fields when a newer publication omits them', () => {
    const current = tender({});
    const merged = mergePublicationState(current, { dates: null, times: null }, tender({
      publicationNumber: '100002-2026',
      title: null,
      buyerNames: null,
      cpvCodes: null,
      noticeLinks: null,
      deadlineDates: null,
      deadlineTimes: null,
    }));

    expect(merged.data.title).toEqual(current.title);
    expect(merged.data.buyerNames).toEqual(current.buyerNames);
    expect(merged.data.cpvCodes).toEqual(current.cpvCodes);
    expect(merged.data.noticeLinks).toEqual(current.noticeLinks);
    expect(merged.data.deadlineDates).toEqual(current.deadlineDates);
    expect(merged.data.deadlineTimes).toEqual(current.deadlineTimes);
    expect(merged.deadlineChanged).toBe(false);
    expect(merged.manualReview).toContain('deadline-field-missing');
  });

  it('treats deadline arrays as order-independent sets', () => {
    const current = tender({});
    const merged = mergePublicationState(current, { dates: null, times: null }, tender({
      publicationNumber: '100002-2026',
      deadlineDates: ['2027-01-20Z', '2027-01-10Z', '2027-01-10Z'],
    }));

    expect(merged.deadlineChanged).toBe(false);
    expect(merged.previousDeadlineDates).toBeNull();
  });

  it('stores old deadlines only when a known deadline set actually changes', () => {
    const current = tender({});
    const merged = mergePublicationState(current, { dates: null, times: null }, tender({
      publicationNumber: '100002-2026',
      deadlineDates: ['2027-02-01Z'],
      deadlineTimes: ['12:00:00Z'],
    }));

    expect(merged.deadlineChanged).toBe(true);
    expect(merged.previousDeadlineDates).toEqual(current.deadlineDates);
    expect(merged.previousDeadlineTimes).toEqual(current.deadlineTimes);
  });

  it('preserves known deadlines and flags unverified removals', () => {
    const current = tender({});
    const merged = mergePublicationState(current, { dates: null, times: null }, tender({
      publicationNumber: '100002-2026',
      deadlineDates: [],
      deadlineTimes: null,
    }));

    expect(merged.data.deadlineDates).toEqual(current.deadlineDates);
    expect(merged.data.deadlineTimes).toEqual(current.deadlineTimes);
    expect(merged.deadlineChanged).toBe(false);
    expect(merged.manualReview).toContain('deadline-removal-unverified');
    expect(merged.manualReview).toContain('deadline-field-missing');
  });

  it('retains and flags missing application deadlines and does not inherit notice types', () => {
    const current = tender({
      formType: 'competition',
      noticeType: 'cn-standard',
      applicationDeadlineDates: ['2027-01-15Z'],
      applicationDeadlineTimes: ['22:59:59Z'],
    });
    const merged = mergePublicationState(current, { dates: null, times: null }, tender({
      formType: null,
      noticeType: null,
    }));

    expect(merged.data.applicationDeadlineDates).toEqual(current.applicationDeadlineDates);
    expect(merged.data.applicationDeadlineTimes).toEqual(current.applicationDeadlineTimes);
    expect(merged.data.formType).toBeNull();
    expect(merged.data.noticeType).toBeNull();
    expect(merged.manualReview).toContain('deadline-field-missing');
  });

  it('flags changed application deadlines for review', () => {
    const current = tender({ applicationDeadlineDates: ['2027-01-15Z'] });
    const merged = mergePublicationState(current, { dates: null, times: null }, tender({
      applicationDeadlineDates: ['2027-01-22Z'],
    }));

    expect(merged.data.applicationDeadlineDates).toEqual(['2027-01-22Z']);
    expect(merged.manualReview).toContain('application-deadline-changed');
  });

  it.each(['cancel', 'cancel-intent'])('does not infer procedure cancellation from %s', (changeReason) => {
    const merged = mergePublicationState(null, { dates: null, times: null }, tender({
      changeReason,
    }));

    expect(merged.manualReview).toContain('notice-cancel-not-procedure-cancel');
  });
});
