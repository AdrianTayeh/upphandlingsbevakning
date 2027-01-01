import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { StoredTenderStatus } from './db/tender-status.ts';
import type { Tender } from './tender.ts';
import { rankEligibleTenders, relevanceConfigSchema, scoreRelevance } from './relevance.ts';

const config = relevanceConfigSchema.parse(JSON.parse(readFileSync('relevance.config.json', 'utf8')));
const assessTitle = (title: string) => scoreRelevance({ swe: title }, null, [], config);

describe('relevance rules', () => {
  it.each([
    'Webbpartner - extern webb och intranät',
    'Ramavtal webbutveckling och förvaltning i Sitevision',
    'Digital partner för webbplatser och digitala tjänster',
    'Kommunikationsbyråtjänster',
    'Webbyråtjänster',
  ])('matches %s', (title) => expect(assessTitle(title).matches).toBe(true));

  it.each([
    'Serverhårdvara',
    'Sectra RIS/PACS',
    'Upphandling av Ambulanssystem',
    'Lagringssystem',
    'Baggage Reconsiliation System and Bag Message Service',
  ])('excludes %s', (title) => expect(assessTitle(title).matches).toBe(false));

  it('scores explanations across fields once per rule and applies negatives to the total', () => {
    const result = scoreRelevance({ eng: 'Website hardware' }, ['72413000', '72600000', '72610000'], ['WEBSITE hardware'], config);
    expect(result.score).toBe(4);
    expect(result.reasons.find((reason) => reason.label === 'Webb')?.evidence).toContain('beskrivning: website');
    expect(result.reasons.filter((reason) => reason.label === 'IT-support')).toHaveLength(1);
    expect(result.matches).toBe(true);
    expect(scoreRelevance({ swe: 'Webb hårdvara' }, null, [], config)).toMatchObject({
      score: -1, matches: false, missingDescription: true,
    });
    expect(scoreRelevance({ swe: 'Webb hårdvara' }, ['72600000'], [], config)).toMatchObject({
      score: 1, matches: true,
    });
  });

  it('requires a positive rule even when the configured threshold permits zero', () => {
    expect(scoreRelevance(null, null, [], { ...config, minimumScore: 0 }).matches).toBe(false);
  });
});

function stored(number: string, title: string, status: StoredTenderStatus['assessment']): StoredTenderStatus {
  return {
    publicationNumber: `${number}-2027`, procedureId: number, assessment: status,
    currentData: {
      source: 'ted', procedureId: number, publicationNumber: `${number}-2027`, publicationDate: '2027-01-01Z',
      noticeId: null, noticeVersion: null, previousNoticeReference: null, changeReason: null, formType: null,
      noticeType: 'cn-standard', title: { swe: title }, buyerNames: null, buyerCountries: null, cpvCodes: null,
      deadlineDates: null, deadlineTimes: null, applicationDeadlineDates: null, applicationDeadlineTimes: null,
      noticeLinks: null,
    } satisfies Tender, descriptions: [],
  };
}

it('filters by status, ranks by score then open deadline, and limits excluded results', () => {
  const deadline = (date: string) => ({ status: 'open' as const, reason: 'open', nextDeadline: { instant: date, display: date } });
  const input = [
    stored('1', 'Webbyråtjänster', deadline('2027-02-02T00:00:00.000Z')),
    stored('2', 'Webbyråtjänster', deadline('2027-02-01T00:00:00.000Z')),
    stored('3', 'Webbyråtjänster', { status: 'closed', reason: 'closed' }),
    stored('4', 'Webbyråtjänster', { status: 'review', reason: 'aktivt DPS, ansökningsfrist saknas' }),
    stored('5', 'Webbyråtjänster', { status: 'review', reason: 'annan orsak' }),
    ...Array.from({ length: 12 }, (_, index) => stored(String(index + 10), 'Serverhårdvara', { status: 'open', reason: 'open' })),
  ];
  const result = rankEligibleTenders(input, config);
  expect(result.matches.map((item) => item.status.procedureId)).toEqual(['2', '1', '4']);
  expect(result.excluded).toHaveLength(10);
  expect(result.excluded.every((item) => item.status.assessment.status === 'open')).toBe(true);
});
