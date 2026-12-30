import { describe, expect, it } from 'vitest';
import { evaluateTenderRelevance } from './tender.ts';

describe('evaluateTenderRelevance', () => {
  it.each([
    ['72000000'],
    ['72999999'],
    ['79340000'],
    ['79349999'],
  ])('matches a Swedish buyer and CPV code %s', (code) => {
    expect(evaluateTenderRelevance({ buyerCountries: ['SWE'], cpvCodes: [code] })).toEqual({
      status: 'match',
    });
  });

  it('accepts any matching country and code among multiple values', () => {
    expect(evaluateTenderRelevance({
      buyerCountries: ['DNK', 'SWE'],
      cpvCodes: ['79330000', '72200000'],
    })).toEqual({ status: 'match' });
  });

  it.each(['71000000', '73000000', '79330000', '79350000'])(
    'does not match adjacent CPV code %s',
    (code) => {
      expect(evaluateTenderRelevance({ buyerCountries: ['SWE'], cpvCodes: [code] })).toEqual({
        status: 'no-match',
      });
    },
  );

  it('does not match a buyer outside Sweden', () => {
    expect(evaluateTenderRelevance({ buyerCountries: ['DNK'], cpvCodes: ['72000000'] })).toEqual({
      status: 'no-match',
    });
  });

  it('reports absent or empty classification fields as unknown', () => {
    expect(evaluateTenderRelevance({ buyerCountries: null, cpvCodes: ['72000000'] })).toEqual({
      status: 'unknown',
      missing: ['buyerCountries'],
    });
    expect(evaluateTenderRelevance({ buyerCountries: ['SWE'], cpvCodes: [] })).toEqual({
      status: 'unknown',
      missing: ['cpvCodes'],
    });
    expect(evaluateTenderRelevance({ buyerCountries: [], cpvCodes: null })).toEqual({
      status: 'unknown',
      missing: ['buyerCountries', 'cpvCodes'],
    });
  });

  it('returns no-match when a known field rules out a match', () => {
    expect(evaluateTenderRelevance({ buyerCountries: ['DNK'], cpvCodes: null })).toEqual({
      status: 'no-match',
    });
    expect(evaluateTenderRelevance({ buyerCountries: null, cpvCodes: ['73000000'] })).toEqual({
      status: 'no-match',
    });
  });
});
