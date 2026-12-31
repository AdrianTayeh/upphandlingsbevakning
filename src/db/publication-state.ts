import { z } from 'zod';
import type { Tender } from '../tender.ts';

export type ManualReviewReason =
  | 'same-day-publication-number-fallback'
  | 'same-day-publication-number-tie'
  | 'deadline-field-missing'
  | 'deadline-removal-unverified'
  | 'application-deadline-changed'
  | 'notice-cancel-not-procedure-cancel';

export type PublicationOrder =
  | { order: 'older'; sameDayFallback: boolean }
  | { order: 'same'; sameDayFallback: boolean }
  | { order: 'newer'; sameDayFallback: boolean };

export function getPublicationReviewReasons(incoming: Tender): ManualReviewReason[] {
  return incoming.changeReason === 'cancel' || incoming.changeReason === 'cancel-intent'
    ? ['notice-cancel-not-procedure-cancel']
    : [];
}

function publicationDay(value: string): string {
  const day = value.slice(0, 10);
  if (!z.iso.date().safeParse(day).success) {
    throw new Error(`Ogiltigt publiceringsdatum: ${value}`);
  }
  return day;
}

function publicationNumberParts(value: string): { serial: bigint; year: number } {
  const match = /^([0-9]+)-([0-9]{4})$/.exec(value);
  if (!match?.[1] || !match[2]) {
    throw new Error(`Ogiltigt publikationsnummer: ${value}`);
  }
  return { serial: BigInt(match[1]), year: Number(match[2]) };
}

function compareNumbers(left: string, right: string): number {
  const a = publicationNumberParts(left);
  const b = publicationNumberParts(right);
  if (a.year !== b.year) return a.year < b.year ? -1 : 1;
  if (a.serial === b.serial) return 0;
  return a.serial < b.serial ? -1 : 1;
}

export function comparePublicationOrder(
  current: Pick<Tender, 'publicationDate' | 'publicationNumber'>,
  incoming: Pick<Tender, 'publicationDate' | 'publicationNumber'>,
): PublicationOrder {
  const currentDay = publicationDay(current.publicationDate);
  const incomingDay = publicationDay(incoming.publicationDate);
  if (incomingDay < currentDay) return { order: 'older', sameDayFallback: false };
  if (incomingDay > currentDay) return { order: 'newer', sameDayFallback: false };

  const comparison = compareNumbers(incoming.publicationNumber, current.publicationNumber);
  if (comparison < 0) return { order: 'older', sameDayFallback: true };
  if (comparison > 0) return { order: 'newer', sameDayFallback: true };
  return { order: 'same', sameDayFallback: true };
}

function normalizeSet(values: string[]): string[] {
  return [...new Set(values)].sort();
}

function sameSet(left: string[], right: string[]): boolean {
  const a = normalizeSet(left);
  const b = normalizeSet(right);
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function mergeDeadlines(
  current: string[] | null,
  incoming: string[] | null,
  manualReview: Set<ManualReviewReason>,
): string[] | null {
  if (incoming === null) {
    if (current?.length) manualReview.add('deadline-field-missing');
    return current;
  }
  if (incoming.length === 0 && current?.length) {
    manualReview.add('deadline-removal-unverified');
    return current;
  }
  return incoming;
}

export interface MergedPublicationState {
  data: Tender;
  deadlineChanged: boolean;
  manualReview: ManualReviewReason[];
  previousDeadlineDates: string[] | null;
  previousDeadlineTimes: string[] | null;
}

export function mergePublicationState(
  current: Tender | null,
  previousDeadlines: { dates: string[] | null; times: string[] | null },
  incoming: Tender,
): MergedPublicationState {
  const oldDates = current ? current.deadlineDates : previousDeadlines.dates;
  const oldTimes = current ? current.deadlineTimes : previousDeadlines.times;
  const manualReview = new Set<ManualReviewReason>();

  const deadlineDates = mergeDeadlines(oldDates, incoming.deadlineDates, manualReview);
  const deadlineTimes = mergeDeadlines(oldTimes, incoming.deadlineTimes, manualReview);
  const applicationDeadlineDates = mergeDeadlines(
    current?.applicationDeadlineDates ?? null, incoming.applicationDeadlineDates, manualReview,
  );
  const applicationDeadlineTimes = mergeDeadlines(
    current?.applicationDeadlineTimes ?? null, incoming.applicationDeadlineTimes, manualReview,
  );
  if (
    current?.applicationDeadlineDates != null && applicationDeadlineDates !== null
      && !sameSet(current.applicationDeadlineDates, applicationDeadlineDates)
    || current?.applicationDeadlineTimes != null && applicationDeadlineTimes !== null
      && !sameSet(current.applicationDeadlineTimes, applicationDeadlineTimes)
  ) {
    manualReview.add('application-deadline-changed');
  }
  const deadlineChanged =
    oldDates !== null && deadlineDates !== null && !sameSet(oldDates, deadlineDates)
    || oldTimes !== null && deadlineTimes !== null && !sameSet(oldTimes, deadlineTimes);

  for (const reason of getPublicationReviewReasons(incoming)) manualReview.add(reason);

  const data: Tender = {
    source: incoming.source,
    procedureId: incoming.procedureId ?? current?.procedureId ?? null,
    publicationNumber: incoming.publicationNumber,
    publicationDate: incoming.publicationDate,
    noticeId: incoming.noticeId ?? current?.noticeId ?? null,
    noticeVersion: incoming.noticeVersion ?? current?.noticeVersion ?? null,
    previousNoticeReference: incoming.previousNoticeReference,
    changeReason: incoming.changeReason,
    formType: incoming.formType,
    noticeType: incoming.noticeType,
    title: incoming.title ?? current?.title ?? null,
    buyerNames: incoming.buyerNames ?? current?.buyerNames ?? null,
    buyerCountries: incoming.buyerCountries ?? current?.buyerCountries ?? null,
    cpvCodes: incoming.cpvCodes ?? current?.cpvCodes ?? null,
    deadlineDates,
    deadlineTimes,
    applicationDeadlineDates,
    applicationDeadlineTimes,
    noticeLinks: incoming.noticeLinks ?? current?.noticeLinks ?? null,
  };

  return {
    data,
    deadlineChanged,
    manualReview: [...manualReview],
    previousDeadlineDates: deadlineChanged ? oldDates : null,
    previousDeadlineTimes: deadlineChanged ? oldTimes : null,
  };
}
