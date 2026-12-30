import { parseArgs } from 'node:util';
import { z } from 'zod';

const daysSchema = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const dayArgumentSchema = z.string().regex(/^\d+$/).transform(Number).pipe(daysSchema);

export function parseOptions(args: string[]): { days: number } {
  const { values, tokens } = parseArgs({
    args,
    options: { days: { type: 'string' } },
    strict: true,
    tokens: true,
  });

  if (tokens.filter((token) => token.kind === 'option' && token.name === 'days').length > 1) {
    throw new Error('--days får bara anges en gång.');
  }

  const parsed = dayArgumentSchema.safeParse(values.days ?? '30');
  if (!parsed.success) {
    throw new Error('--days måste vara ett positivt heltal.');
  }

  return { days: parsed.data };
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
