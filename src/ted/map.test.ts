import { describe, expect, it } from 'vitest';
import { evaluateTenderRelevance } from '../tender.ts';
import { mapTedNotice } from './map.ts';
import { tedSearchResponseSchema } from './schema.ts';

const notice = {
  'procedure-identifier': 'b9895ac1-a383-4292-af34-a4b6bc2c92b2',
  'publication-number': '768284-2026',
  'publication-date': '2026-11-05+01:00',
  'notice-identifier': 'e12e8726-c2d5-461d-8df9-6154a785eac0',
  'notice-version': 1,
  'change-notice-version-identifier': '782f2afc-e334-4e5b-9b2c-839d6d857a6f-01',
  'change-reason-code': 'update-add',
  'form-type': 'competition',
  'notice-type': 'cn-standard',
  'title-proc': { swe: 'Exempelupphandling', eng: 'Example tender' },
  'buyer-name': { swe: ['Exempelkommun', 'Annan köpare'] },
  'buyer-country': ['SWE', 'DNK'],
  'classification-cpv': ['72300000', '79990000', '72300000'],
  'deadline-receipt-tender-date-lot': ['2026-11-12Z', '2026-11-13+01:00'],
  'deadline-receipt-tender-time-lot': ['22:59:59Z'],
  'deadline-receipt-request-date-lot': ['2027-02-01+01:00'],
  'deadline-receipt-request-time-lot': ['23:59:00+01:00'],
  links: { html: { SWE: 'https://ted.europa.eu/sv/notice/-/detail/768284-2026' } },
};

describe('mapTedNotice', () => {
  it('preserves multilingual fields, classifications and unpaired deadline values', () => {
    expect(mapTedNotice(notice)).toEqual({
      source: 'ted',
      procedureId: notice['procedure-identifier'],
      publicationNumber: '768284-2026',
      publicationDate: '2026-11-05+01:00',
      noticeId: notice['notice-identifier'],
      noticeVersion: 1,
      previousNoticeReference: notice['change-notice-version-identifier'],
      changeReason: 'update-add',
      formType: 'competition',
      noticeType: 'cn-standard',
      title: notice['title-proc'],
      buyerNames: notice['buyer-name'],
      buyerCountries: notice['buyer-country'],
      cpvCodes: notice['classification-cpv'],
      deadlineDates: notice['deadline-receipt-tender-date-lot'],
      deadlineTimes: notice['deadline-receipt-tender-time-lot'],
      applicationDeadlineDates: notice['deadline-receipt-request-date-lot'],
      applicationDeadlineTimes: notice['deadline-receipt-request-time-lot'],
      noticeLinks: notice.links.html,
    });
  });

  it('keeps a matching notice when the procedure ID and deadlines are missing', () => {
    const mapped = mapTedNotice({
      'publication-number': '761647-2026',
      'publication-date': '2026-11-03+01:00',
      'buyer-country': ['SWE'],
      'classification-cpv': ['72000000'],
    });

    expect(mapped.procedureId).toBeNull();
    expect(mapped.deadlineDates).toBeNull();
    expect(mapped.deadlineTimes).toBeNull();
    expect(mapped.formType).toBeNull();
    expect(mapped.noticeType).toBeNull();
    expect(mapped.applicationDeadlineDates).toBeNull();
    expect(mapped.applicationDeadlineTimes).toBeNull();
    expect(mapped.title).toBeNull();
    expect(evaluateTenderRelevance(mapped)).toEqual({ status: 'match' });
  });

  it('preserves missing classification as unknown instead of dropping the notice', () => {
    const mapped = mapTedNotice({
      'publication-number': '761647-2026',
      'publication-date': '2026-11-03+01:00',
      'buyer-country': ['SWE'],
    });

    expect(mapped.cpvCodes).toBeNull();
    expect(evaluateTenderRelevance(mapped)).toEqual({ status: 'unknown', missing: ['cpvCodes'] });
  });

  it.each([
    { ...notice, 'publication-number': undefined },
    { ...notice, 'publication-number': 'invalid' },
    { ...notice, 'publication-date': '2026-02-30Z' },
    { ...notice, 'buyer-country': 'SWE' },
    { ...notice, 'classification-cpv': ['72invalid'] },
    { ...notice, 'deadline-receipt-tender-time-lot': ['25:00:00Z'] },
    { ...notice, 'deadline-receipt-request-date-lot': ['2027-02-30Z'] },
    { ...notice, 'deadline-receipt-request-time-lot': ['24:00:00Z'] },
    { ...notice, 'form-type': '' },
    { ...notice, 'notice-type': 123 },
    { ...notice, 'buyer-name': { swe: 'Exempelkommun' } },
  ])('rejects invalid external notice data', (invalid) => {
    expect(() => mapTedNotice(invalid)).toThrow();
  });
});

describe('tedSearchResponseSchema', () => {
  it('accepts a TED response with nullable iteration token', () => {
    expect(tedSearchResponseSchema.parse({
      notices: [notice],
      totalNoticeCount: 1,
      timedOut: false,
      iterationNextToken: null,
    }).notices).toHaveLength(1);
  });

  it('accepts an empty final page even when it carries a token', () => {
    expect(tedSearchResponseSchema.parse({
      notices: [],
      totalNoticeCount: 1,
      timedOut: false,
      iterationNextToken: 'next-token',
    }).notices).toEqual([]);
  });

  it.each([
    { notices: 'invalid', totalNoticeCount: 1, timedOut: false },
    { notices: [notice], totalNoticeCount: -1, timedOut: false },
    { notices: [notice], totalNoticeCount: 1, timedOut: 'false' },
    { notices: [{ ...notice, 'publication-date': 123 }], totalNoticeCount: 1, timedOut: false },
  ])('rejects invalid response data', (invalid) => {
    expect(() => tedSearchResponseSchema.parse(invalid)).toThrow();
  });
});
