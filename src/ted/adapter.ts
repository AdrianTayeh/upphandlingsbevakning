import { z } from 'zod';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Tender } from '../tender.ts';
import { mapTedNotice } from './map.ts';
import { tedSearchResponseSchema } from './schema.ts';
import { rateLimitDelay } from './rate-limit.ts';

const endpoint = 'https://api.ted.europa.eu/v3/notices/search';
const fields = [
  'procedure-identifier',
  'publication-number',
  'publication-date',
  'notice-identifier',
  'notice-version',
  'change-notice-version-identifier',
  'change-reason-code',
  'form-type',
  'notice-type',
  'title-proc',
  'buyer-name',
  'buyer-country',
  'classification-cpv',
  'deadline-receipt-tender-date-lot',
  'deadline-receipt-tender-time-lot',
  'deadline-receipt-request-date-lot',
  'deadline-receipt-request-time-lot',
];
const windowSchema = z.object({
  from: z.iso.date(),
  through: z.iso.date(),
}).refine(({ from, through }) => from <= through, {
  message: 'Startdatum måste vara före eller samma dag som slutdatum.',
});

export type TedHttpClient = (url: string, init: RequestInit) => Promise<Response>;

const procedureIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const referencePattern = /^(?:\d+-\d{4}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-\d+)$/i;

export function isSearchableTedProcedureId(value: string): boolean {
  return procedureIdPattern.test(value);
}

export function isSearchableTedReference(value: string): boolean {
  return referencePattern.test(value);
}

function dateQuery(window: { from: string; through: string }): string {
  const { from, through } = windowSchema.parse(window);
  return `publication-date >= ${from.replaceAll('-', '')} AND publication-date <= ${through.replaceAll('-', '')}`;
}

export async function fetchTedNotices(
  window: { from: string; through: string },
  http: TedHttpClient = fetch,
  wait: (milliseconds: number) => Promise<void> = sleep,
): Promise<Tender[]> {
  const query = `buyer-country = SWE AND (classification-cpv = 72* OR classification-cpv = 7934*) AND ${dateQuery(window)}`;
  return searchTed(query, http, wait);
}

export async function fetchTedCorrections(
  window: { from: string; through: string },
  field: 'procedure-identifier' | 'change-notice-version-identifier',
  values: string[],
  http: TedHttpClient = fetch,
): Promise<Tender[]> {
  const dates = dateQuery(window);
  const valid = field === 'procedure-identifier' ? isSearchableTedProcedureId : isSearchableTedReference;
  if (!values.every(valid)) throw new Error(`Ogiltigt sökvärde för TED-fältet ${field}.`);
  const notices: Tender[] = [];
  const unique = [...new Set(values)];
  for (let index = 0; index < unique.length; index += 50) {
    const batch = unique.slice(index, index + 50);
    notices.push(...await searchTed(`${field} IN (${batch.join(' ')}) AND ${dates}`, http));
  }
  return notices;
}

export async function fetchTedPublications(
  publicationNumbers: string[],
  http: TedHttpClient = fetch,
): Promise<Tender[]> {
  if (!publicationNumbers.every((number) => /^\d+-\d{4}$/.test(number))) {
    throw new Error('Ogiltigt TED-publikationsnummer.');
  }
  const notices: Tender[] = [];
  const unique = [...new Set(publicationNumbers)];
  for (let index = 0; index < unique.length; index += 50) {
    const batch = unique.slice(index, index + 50);
    const requested = new Set(batch);
    const found = await searchTed(`publication-number IN (${batch.join(' ')})`, http);
    if (found.some((notice) => !requested.has(notice.publicationNumber))) {
      throw new Error('TED returnerade en publikation som inte efterfrågades.');
    }
    const returned = new Set(found.map((notice) => notice.publicationNumber));
    const missing = batch.filter((number) => !returned.has(number));
    if (missing.length) {
      throw new Error(`TED saknar efterfrågade publikationer: ${missing.join(', ')}`);
    }
    notices.push(...found);
  }
  return notices;
}

export async function fetchTedProcedureHistory(
  procedureIds: string[],
  http: TedHttpClient = fetch,
): Promise<Tender[]> {
  if (!procedureIds.every(isSearchableTedProcedureId)) {
    throw new Error('Ogiltigt TED-procedur-ID vid historiksökning.');
  }
  const notices: Tender[] = [];
  const unique = [...new Set(procedureIds.map((id) => id.toLowerCase()))];
  for (let index = 0; index < unique.length; index += 50) {
    const batch = unique.slice(index, index + 50);
    const requested = new Set(batch);
    const found = await searchTed(`procedure-identifier IN (${batch.join(' ')})`, http);
    if (found.some((notice) => notice.procedureId === null
      || !requested.has(notice.procedureId.toLowerCase()))) {
      throw new Error('TED returnerade en publikation utan begärd proceduridentitet.');
    }
    notices.push(...found);
  }
  return notices;
}

async function searchTed(
  query: string,
  http: TedHttpClient,
  wait: (milliseconds: number) => Promise<void> = sleep,
): Promise<Tender[]> {
  const notices: Tender[] = [];
  const seenTokens = new Set<string>();
  const seenPublications = new Set<string>();
  let token: string | undefined;
  let expectedCount: number | undefined;

  while (true) {
    let response: Response | undefined;
    let signal: AbortSignal | undefined;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      signal = AbortSignal.timeout(30_000);
      try {
        response = await http(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            query,
            fields,
            scope: 'ALL',
            paginationMode: 'ITERATION',
            limit: 250,
            ...(token === undefined ? {} : { iterationNextToken: token }),
          }),
          signal,
        });
      } catch (error) {
        const timedOut = signal.aborted || (error instanceof Error && error.name === 'TimeoutError');
        throw new Error(timedOut ? 'TED-anropet tog för lång tid.' : 'Nätverksfel vid TED-anrop.', { cause: error });
      }
      if (response.status !== 429 || attempt === 3) break;
      await response.body?.cancel();
      const delay = rateLimitDelay(response, attempt);
      console.error(`TED svarade HTTP 429; försöker igen om ${delay / 1000} sekunder (${attempt + 1}/3).`);
      await wait(delay);
    }

    if (!response || !signal) throw new Error('TED-anropet gav inget svar.');
    if (response.status === 429) {
      await response.body?.cancel();
      throw new Error('TED-anropet misslyckades med HTTP 429 efter tre återförsök. Vänta och försök igen.');
    }
    if (!response.ok) {
      throw new Error(`TED-anropet misslyckades med HTTP ${response.status}.`);
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch (error) {
      const message = signal.aborted || (error instanceof Error && error.name === 'TimeoutError')
        ? 'TED-svaret tog för lång tid.'
        : error instanceof SyntaxError
          ? 'TED-svaret innehåller ogiltig JSON.'
          : 'Nätverksfel vid läsning av TED-svaret.';
      throw new Error(message, { cause: error });
    }

    const parsed = tedSearchResponseSchema.safeParse(payload);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const details = issue ? ` ${issue.path.join('.') || 'svar'}: ${issue.message}` : '';
      throw new Error(`TED-svaret har ogiltigt format.${details}`, { cause: parsed.error });
    }
    const page = parsed.data;
    if (page.timedOut) {
      throw new Error('TED rapporterade timeout under sökningen.');
    }
    expectedCount ??= page.totalNoticeCount;
    if (page.totalNoticeCount !== expectedCount) {
      throw new Error('TED rapporterade olika totalantal under pagineringen.');
    }

    if (page.notices.length === 0) {
      if (notices.length !== expectedCount) {
        throw new Error(`TED-pagineringen avbröts: ${notices.length} av ${expectedCount} annonser hämtades.`);
      }
      return notices;
    }

    for (const notice of page.notices) {
      if (seenPublications.has(notice['publication-number'])) {
        throw new Error(`TED returnerade publikationsnummer ${notice['publication-number']} flera gånger.`);
      }
      seenPublications.add(notice['publication-number']);
      notices.push(mapTedNotice(notice));
    }
    if (notices.length > expectedCount) {
      throw new Error('TED returnerade fler annonser än det rapporterade totalantalet.');
    }
    if (!page.iterationNextToken) {
      throw new Error('TED-svaret saknar token för nästa sida.');
    }
    if (seenTokens.has(page.iterationNextToken)) {
      throw new Error('TED returnerade en upprepad pagineringstoken.');
    }
    seenTokens.add(page.iterationNextToken);
    token = page.iterationNextToken;
  }
}
