import { comparePublicationOrder } from './db/publication-state.ts';
import type { Tender } from './tender.ts';
import type { LotDeadline, StatusXml } from './ted/status-xml.ts';

export type TenderStatus = 'open' | 'closed' | 'review' | 'not-tenderable';

export interface StatusPublication {
  tender: Tender;
  xml: StatusXml | null;
}

export interface StatusAssessment {
  status: TenderStatus;
  reason: string;
  nextDeadline?: { instant: string; display: string };
}

export const activeDpsReviewReason = 'aktivt DPS, ansökningsfrist saknas' as const;

export function assessDpsWithoutCompetition(publications: StatusPublication[]): 'active' | 'none' | 'uncertain' {
  const active = new Set<string>();
  const terminated = new Set<string>();
  let uncertain = false;
  for (const { tender, xml } of publications) {
    if (tender.noticeType !== 'can-standard' && tender.noticeType !== 'can-social') continue;
    if (!xml) {
      uncertain = true;
      continue;
    }
    if (xml.lots.some((lot) => (lot.applicationDeadlines?.length ?? 0) > 0)) uncertain = true;
    if (xml.lots.some((lot) => lot.dps === 'yes' && !xml.results.some((result) =>
      result.lotId === lot.id && typeof result.dpsTerminated === 'boolean'))) uncertain = true;
    for (const result of xml.results) {
      if (result.dpsTerminated === null || result.dpsTerminated === undefined) continue;
      const lot = xml.lots.find((item) => item.id === result.lotId);
      if (!lot || lot.dps !== 'yes') {
        uncertain = true;
        continue;
      }
      (result.dpsTerminated ? terminated : active).add(lot.id);
    }
  }
  if ([...active].some((id) => terminated.has(id))) uncertain = true;
  return uncertain ? 'uncertain' : active.size ? 'active' : 'none';
}

type DeadlineState = 'future' | 'past' | 'unknown';

function deadlineInstant(deadline: LotDeadline): number | null {
  if (deadline.date === null) return null;
  const date = deadline.date.slice(0, 10);
  const dateZone = deadline.date.slice(10);
  const timeZone = deadline.time?.match(/(Z|[+-]\d{2}:\d{2})$/)?.[1] ?? '';
  if (dateZone && timeZone && dateZone !== timeZone
    && !(['Z', '+00:00'].includes(dateZone) && ['Z', '+00:00'].includes(timeZone))) {
    return null;
  }
  const zone = timeZone || dateZone;
  if (!zone) return null;
  if (deadline.time) {
    const time = timeZone ? deadline.time : `${deadline.time}${zone}`;
    const instant = Date.parse(`${date}T${time}`);
    return Number.isFinite(instant) ? instant : null;
  }
  const end = Date.parse(`${date}T23:59:59.999${zone}`);
  return Number.isFinite(end) ? end : null;
}

function deadlineState(deadline: LotDeadline, now: Date): DeadlineState {
  const instant = deadlineInstant(deadline);
  if (instant === null || deadline.date === null) return 'unknown';
  if (deadline.time) return instant > now.getTime() ? 'future' : 'past';
  const date = deadline.date.slice(0, 10);
  const zone = deadline.date.slice(10);
  const start = Date.parse(`${date}T00:00:00${zone}`);
  if (!Number.isFinite(start)) return 'unknown';
  if (now.getTime() < start) return 'future';
  if (now.getTime() > instant) return 'past';
  return 'unknown';
}

interface LotState {
  deadlines: LotDeadline[];
  result: 'closed' | 'ongoing' | 'unknown' | null;
  dps: 'yes' | 'no' | 'unknown';
}

export function assessTenderStatus(
  publications: StatusPublication[],
  now: Date,
  noCompetitionFound = false,
  dpsReview: 'active' | 'unchecked' | null = null,
): StatusAssessment {
  if (Number.isNaN(now.getTime())) throw new Error('Ogiltig tidpunkt för statusberäkning.');
  if (!publications.length) return { status: 'review', reason: 'publikationshistorik saknas' };
  const competitionExists = publications.some(({ tender }) =>
    tender.noticeType === 'cn-standard' || tender.noticeType === 'cn-social');
  if (!competitionExists && noCompetitionFound) {
    if (dpsReview === 'active') return { status: 'review', reason: activeDpsReviewReason };
    if (dpsReview === 'unchecked') return { status: 'review', reason: 'DPS-status har inte kunnat fastställas' };
    return { status: 'not-tenderable', reason: 'ingen konkurrensannons hittades vid fullständig TED-sökning' };
  }
  if (!competitionExists && publications.some(({ tender }) =>
    tender.noticeType === 'can-standard' || tender.noticeType === 'can-social')) {
    return { status: 'review', reason: 'fullständig sökning efter konkurrensannons saknas' };
  }
  const ordered = [...publications].sort((a, b) => {
    const comparison = comparePublicationOrder(a.tender, b.tender);
    return comparison.order === 'newer' ? -1 : comparison.order === 'older' ? 1 : 0;
  });
  for (let index = 1; index < ordered.length; index += 1) {
    const previous = ordered[index - 1];
    const current = ordered[index];
    if (previous && current && previous.tender.publicationDate.slice(0, 10)
      === current.tender.publicationDate.slice(0, 10)) {
      return { status: 'review', reason: 'ordningen mellan samma dags publikationer är osäker' };
    }
  }

  const lots = new Map<string, LotState>();
  let hasCompetition = false;
  let hasResult = false;
  let uncertain = false;
  let nonTenderable = false;
  for (const { tender, xml } of ordered) {
    const type = tender.noticeType;
    if (tender.changeReason === 'cancel' || tender.changeReason === 'cancel-intent') uncertain = true;
    if (type === 'cn-standard' || type === 'cn-social') {
      if (!xml || !xml.lots.length) {
        uncertain = true;
        continue;
      }
      if (hasResult) uncertain = true;
      if (hasCompetition && [...lots.keys()].some((id) => !xml.lots.some((lot) => lot.id === id))) {
        uncertain = true;
      }
      hasCompetition = true;
      nonTenderable = false;
      for (const lot of xml.lots) {
        const existing = lots.get(lot.id);
        if (existing && lot.deadlines.length === 0 && existing.deadlines.length > 0) uncertain = true;
        if (existing && existing.dps !== 'unknown' && lot.dps && lot.dps !== 'unknown'
          && existing.dps !== lot.dps) uncertain = true;
        lots.set(lot.id, {
          deadlines: lot.deadlines.length ? lot.deadlines : existing?.deadlines ?? [],
          result: existing?.result ?? null,
          dps: lot.dps && lot.dps !== 'unknown' ? lot.dps : existing?.dps ?? 'unknown',
        });
      }
    } else if (type === 'can-standard' || type === 'can-social') {
      hasResult = true;
      if (!xml || !xml.results.length) {
        uncertain = true;
        continue;
      }
      const seen = new Set<string>();
      for (const result of xml.results) {
        if (!result.lotId) {
          uncertain = true;
          continue;
        }
        if (!hasCompetition && result.lotId === 'LOT-0000'
          && xml.lots.some((lot) => lot.id !== 'LOT-0000')) uncertain = true;
        if (seen.has(result.lotId)) uncertain = true;
        seen.add(result.lotId);
        const current = lots.get(result.lotId);
        if (!current && result.lotId !== 'LOT-0000') {
          uncertain = true;
          continue;
        }
        const state: LotState = current ?? { deadlines: [], result: null, dps: 'unknown' };
        const resultDps = xml.lots.find((lot) => lot.id === result.lotId)?.dps;
        if (resultDps && resultDps !== 'unknown') {
          if (state.dps !== 'unknown' && state.dps !== resultDps) uncertain = true;
          else state.dps = resultDps;
        }
        if (result.dpsTerminated === true) state.result = 'closed';
        else if (result.outcome === 'selec-w' || result.outcome === 'clos-nw') {
          state.result = state.dps === 'no' ? 'closed' : state.dps === 'yes' ? 'ongoing' : 'unknown';
        } else state.result = result.outcome === 'open-nw' ? 'ongoing' : 'unknown';
        lots.set(result.lotId, state);
      }
    } else if (type === 'veat' || type === 'pin-only') {
      if (hasCompetition || hasResult) uncertain = true;
      else nonTenderable = true;
    } else {
      uncertain = true;
    }
  }

  if (uncertain) return { status: 'review', reason: 'publikationernas omfattning eller ordning är osäker' };
  if (nonTenderable && !hasCompetition && !hasResult) return { status: 'not-tenderable', reason: 'inte en anbudsinfordran' };
  if (!lots.size) return { status: 'review', reason: 'delar eller resultat saknas' };
  let unknown = false;
  let future = false;
  const futureDeadlines: { instant: number; display: string }[] = [];
  for (const lot of lots.values()) {
    if (lot.result === 'closed') continue;
    if (!lot.deadlines.length) {
      unknown = true;
      continue;
    }
    const deadlines = lot.deadlines.map((deadline) => deadlineState(deadline, now));
    if (deadlines.includes('future') && lot.result !== 'unknown') {
      future = true;
      for (const deadline of lot.deadlines) {
        const instant = deadlineInstant(deadline);
        if (deadlineState(deadline, now) === 'future' && instant !== null) {
          futureDeadlines.push({
            instant,
            display: deadline.time ? `${deadline.date} ${deadline.time}` : `${deadline.date} (tid saknas)`,
          });
        }
      }
    }
    else if (deadlines.includes('future')) unknown = true;
    else if (deadlines.includes('unknown') || lot.result === 'ongoing') unknown = true;
  }
  if (future && hasCompetition) {
    const earliest = futureDeadlines.reduce((first, item) => item.instant < first.instant ? item : first);
    return {
      status: 'open', reason: 'minst en del har kommande frist',
      nextDeadline: { instant: new Date(earliest.instant).toISOString(), display: earliest.display },
    };
  }
  if (unknown) return { status: 'review', reason: 'frist eller resultat för en del är osäkert' };
  return { status: 'closed', reason: 'samtliga kända delar har avslutats eller passerat fristen' };
}
