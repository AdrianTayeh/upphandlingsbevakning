import { describe, expect, it, vi } from 'vitest';
import { fetchTedCorrections, fetchTedNotices, fetchTedProcedureHistory, fetchTedPublications, type TedHttpClient } from './adapter.ts';

const publicationWindow = { from: '2026-11-01', through: '2026-11-30' };
const notice = (number: string) => ({
  'publication-number': number,
  'publication-date': '2026-11-05+01:00',
  'buyer-country': ['SWE'],
  'classification-cpv': ['72300000'],
});

describe('fetchTedCorrections', () => {
  it('batches validated procedure IDs and rejects query injection', async () => {
    const ids = Array.from({ length: 51 }, (_, index) =>
      `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`);
    const http = vi.fn<TedHttpClient>().mockImplementation(async () => page([], 0, 'end'));
    await expect(fetchTedCorrections(publicationWindow, 'procedure-identifier', ids, http)).resolves.toEqual([]);
    expect(http).toHaveBeenCalledTimes(2);
    const first = JSON.parse(String(http.mock.calls[0]?.[1].body)) as { query: string };
    expect(first.query).toContain(`procedure-identifier IN (${ids.slice(0, 50).join(' ')})`);
    await expect(fetchTedCorrections(publicationWindow, 'procedure-identifier', ['x) OR buyer-country = FRA'], http))
      .rejects.toThrow('Ogiltigt sökvärde');
    expect(http).toHaveBeenCalledTimes(2);
  });

  describe('fetchTedProcedureHistory', () => {
    it('searches all dates and validates procedure ownership', async () => {
      const id = '00000000-0000-4000-8000-000000000001';
      const http = vi.fn<TedHttpClient>()
        .mockResolvedValueOnce(page([{ ...notice('1-2026'), 'procedure-identifier': id }], 1, 'next'))
        .mockResolvedValueOnce(page([], 1, 'end'));
      expect(await fetchTedProcedureHistory([id], http)).toHaveLength(1);
      const request = JSON.parse(String(http.mock.calls[0]?.[1].body)) as { query: string; scope: string };
      expect(request.query).toBe(`procedure-identifier IN (${id})`);
      expect(request.scope).toBe('ALL');
      const unexpected = vi.fn<TedHttpClient>()
        .mockResolvedValueOnce(page([notice('2-2026')], 1, 'next'))
        .mockResolvedValueOnce(page([], 1, 'end'));
      await expect(fetchTedProcedureHistory([id], unexpected)).rejects.toThrow('proceduridentitet');
      await expect(fetchTedProcedureHistory(['x) OR buyer-country = FRA'], http)).rejects.toThrow('Ogiltigt');
    });
  });

  it('searches verified previous-publication references', async () => {
    const http = vi.fn<TedHttpClient>().mockResolvedValue(page([], 0, 'end'));
    await fetchTedCorrections(publicationWindow, 'change-notice-version-identifier', ['100001-2026'], http);
    const request = JSON.parse(String(http.mock.calls[0]?.[1].body)) as { query: string };
    expect(request.query).toContain('change-notice-version-identifier IN (100001-2026)');
  });
});
const page = (notices: unknown[], totalNoticeCount: number, iterationNextToken: string | null) =>
  Response.json({ notices, totalNoticeCount, timedOut: false, iterationNextToken });

describe('fetchTedPublications', () => {
  it('fetches exact publication numbers in batches and deduplicates inputs', async () => {
    const numbers = Array.from({ length: 51 }, (_, index) => `${index + 1}-2026`);
    const http = vi.fn<TedHttpClient>()
      .mockResolvedValueOnce(page(numbers.slice(0, 50).map(notice), 50, 'next'))
      .mockResolvedValueOnce(page([], 50, 'end'))
      .mockResolvedValueOnce(page([notice('51-2026')], 1, 'next'))
      .mockResolvedValueOnce(page([], 1, 'end'));
    const result = await fetchTedPublications([...numbers, '1-2026'], http);
    expect(result).toHaveLength(51);
    expect(JSON.parse(String(http.mock.calls[0]?.[1].body)).query)
      .toBe(`publication-number IN (${numbers.slice(0, 50).join(' ')})`);
  });

  it('rejects invalid numbers and missing or unexpected TED publications', async () => {
    const invalid = vi.fn<TedHttpClient>();
    await expect(fetchTedPublications(['1-2026) OR buyer-country = SWE'], invalid)).rejects.toThrow('Ogiltigt');
    expect(invalid).not.toHaveBeenCalled();
    const missing = vi.fn<TedHttpClient>().mockResolvedValueOnce(page([], 0, 'end'));
    await expect(fetchTedPublications(['1-2026'], missing)).rejects.toThrow('1-2026');
    const unexpected = vi.fn<TedHttpClient>()
      .mockResolvedValueOnce(page([notice('2-2026')], 1, 'next'))
      .mockResolvedValueOnce(page([], 1, 'end'));
    await expect(fetchTedPublications(['1-2026'], unexpected)).rejects.toThrow('inte efterfrågades');
  });
});

describe('fetchTedNotices', () => {
  it('fetches all pages with the frozen query and returns mapped tenders', async () => {
    const http = vi.fn<TedHttpClient>()
      .mockResolvedValueOnce(page([notice('1-2026')], 2, 'token-1'))
      .mockResolvedValueOnce(page([notice('2-2026')], 2, 'token-2'))
      .mockResolvedValueOnce(page([], 2, 'token-3'));
    const window = { ...publicationWindow };
    const result = fetchTedNotices(window, http);
    window.from = '2020-01-01';

    const tenders = await result;
    expect(tenders.map((tender) => tender.publicationNumber)).toEqual(['1-2026', '2-2026']);
    expect(tenders[0]).toMatchObject({
      source: 'ted',
      publicationDate: '2026-11-05+01:00',
      procedureId: null,
      buyerCountries: ['SWE'],
      cpvCodes: ['72300000'],
      deadlineDates: null,
    });
    expect(http).toHaveBeenCalledTimes(3);
    const requests = http.mock.calls.map(([url, init]) => {
      expect(url).toBe('https://api.ted.europa.eu/v3/notices/search');
      expect(init.method).toBe('POST');
      expect(init.headers).toEqual({ 'Content-Type': 'application/json' });
      expect(init.signal).toBeInstanceOf(AbortSignal);
      return JSON.parse(String(init.body)) as Record<string, unknown>;
    });
    expect(requests.map((request) => request.iterationNextToken)).toEqual([undefined, 'token-1', 'token-2']);
    for (const request of requests) {
      expect(request.query).toBe('buyer-country = SWE AND (classification-cpv = 72* OR classification-cpv = 7934*) AND publication-date >= 20261101 AND publication-date <= 20261130');
      expect(request.paginationMode).toBe('ITERATION');
      expect(request.scope).toBe('ALL');
      expect(request.limit).toBe(250);
      expect(request.fields).toContain('procedure-identifier');
      expect(request.fields).toContain('deadline-receipt-tender-date-lot');
      expect(request.fields).toContain('form-type');
      expect(request.fields).toContain('notice-type');
      expect(request.fields).toContain('deadline-receipt-request-date-lot');
      expect(request.fields).toContain('deadline-receipt-request-time-lot');
    }
  });

  it('returns an empty result for an empty first page, even when it has a token', async () => {
    const http = vi.fn<TedHttpClient>().mockResolvedValueOnce(page([], 0, 'last-token'));
    await expect(fetchTedNotices(publicationWindow, http)).resolves.toEqual([]);
    expect(http).toHaveBeenCalledTimes(1);
  });

  it.each([
    { from: '2026-02-30', through: '2026-03-01' },
    { from: '2026-12-01', through: '2026-11-30' },
    { from: '2026-11-01 OR buyer-country = FRA', through: '2026-11-30' },
  ])('rejects invalid date intervals before making a request', async (window) => {
    const http = vi.fn<TedHttpClient>();
    await expect(fetchTedNotices(window, http)).rejects.toThrow();
    expect(http).not.toHaveBeenCalled();
  });

  it('rejects a missing token after a nonempty page', async () => {
    const http = vi.fn<TedHttpClient>().mockResolvedValueOnce(page([notice('1-2026')], 1, null));
    await expect(fetchTedNotices(publicationWindow, http)).rejects.toThrow('saknar token');
  });

  it('rejects an iteration token that cycles back to an earlier one', async () => {
    const http = vi.fn<TedHttpClient>()
      .mockResolvedValueOnce(page([notice('1-2026')], 3, 'token-1'))
      .mockResolvedValueOnce(page([notice('2-2026')], 3, 'token-2'))
      .mockResolvedValueOnce(page([notice('3-2026')], 3, 'token-1'));
    await expect(fetchTedNotices(publicationWindow, http)).rejects.toThrow('upprepad pagineringstoken');
  });

  it('rejects an empty page before all advertised notices are received', async () => {
    const http = vi.fn<TedHttpClient>()
      .mockResolvedValueOnce(page([notice('1-2026')], 2, 'token-1'))
      .mockResolvedValueOnce(page([], 2, 'token-2'));
    await expect(fetchTedNotices(publicationWindow, http)).rejects.toThrow('1 av 2 annonser');
  });

  it('rejects changing counts, excess notices and repeated publications', async () => {
    const changing = vi.fn<TedHttpClient>()
      .mockResolvedValueOnce(page([notice('1-2026')], 2, 'token-1'))
      .mockResolvedValueOnce(page([], 3, 'token-2'));
    await expect(fetchTedNotices(publicationWindow, changing)).rejects.toThrow('olika totalantal');

    const excess = vi.fn<TedHttpClient>().mockResolvedValueOnce(page([notice('1-2026')], 0, 'token-1'));
    await expect(fetchTedNotices(publicationWindow, excess)).rejects.toThrow('fler annonser');

    const duplicate = vi.fn<TedHttpClient>()
      .mockResolvedValueOnce(page([notice('1-2026')], 2, 'token-1'))
      .mockResolvedValueOnce(page([notice('1-2026')], 2, 'token-2'));
    await expect(fetchTedNotices(publicationWindow, duplicate)).rejects.toThrow('flera gånger');
  });

  it('surfaces HTTP token errors after an earlier successful page', async () => {
    const http = vi.fn<TedHttpClient>()
      .mockResolvedValueOnce(page([notice('1-2026')], 2, 'token-1'))
      .mockResolvedValueOnce(new Response('invalid token', { status: 400 }));
    await expect(fetchTedNotices(publicationWindow, http)).rejects.toThrow('HTTP 400');
  });

  it('retries the same page after a rate limit and honors Retry-After', async () => {
    const http = vi.fn<TedHttpClient>()
      .mockResolvedValueOnce(page([notice('1-2026')], 1, 'token-1'))
      .mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '3' } }))
      .mockResolvedValueOnce(page([], 1, 'end'));
    const wait = vi.fn(async () => {});
    await expect(fetchTedNotices(publicationWindow, http, wait)).resolves.toHaveLength(1);
    expect(wait).toHaveBeenCalledWith(3000);
    expect(http.mock.calls[1]?.[1].body).toBe(http.mock.calls[2]?.[1].body);
  });

  it('stops after bounded retries and surfaces network failures', async () => {
    const rateLimited = vi.fn<TedHttpClient>().mockImplementation(async () => new Response(null, { status: 429 }));
    const wait = vi.fn(async () => {});
    await expect(fetchTedNotices(publicationWindow, rateLimited, wait)).rejects.toThrow('HTTP 429 efter tre återförsök');
    expect(rateLimited).toHaveBeenCalledTimes(4);
    expect(wait.mock.calls).toEqual([[2000], [4000], [8000]]);
    const network = vi.fn<TedHttpClient>().mockRejectedValueOnce(new Error('connection failed'));
    await expect(fetchTedNotices(publicationWindow, network)).rejects.toThrow('Nätverksfel');
  });

  it('does not retry before an excessive Retry-After delay', async () => {
    const http = vi.fn<TedHttpClient>().mockResolvedValueOnce(new Response(null, {
      status: 429, headers: { 'Retry-After': '120' },
    }));
    const wait = vi.fn(async () => {});
    await expect(fetchTedNotices(publicationWindow, http, wait)).rejects.toThrow('120');
    expect(http).toHaveBeenCalledTimes(1);
    expect(wait).not.toHaveBeenCalled();
  });
  it('surfaces transport and API timeouts', async () => {
    const transport = vi.fn<TedHttpClient>().mockRejectedValueOnce(new DOMException('timeout', 'TimeoutError'));
    await expect(fetchTedNotices(publicationWindow, transport)).rejects.toThrow('tog för lång tid');
    const api = vi.fn<TedHttpClient>().mockResolvedValueOnce(Response.json({
      notices: [], totalNoticeCount: 0, timedOut: true, iterationNextToken: null,
    }));
    await expect(fetchTedNotices(publicationWindow, api)).rejects.toThrow('rapporterade timeout');
  });

  it('rejects malformed JSON and invalid TED response data', async () => {
    const json = vi.fn<TedHttpClient>().mockResolvedValueOnce(new Response('{'));
    await expect(fetchTedNotices(publicationWindow, json)).rejects.toThrow('ogiltig JSON');
    const invalid = vi.fn<TedHttpClient>().mockResolvedValueOnce(page([{ ...notice('1-2026'), 'buyer-country': 'SWE' }], 1, 'token-1'));
    await expect(fetchTedNotices(publicationWindow, invalid)).rejects.toThrow('notices.0.buyer-country');
  });
});
