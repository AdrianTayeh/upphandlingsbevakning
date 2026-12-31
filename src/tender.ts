export interface Tender {
  source: string;
  procedureId: string | null;
  publicationNumber: string;
  publicationDate: string;
  noticeId: string | null;
  noticeVersion: number | null;
  previousNoticeReference: string | null;
  changeReason: string | null;
  formType: string | null;
  noticeType: string | null;
  title: Record<string, string> | null;
  buyerNames: Record<string, string[]> | null;
  buyerCountries: string[] | null;
  cpvCodes: string[] | null;
  deadlineDates: string[] | null;
  deadlineTimes: string[] | null;
  applicationDeadlineDates: string[] | null;
  applicationDeadlineTimes: string[] | null;
  noticeLinks: Record<string, string> | null;
}

export type TenderRelevance =
  | { status: 'match' }
  | { status: 'no-match' }
  | { status: 'unknown'; missing: ('buyerCountries' | 'cpvCodes')[] };

export type IncompleteTenderField = 'title' | 'buyer' | 'buyer-country' | 'cpv' | 'deadline';

export function incompleteTenderFields(tender: Tender): IncompleteTenderField[] {
  const fields: IncompleteTenderField[] = [];
  if (!tender.title || !Object.values(tender.title).some((value) => value.trim().length > 0)) fields.push('title');
  if (!tender.buyerNames || !Object.values(tender.buyerNames).some((names) => names.length > 0)) fields.push('buyer');
  if (!tender.buyerCountries?.length) fields.push('buyer-country');
  if (!tender.cpvCodes?.length) fields.push('cpv');
  if (!tender.deadlineDates?.length && !tender.applicationDeadlineDates?.length) fields.push('deadline');
  return fields;
}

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
