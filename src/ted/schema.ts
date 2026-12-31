import { z } from 'zod';

const nonEmptyString = z.string().min(1).refine((value) => value.trim() === value);
const offset = '(?:Z|[+-](?:(?:0\\d|1[0-3]):[0-5]\\d|14:00))?';
const datePattern = new RegExp(`^\\d{4}-\\d{2}-\\d{2}${offset}$`);
const timePattern = new RegExp(`^(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?${offset}$`);
const tedDate = z.string().regex(datePattern)
  .refine((value) => z.iso.date().safeParse(value.slice(0, 10)).success);
const languageText = z.record(nonEmptyString, z.string());
const languageTextList = z.record(nonEmptyString, z.array(z.string()));

export const tedNoticeSchema = z.object({
  'procedure-identifier': nonEmptyString.optional(),
  'publication-number': z.string().regex(/^\d+-\d{4}$/),
  'publication-date': tedDate,
  'notice-identifier': nonEmptyString.optional(),
  'notice-version': z.number().int().positive().optional(),
  'change-notice-version-identifier': nonEmptyString.optional(),
  'change-reason-code': nonEmptyString.optional(),
  'form-type': nonEmptyString.optional(),
  'notice-type': nonEmptyString.optional(),
  'title-proc': languageText.optional(),
  'buyer-name': languageTextList.optional(),
  'buyer-country': z.array(z.string().regex(/^[A-Z]{3}$/)).optional(),
  'classification-cpv': z.array(z.string().regex(/^\d{8}$/)).optional(),
  'deadline-receipt-tender-date-lot': z.array(tedDate).optional(),
  'deadline-receipt-tender-time-lot': z.array(z.string().regex(timePattern)).optional(),
  'deadline-receipt-request-date-lot': z.array(tedDate).optional(),
  'deadline-receipt-request-time-lot': z.array(z.string().regex(timePattern)).optional(),
  links: z.object({
    html: z.record(nonEmptyString, z.url()).optional(),
  }).optional(),
});

export const tedSearchResponseSchema = z.object({
  notices: z.array(tedNoticeSchema),
  totalNoticeCount: z.number().int().nonnegative(),
  timedOut: z.boolean(),
  iterationNextToken: nonEmptyString.nullish(),
});
