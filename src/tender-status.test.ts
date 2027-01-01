import { describe, expect, it } from 'vitest';
import type { Tender } from './tender.ts';
import { activeDpsReviewReason, assessDpsWithoutCompetition, assessTenderStatus, type StatusPublication } from './tender-status.ts';
import type { NoticeLot, NoticeResult } from './ted/status-xml.ts';

const now = new Date('2027-01-10T12:00:00Z');
const deadline = (date: string, time: string | null = '12:00:00Z') => ({ date, time });
const publication = (
  type: string,
  date: string,
  lots: NoticeLot[] = [],
  results: NoticeResult[] = [],
): StatusPublication => ({
  tender: {
    source: 'ted', procedureId: 'procedure', publicationNumber: `${date.slice(8, 10)}-2027`,
    publicationDate: date, noticeId: null, noticeVersion: null, previousNoticeReference: null,
    changeReason: null, formType: null, noticeType: type, title: null, buyerNames: null,
    buyerCountries: null, cpvCodes: null, deadlineDates: null, deadlineTimes: null,
    applicationDeadlineDates: null, applicationDeadlineTimes: null, noticeLinks: null,
  } satisfies Tender,
  xml: { lots, results },
});
const lot = (id: string, ...deadlines: ReturnType<typeof deadline>[]) => ({ id, deadlines, dps: 'no' as const });

describe('assessTenderStatus', () => {
  it('only treats a non-terminated DPS and its matching lot as verified active', () => {
    const result = publication('can-standard', '2027-01-02', [{
      ...lot('LOT-0001'), dps: 'yes', applicationDeadlines: [],
    }], [{ lotId: 'LOT-0001', outcome: 'selec-w', dpsTerminated: false }]);
    expect(assessDpsWithoutCompetition([result])).toBe('active');
    expect(assessTenderStatus([result], now, true, 'active')).toEqual({
      status: 'review', reason: activeDpsReviewReason,
    });
    result.xml!.lots[0]!.applicationDeadlines = [deadline('2027-02-01Z')];
    expect(assessDpsWithoutCompetition([result])).toBe('uncertain');
    result.xml!.lots[0]!.applicationDeadlines = [];
    result.xml!.results[0]!.lotId = 'LOT-0002';
    expect(assessDpsWithoutCompetition([result])).toBe('uncertain');
    result.xml!.results[0]!.lotId = 'LOT-0001';
    result.xml!.results[0]!.dpsTerminated = null;
    expect(assessDpsWithoutCompetition([result])).toBe('uncertain');
    result.xml!.results[0]!.dpsTerminated = true;
    expect(assessDpsWithoutCompetition([result])).toBe('none');
    const conflicting = publication('can-standard', '2027-01-03', result.xml!.lots, [
      { lotId: 'LOT-0001', outcome: 'selec-w', dpsTerminated: false },
    ]);
    expect(assessDpsWithoutCompetition([result, conflicting])).toBe('uncertain');
    expect(assessTenderStatus([result], now, true, 'unchecked').status).toBe('review');
  });
  it('classifies a competition using actual per-lot deadlines', () => {
    expect(assessTenderStatus([publication('cn-standard', '2027-01-01', [
      lot('LOT-0001', deadline('2027-01-11Z')),
    ])], now).status).toBe('open');
    expect(assessTenderStatus([publication('cn-social', '2027-01-01', [
      lot('LOT-0001', deadline('2027-01-09Z')),
    ])], now).status).toBe('closed');
  });

  it('closes only the lot covered by a result, even if its deadline is later', () => {
    const competition = publication('cn-standard', '2027-01-01', [
      lot('LOT-0001', deadline('2027-01-20Z')),
      lot('LOT-0002', deadline('2027-01-15Z')),
    ]);
    const partial = publication('can-standard', '2027-01-02', [], [{ lotId: 'LOT-0001', outcome: 'selec-w' }]);
    expect(assessTenderStatus([partial, competition], now).status).toBe('open');
    const complete = publication('can-social', '2027-01-03', [], [{ lotId: 'LOT-0002', outcome: 'clos-nw' }]);
    expect(assessTenderStatus([complete, competition, partial], now).status).toBe('closed');
  });

  it('returns the next future deadline only for a lot not closed by a result', () => {
    const competition = publication('cn-standard', '2027-01-01', [
      lot('LOT-0001', deadline('2027-01-11Z')),
      lot('LOT-0002', deadline('2027-01-15Z')),
    ]);
    const result = publication('can-standard', '2027-01-02', [], [{ lotId: 'LOT-0001', outcome: 'selec-w' }]);
    expect(assessTenderStatus([competition, result], now).nextDeadline).toEqual({
      instant: '2027-01-15T12:00:00.000Z', display: '2027-01-15Z 12:00:00Z',
    });
  });

  it('does not close a lot whose result says the competition is ongoing', () => {
    const competition = publication('cn-standard', '2027-01-01', [lot('LOT-0000', deadline('2027-01-20Z'))]);
    const result = publication('can-standard', '2027-01-02', [], [{ lotId: 'LOT-0000', outcome: 'open-nw' }]);
    expect(assessTenderStatus([competition, result], now).status).toBe('open');
    competition.xml!.lots[0]!.deadlines = [deadline('2027-01-09Z')];
    expect(assessTenderStatus([competition, result], now).status).toBe('review');
  });

  it('requires a completed search before marking a result without competition not tenderable', () => {
    const result = publication('can-standard', '2027-01-02', [], [{ lotId: 'LOT-0000', outcome: 'clos-nw' }]);
    expect(assessTenderStatus([result], now).status).toBe('review');
    expect(assessTenderStatus([result], now, true)).toEqual({
      status: 'not-tenderable', reason: 'ingen konkurrensannons hittades vid fullständig TED-sökning',
    });
    result.xml!.results[0]!.lotId = 'LOT-0001';
    expect(assessTenderStatus([result], now).status).toBe('review');
  });

  it('does not trust a whole-procedure result if its notice also lists another lot', () => {
    const result = publication('can-standard', '2027-01-02', [lot('LOT-0001')], [
      { lotId: 'LOT-0000', outcome: 'clos-nw' },
    ]);
    expect(assessTenderStatus([result], now).status).toBe('review');
  });

  it('keeps a DPS with a future deadline open despite an award result', () => {
    const competition = publication('cn-standard', '2027-01-01', [{
      ...lot('LOT-0000', deadline('2027-01-20Z')), dps: 'yes',
    }]);
    const result = publication('can-standard', '2027-01-02', [], [{ lotId: 'LOT-0000', outcome: 'selec-w' }]);
    expect(assessTenderStatus([competition, result], now).status).toBe('open');
    result.xml!.results[0]!.dpsTerminated = true;
    expect(assessTenderStatus([competition, result], now).status).toBe('closed');
  });

  it('reviews a future deadline covered by a result if DPS usage is unknown', () => {
    const competition = publication('cn-standard', '2027-01-01', [{
      ...lot('LOT-0000', deadline('2027-01-20Z')), dps: 'unknown',
    }]);
    const result = publication('can-standard', '2027-01-02', [], [{ lotId: 'LOT-0000', outcome: 'selec-w' }]);
    expect(assessTenderStatus([competition, result], now).status).toBe('review');
  });

  it.each(['pin-cfc-standard', 'qu-sy', 'unrecognized'])('flags %s for review', (type) => {
    expect(assessTenderStatus([publication(type, '2027-01-01')], now).status).toBe('review');
  });
  it.each(['veat', 'pin-only'])('classifies %s as not tenderable', (type) => {
    expect(assessTenderStatus([publication(type, '2027-01-01')], now).status).toBe('not-tenderable');
  });

  it('reviews missing deadlines, unknown outcomes and same-day history', () => {
    expect(assessTenderStatus([publication('cn-standard', '2027-01-01', [lot('LOT-0000')])], now).status).toBe('review');
    const cn = publication('cn-standard', '2027-01-01', [lot('LOT-0000', deadline('2027-01-20Z'))]);
    expect(assessTenderStatus([cn, publication('can-standard', '2027-01-02', [], [
      { lotId: 'LOT-0000', outcome: 'unknown' },
    ])], now).status).toBe('review');
    expect(assessTenderStatus([cn, publication('can-standard', '2027-01-01', [], [
      { lotId: 'LOT-0000', outcome: 'selec-w' },
    ])], now).status).toBe('review');
  });

  it('reviews an older lot missing from a subsequent competition notice', () => {
    const first = publication('cn-standard', '2027-01-01', [
      lot('LOT-0001', deadline('2027-01-05Z')),
      lot('LOT-0002', deadline('2027-01-20Z')),
    ]);
    const later = publication('cn-standard', '2027-01-02', [lot('LOT-0001', deadline('2027-01-05Z'))]);
    expect(assessTenderStatus([first, later], now).status).toBe('review');
  });

  it('uses the exact zoned deadline and reviews a date without a time while that day is ongoing', () => {
    const before = publication('cn-standard', '2027-01-01', [lot('LOT-0000', deadline('2027-01-10+01:00', '14:00:00+01:00'))]);
    const after = publication('cn-standard', '2027-01-01', [lot('LOT-0000', deadline('2027-01-10+01:00', '12:00:00+01:00'))]);
    const noTime = publication('cn-standard', '2027-01-01', [lot('LOT-0000', deadline('2027-01-10+01:00', null))]);
    expect(assessTenderStatus([before], now).status).toBe('open');
    expect(assessTenderStatus([after], now).status).toBe('closed');
    expect(assessTenderStatus([noTime], now).status).toBe('review');
  });
});
