import { z } from 'zod';
import type { SaveTenderResult } from './db/repository.ts';
import { comparePublicationOrder, type ManualReviewReason } from './db/publication-state.ts';
import { publicationWindow } from './options.ts';
import { evaluateTenderRelevance, type Tender } from './tender.ts';

export interface PublicationWindow {
  from: string;
  through: string;
}

export interface MonitorEntry {
  tender: Tender;
  result: SaveTenderResult | null;
}

export interface MonitorReport {
  window: PublicationWindow;
  fetchedCount: number;
  excludedCount: number;
  entries: MonitorEntry[];
}

export interface MonitorDependencies {
  fetchNotices: (window: PublicationWindow) => Promise<Tender[]>;
  isKnownCorrection?: (tender: Tender) => boolean;
  withTransaction: (
    work: (saveTender: (tender: Tender) => Promise<SaveTenderResult>) => Promise<MonitorReport>,
  ) => Promise<MonitorReport>;
}

const reviewLabels: Record<ManualReviewReason, string> = {
  'same-day-publication-number-fallback': 'samma-dagsordning med publikationsnummer',
  'same-day-publication-number-tie': 'oavgjord samma-dagsordning',
  'deadline-field-missing': 'fristfält saknas i uppdatering',
  'deadline-removal-unverified': 'fristborttagning behöver verifieras',
  'notice-cancel-not-procedure-cancel': 'annonskod för avbrytning behöver granskas',
};

function isPresent(value: string | null | undefined): boolean {
  return value !== null && value !== undefined && value.trim().length > 0;
}

function titleOf(tender: Tender): string {
  if (!tender.title) return 'Okänd titel';
  return (isPresent(tender.title.swe) ? tender.title.swe : undefined)
    ?? Object.values(tender.title).find(isPresent)
    ?? 'Okänd titel';
}

function buyerOf(tender: Tender): string {
  if (!tender.buyerNames) return 'Okänd köpare';
  const names = tender.buyerNames.swe?.length
    ? tender.buyerNames.swe
    : Object.values(tender.buyerNames).find((values) => values.length > 0);
  return names?.[0] ?? 'Okänd köpare';
}

function datePart(value: string): string {
  const date = value.slice(0, 10);
  const parsed = z.iso.date().safeParse(date);
  if (!parsed.success) throw new Error(`Ogiltigt fristdatum i Tender-data: ${value}`);
  return parsed.data;
}

function formatDeadline(dates: string[] | null, times: string[] | null, today: string): string {
  if (!dates?.length) {
    return times?.length
      ? `Fristdatum saknas; okopplade tider: ${times.join(', ')}`
      : 'Frist saknas';
  }

  const orderedDates = [...new Set(dates.map(datePart))].sort();
  const nextDate = orderedDates.find((date) => date >= today);
  if (!nextDate) return `Endast passerade frister: ${orderedDates.join(', ')}`;

  const label = nextDate === today
    ? 'Närmsta fristdatum (idag; tid ej säkert kopplad)'
    : 'Närmsta fristdatum (tid ej säkert kopplad)';
  return `${label}: ${nextDate}${times?.length ? `; okopplade tider: ${times.join(', ')}` : ''}`;
}

function formatValues(values: string[] | null): string {
  if (values === null) return 'okänt';
  const normalized = [...new Set(values)].sort();
  return normalized.length ? normalized.join(', ') : 'inga';
}

function isNewTender(result: SaveTenderResult): boolean {
  return result.status === 'inserted'
    || result.status === 'reference-unresolved'
    || result.status === 'reference-conflict'
    || (result.status === 'reference-linked' && result.publicationStatus === 'inserted');
}

function changedDeadlines(result: SaveTenderResult): boolean {
  return (result.status === 'updated' || result.status === 'reference-linked')
    && result.deadlineChanged;
}

function manualReviewReasons(result: SaveTenderResult): ManualReviewReason[] {
  return 'manualReview' in result ? result.manualReview : [];
}

function incompleteFields(tender: Tender): string[] {
  const fields: string[] = [];
  if (!tender.title || !Object.values(tender.title).some(isPresent)) fields.push('titel');
  if (!tender.buyerNames || !Object.values(tender.buyerNames).some((names) => names.length > 0)) {
    fields.push('köpare');
  }
  if (!tender.buyerCountries?.length) fields.push('köparland');
  if (!tender.cpvCodes?.length) fields.push('CPV');
  if (!tender.deadlineDates?.length) fields.push('fristdatum');
  return fields;
}

export async function runMonitor(
  window: PublicationWindow,
  dependencies: MonitorDependencies,
): Promise<MonitorReport> {
  const notices = await dependencies.fetchNotices(window);
  const orderedNotices = [...notices].sort((left, right) => {
    const { order } = comparePublicationOrder(left, right);
    return order === 'newer' ? -1 : order === 'older' ? 1 : 0;
  });
  return dependencies.withTransaction(async (saveTender) => {
    const entries: MonitorEntry[] = [];
    let excludedCount = 0;

    for (const tender of orderedNotices) {
      const relevance = evaluateTenderRelevance(tender);
      const knownCorrection = relevance.status === 'no-match'
        && (dependencies.isKnownCorrection?.(tender) ?? false);
      if (relevance.status === 'no-match' && !knownCorrection) {
        excludedCount += 1;
        entries.push({ tender, result: null });
        continue;
      }
      const result = await saveTender(tender);
      if (knownCorrection && (
        result.status === 'inserted'
        || result.status === 'reference-unresolved'
        || result.status === 'reference-conflict'
      )) {
        throw new Error(`Rättelsen ${tender.publicationNumber} kunde inte säkert kopplas till en känd upphandling.`);
      }
      entries.push({ tender, result });
    }

    return { window: { ...window }, fetchedCount: notices.length, excludedCount, entries };
  });
}

export function formatMonitorReport(report: MonitorReport, now: Date): string {
  const today = publicationWindow(1, now).through;
  const newEntries = report.entries.filter((entry) => entry.result && isNewTender(entry.result));
  const changedEntries = report.entries.filter((entry) => entry.result && changedDeadlines(entry.result));
  const processedEntries = report.entries.filter((entry) => entry.result !== null);
  const missingProcedureIds = report.entries.filter((entry) => entry.tender.procedureId === null).length;
  const incompleteCounts = new Map<string, number>();
  const reviewCounts = new Map<ManualReviewReason, number>();
  let sameDayFallbacks = 0;
  let sameDayTies = 0;
  let unresolvedReferences = 0;
  let conflictingReferences = 0;
  let identityConflicts = 0;
  let duplicates = 0;

  for (const entry of report.entries) {
    for (const field of incompleteFields(entry.tender)) {
      incompleteCounts.set(field, (incompleteCounts.get(field) ?? 0) + 1);
    }
    if (!entry.result) continue;

    if (entry.result.status === 'reference-unresolved') unresolvedReferences += 1;
    if (entry.result.status === 'reference-conflict') conflictingReferences += 1;
    if (entry.result.status === 'identity-conflict') identityConflicts += 1;
    if (entry.result.status === 'duplicate') duplicates += 1;

    for (const reason of manualReviewReasons(entry.result)) {
      reviewCounts.set(reason, (reviewCounts.get(reason) ?? 0) + 1);
      if (reason === 'same-day-publication-number-fallback') sameDayFallbacks += 1;
      if (reason === 'same-day-publication-number-tie') sameDayTies += 1;
    }
  }

  const lines = [
    `Publiceringsintervall: ${report.window.from}–${report.window.through} (Europe/Stockholm)`,
    `Hämtade: ${report.fetchedCount}; behandlade: ${processedEntries.length}; filtrerade bort: ${report.excludedCount}; dubbletter: ${duplicates}`,
    `Nya upphandlingar: ${newEntries.length}`,
  ];

  for (const entry of newEntries) {
    lines.push(
      `  NY: ${titleOf(entry.tender)}`,
      `    Köpare: ${buyerOf(entry.tender)}; procedur-ID: ${entry.tender.procedureId ?? 'saknas'}`,
      `    ${formatDeadline(entry.tender.deadlineDates, entry.tender.deadlineTimes, today)}`,
    );
  }

  lines.push(`Ändrade frister: ${changedEntries.length}`);
  for (const entry of changedEntries) {
    const result = entry.result;
    if (
      !result
      || (result.status !== 'updated' && result.status !== 'reference-linked')
      || !result.deadlineChange
    ) continue;
    lines.push(
      `  ÄNDRAD FRIST: ${titleOf(entry.tender)}; procedur-ID: ${entry.tender.procedureId ?? 'saknas'}`,
      `    Datum: ${formatValues(result.deadlineChange.previousDates)} → ${formatValues(result.deadlineChange.currentDates)}`,
      `    Tider (ej kopplade till datum): ${formatValues(result.deadlineChange.previousTimes)} → ${formatValues(result.deadlineChange.currentTimes)}`,
    );
  }

  lines.push(
    `Saknade procedur-ID: ${missingProcedureIds}`,
    `Samma-dagsordning: numerisk reservordning ${sameDayFallbacks}; oavgjorda konflikter ${sameDayTies}`,
  );
  const incompleteSummary = [...incompleteCounts]
    .map(([field, count]) => `${field}: ${count}`)
    .join(', ');
  lines.push(`Ofullständiga fält: ${incompleteSummary || 'inga'}`);

  const reviewSummary = [...reviewCounts]
    .map(([reason, count]) => `${reviewLabels[reason]}: ${count}`)
    .concat([
      ...(unresolvedReferences ? [`olöst referens: ${unresolvedReferences}`] : []),
      ...(conflictingReferences ? [`motstridig referens: ${conflictingReferences}`] : []),
    ]);
  lines.push(`Manuell granskning: ${reviewSummary.join(', ') || 'inga'}`);
  for (const entry of report.entries) {
    if (!entry.result) continue;
    const reasons = manualReviewReasons(entry.result).map((reason) => reviewLabels[reason]);
    if (entry.result.status === 'reference-unresolved') reasons.push('olöst föregående referens');
    if (entry.result.status === 'reference-conflict') reasons.push('motstridig föregående referens');
    if (reasons.length) {
      lines.push(`  ${entry.tender.publicationNumber}: ${reasons.join('; ')}`);
    }
  }
  if (identityConflicts) {
    lines.push(`Identitetskonflikter: ${identityConflicts}; körningen kräver åtgärd.`);
    for (const entry of report.entries) {
      if (entry.result?.status === 'identity-conflict') {
        lines.push(`  ${entry.result.publicationNumber}: ${entry.result.reason}`);
      }
    }
  } else {
    lines.push('Körning slutförd.');
  }
  return lines.join('\n');
}

export function monitorExitCode(report: MonitorReport): number {
  return report.entries.some((entry) => entry.result?.status === 'identity-conflict') ? 1 : 0;
}
