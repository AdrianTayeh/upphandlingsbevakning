import { z } from 'zod';
import type { StoredTenderStatus } from './db/tender-status.ts';
import { activeDpsReviewReason } from './tender-status.ts';

const points = z.number().int().refine((value) => value !== 0, 'Poängen får inte vara noll.');
export const relevanceConfigSchema = z.strictObject({
  minimumScore: z.number().int(),
  cpv: z.array(z.strictObject({
    prefix: z.string().regex(/^\d{2,8}$/),
    points,
    label: z.string().trim().min(1),
  })),
  keywords: z.array(z.strictObject({
    phrases: z.array(z.string().trim().min(1)).min(1),
    points,
    label: z.string().trim().min(1),
  })),
});

export type RelevanceConfig = z.infer<typeof relevanceConfigSchema>;
export interface RelevanceReason {
  label: string;
  points: number;
  evidence: string[];
}
export interface RelevanceAssessment {
  score: number;
  matches: boolean;
  reasons: RelevanceReason[];
  missingDescription: boolean;
}
export interface RankedTender {
  status: StoredTenderStatus;
  relevance: RelevanceAssessment;
}

function normalize(value: string): string {
  return value.toLocaleLowerCase('sv-SE').replace(/\s+/g, ' ').trim();
}

export function scoreRelevance(
  title: Record<string, string> | null,
  cpvCodes: string[] | null,
  descriptions: string[],
  config: RelevanceConfig,
): RelevanceAssessment {
  const reasons: RelevanceReason[] = [];
  for (const rule of config.cpv) {
    const matched = [...new Set((cpvCodes ?? []).filter((code) => code.startsWith(rule.prefix)))];
    if (matched.length) reasons.push({ label: rule.label, points: rule.points, evidence: matched.map((code) => `CPV ${code}`) });
  }
  const titles = Object.values(title ?? {}).map(normalize);
  const descriptionTexts = descriptions.map(normalize).filter(Boolean);
  for (const rule of config.keywords) {
    const evidence: string[] = [];
    for (const phrase of rule.phrases) {
      const normalized = normalize(phrase);
      if (titles.some((text) => text.includes(normalized))) evidence.push(`titel: ${phrase}`);
      if (descriptionTexts.some((text) => text.includes(normalized))) evidence.push(`beskrivning: ${phrase}`);
    }
    if (evidence.length) reasons.push({ label: rule.label, points: rule.points, evidence });
  }
  const score = reasons.reduce((sum, reason) => sum + reason.points, 0);
  return {
    score,
    matches: score >= config.minimumScore && reasons.some((reason) => reason.points > 0),
    reasons,
    missingDescription: descriptionTexts.length === 0,
  };
}

export function rankEligibleTenders(
  statuses: StoredTenderStatus[],
  config: RelevanceConfig,
): { matches: RankedTender[]; excluded: RankedTender[] } {
  const ranked = statuses.filter((item) => item.assessment.status === 'open'
    || item.assessment.status === 'review' && item.assessment.reason === activeDpsReviewReason)
    .map((status) => ({
      status,
      relevance: scoreRelevance(status.currentData?.title ?? null, status.currentData?.cpvCodes ?? null, status.descriptions, config),
    }));
  ranked.sort((a, b) => b.relevance.score - a.relevance.score
    || (a.status.assessment.nextDeadline?.instant ?? '\uffff').localeCompare(b.status.assessment.nextDeadline?.instant ?? '\uffff')
    || a.status.publicationNumber.localeCompare(b.status.publicationNumber));
  return {
    matches: ranked.filter((item) => item.relevance.matches),
    excluded: ranked.filter((item) => !item.relevance.matches).slice(0, 10),
  };
}
