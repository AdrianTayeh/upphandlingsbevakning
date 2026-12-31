import type { Tender } from '../tender.ts';
import { tedNoticeSchema } from './schema.ts';

export function mapTedNotice(input: unknown): Tender {
  const notice = tedNoticeSchema.parse(input);

  return {
    source: 'ted',
    procedureId: notice['procedure-identifier'] ?? null,
    publicationNumber: notice['publication-number'],
    publicationDate: notice['publication-date'],
    noticeId: notice['notice-identifier'] ?? null,
    noticeVersion: notice['notice-version'] ?? null,
    previousNoticeReference: notice['change-notice-version-identifier'] ?? null,
    changeReason: notice['change-reason-code'] ?? null,
    formType: notice['form-type'] ?? null,
    noticeType: notice['notice-type'] ?? null,
    title: notice['title-proc'] ?? null,
    buyerNames: notice['buyer-name'] ?? null,
    buyerCountries: notice['buyer-country'] ?? null,
    cpvCodes: notice['classification-cpv'] ?? null,
    deadlineDates: notice['deadline-receipt-tender-date-lot'] ?? null,
    deadlineTimes: notice['deadline-receipt-tender-time-lot'] ?? null,
    applicationDeadlineDates: notice['deadline-receipt-request-date-lot'] ?? null,
    applicationDeadlineTimes: notice['deadline-receipt-request-time-lot'] ?? null,
    noticeLinks: notice.links?.html ?? null,
  };
}
