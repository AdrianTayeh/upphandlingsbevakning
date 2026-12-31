import { isDeepStrictEqual } from 'node:util';
import { evaluateTenderRelevance, type Tender } from '../tender.ts';
import type { PublicationWindow } from '../run-monitor.ts';
import { fetchTedCorrections, fetchTedNotices, isSearchableTedProcedureId, isSearchableTedReference } from './adapter.ts';

export interface KnownTedPublication {
  procedureId: string | null;
  publicationNumber: string;
  noticeId: string | null;
  noticeVersion: number | null;
}

interface FetchDependencies {
  fetchNotices: typeof fetchTedNotices;
  fetchCorrections: typeof fetchTedCorrections;
}

export async function fetchTedWithCorrections(
  window: PublicationWindow,
  known: KnownTedPublication[],
  dependencies: FetchDependencies = { fetchNotices: fetchTedNotices, fetchCorrections: fetchTedCorrections },
): Promise<{ notices: Tender[]; corrections: Set<string> }> {
  const notices = new Map<string, Tender>();
  const excluded = new Map<string, Tender>();
  const corrections = new Set<string>();
  const procedures = new Set<string>();
  const references = new Set<string>();
  const searchedProcedures = new Set<string>();
  const searchedReferences = new Set<string>();

  function remember(publication: KnownTedPublication): void {
    if (publication.procedureId !== null) {
      if (!isSearchableTedProcedureId(publication.procedureId)) {
        throw new Error(`TED-procedur-ID kan inte sökas säkert: ${publication.procedureId}`);
      }
      procedures.add(publication.procedureId);
    }
    if (!isSearchableTedReference(publication.publicationNumber)) {
      throw new Error(`TED-publikationsnummer kan inte sökas säkert: ${publication.publicationNumber}`);
    }
    references.add(publication.publicationNumber);
    if (publication.noticeId !== null && publication.noticeVersion !== null) {
      const reference = `${publication.noticeId}-${String(publication.noticeVersion).padStart(2, '0')}`;
      if (isSearchableTedReference(reference)) references.add(reference);
    }
  }

  function add(tender: Tender, correction: boolean): boolean {
    const previous = notices.get(tender.publicationNumber);
    if (previous) {
      if (!isDeepStrictEqual(previous, tender)) {
        throw new Error(`TED returnerade motstridiga data för ${tender.publicationNumber}.`);
      }
      return false;
    }
    notices.set(tender.publicationNumber, tender);
    if (correction) corrections.add(tender.publicationNumber);
    return true;
  }

  for (const publication of known) remember(publication);
  for (const notice of await dependencies.fetchNotices(window)) {
    if (evaluateTenderRelevance(notice).status === 'no-match') {
      excluded.set(notice.publicationNumber, notice);
    } else {
      add(notice, false);
      remember(notice);
    }
  }

  while (true) {
    const pendingProcedures = [...procedures].filter((value) => !searchedProcedures.has(value));
    const pendingReferences = [...references].filter((value) => !searchedReferences.has(value));
    if (!pendingProcedures.length && !pendingReferences.length) break;

    if (pendingProcedures.length) {
      const matches = new Set(pendingProcedures);
      for (const notice of await dependencies.fetchCorrections(window, 'procedure-identifier', pendingProcedures)) {
        if (notice.procedureId === null || !matches.has(notice.procedureId)) {
          throw new Error(`TED returnerade en annons utan sökt procedur-ID: ${notice.publicationNumber}.`);
        }
        add(notice, true);
        remember(notice);
      }
      pendingProcedures.forEach((value) => searchedProcedures.add(value));
    }
    if (pendingReferences.length) {
      const matches = new Set(pendingReferences);
      for (const notice of await dependencies.fetchCorrections(window, 'change-notice-version-identifier', pendingReferences)) {
        if (notice.previousNoticeReference === null || !matches.has(notice.previousNoticeReference)) {
          throw new Error(`TED returnerade en annons utan sökt referens: ${notice.publicationNumber}.`);
        }
        add(notice, true);
        remember(notice);
      }
      pendingReferences.forEach((value) => searchedReferences.add(value));
    }
  }
  for (const notice of excluded.values()) add(notice, false);
  return { notices: [...notices.values()], corrections };
}
