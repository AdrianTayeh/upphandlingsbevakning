import { parseArgs } from 'node:util';
import { z } from 'zod';

const daysSchema = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const dayArgumentSchema = z.string().regex(/^\d+$/).transform(Number).pipe(daysSchema);

export function parseOptions(args: string[]): { days: number; resume: boolean; daysSpecified: boolean } {
  const { values, tokens } = parseArgs({
    args,
    options: { days: { type: 'string' }, resume: { type: 'boolean' } },
    strict: true,
    tokens: true,
  });

  if (tokens.filter((token) => token.kind === 'option' && token.name === 'days').length > 1) {
    throw new Error('--days får bara anges en gång.');
  }
  if (tokens.filter((token) => token.kind === 'option' && token.name === 'resume').length > 1) {
    throw new Error('--resume får bara anges en gång.');
  }

  const parsed = dayArgumentSchema.safeParse(values.days ?? '30');
  if (!parsed.success) {
    throw new Error('--days måste vara ett positivt heltal.');
  }

  return { days: parsed.data, resume: values.resume ?? false, daysSpecified: values.days !== undefined };
}

export function publicationWindow(days: number, now: Date): { from: string; through: string } {
  if (!daysSchema.safeParse(days).success) {
    throw new Error('Antalet dagar måste vara ett positivt heltal.');
  }

  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Stockholm',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const value = (type: Intl.DateTimeFormatPartTypes): number => {
    const part = parts.find((item) => item.type === type);
    if (!part) throw new Error(`Datumdelen ${type} saknas.`);
    return Number(part.value);
  };
  const end = new Date(Date.UTC(value('year'), value('month') - 1, value('day')));
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - days + 1);

  if (Number.isNaN(start.getTime()) || start.getUTCFullYear() < 1) {
    throw new Error('--days är för stort för att beräkna datumintervallet.');
  }

  return {
    from: start.toISOString().slice(0, 10),
    through: end.toISOString().slice(0, 10),
  };
}

export function resumedPublicationWindow(
  days: number,
  now: Date,
  checkpoint: string | null,
  daysSpecified: boolean,
): { from: string; through: string } {
  const initial = publicationWindow(days, now);
  if (checkpoint === null) return initial;
  if (!z.iso.date().safeParse(checkpoint).success || checkpoint > initial.through) {
    throw new Error('Sparat bevakningsdatum är ogiltigt eller ligger i framtiden.');
  }
  const overlap = new Date(`${checkpoint}T00:00:00Z`);
  overlap.setUTCDate(overlap.getUTCDate() - 1);
  if (overlap.getUTCFullYear() < 1) throw new Error('Sparat bevakningsdatum saknar ett giltigt överlapp.');
  const from = overlap.toISOString().slice(0, 10);
  return {
    from: daysSpecified && initial.from < from ? initial.from : from,
    through: initial.through,
  };
}
