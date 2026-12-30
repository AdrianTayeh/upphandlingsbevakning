export interface Tender {
  source: string;
  procedureId: string | null;
  publicationNumber: string;
  publicationDate: string;
  noticeId: string | null;
  noticeVersion: number | null;
  previousNoticeReference: string | null;
  changeReason: string | null;
  title: Record<string, string> | null;
  buyerNames: Record<string, string[]> | null;
  buyerCountries: string[] | null;
  cpvCodes: string[] | null;
  deadlineDates: string[] | null;
  deadlineTimes: string[] | null;
  noticeLinks: Record<string, string> | null;
}

export type TenderRelevance =
  | { status: 'match' }
  | { status: 'no-match' }
  | { status: 'unknown'; missing: ('buyerCountries' | 'cpvCodes')[] };

export function evaluateTenderRelevance(
  tender: Pick<Tender, 'buyerCountries' | 'cpvCodes'>,
): TenderRelevance {
  const countries = tender.buyerCountries;
  const codes = tender.cpvCodes;

  if (countries?.length && !countries.includes('SWE')) {
    return { status: 'no-match' };
  }
  if (codes?.length && !codes.some((code) => code.startsWith('72') || code.startsWith('7934'))) {
    return { status: 'no-match' };
  }

  const missing: ('buyerCountries' | 'cpvCodes')[] = [];
  if (!countries?.length) missing.push('buyerCountries');
  if (!codes?.length) missing.push('cpvCodes');

  return missing.length ? { status: 'unknown', missing } : { status: 'match' };
}
