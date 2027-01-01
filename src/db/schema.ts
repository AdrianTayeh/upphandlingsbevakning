import { sql } from 'drizzle-orm';
import { boolean, check, date, foreignKey, integer, jsonb, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { Tender } from '../tender.ts';
import type { TenderEventKind, TenderEventPayload } from './events.ts';

export const tenders = pgTable('tenders', {
  id: uuid('id').defaultRandom().primaryKey(),
  source: text('source').notNull(),
  procedureId: text('procedure_id'),
  missingProcedureId: boolean('missing_procedure_id').notNull(),
  currentPublicationNumber: text('current_publication_number').notNull(),
  currentPublicationDate: text('current_publication_date').notNull(),
  currentData: jsonb('current_data').$type<Tender>(),
  status: text('status').$type<'unknown' | 'active' | 'cancelled'>().notNull().default('unknown'),
  previousDeadlineDates: text('previous_deadline_dates').array(),
  previousDeadlineTimes: text('previous_deadline_times').array(),
  deadlineChangedAt: timestamp('deadline_changed_at', { withTimezone: true }),
}, (table) => [
  uniqueIndex('tenders_source_procedure_unique')
    .on(table.source, table.procedureId)
    .where(sql`${table.procedureId} IS NOT NULL`),
  uniqueIndex('tenders_source_current_publication_unique').on(table.source, table.currentPublicationNumber),
  unique('tenders_id_source_unique').on(table.id, table.source),
  check('tenders_source_not_blank', sql`length(btrim(${table.source})) > 0`),
  check('tenders_procedure_not_blank', sql`${table.procedureId} IS NULL OR length(btrim(${table.procedureId})) > 0`),
  check('tenders_missing_procedure_consistent', sql`${table.missingProcedureId} = (${table.procedureId} IS NULL)`),
  check('tenders_publication_not_blank', sql`length(btrim(${table.currentPublicationNumber})) > 0`),
  check('tenders_status_valid', sql`${table.status} IN ('unknown', 'active', 'cancelled')`),
]);

export const publications = pgTable('publications', {
  id: uuid('id').defaultRandom().primaryKey(),
  tenderId: uuid('tender_id').notNull(),
  source: text('source').notNull(),
  publicationNumber: text('publication_number').notNull(),
  noticeId: text('notice_id'),
  noticeVersion: integer('notice_version'),
  data: jsonb('data').$type<Tender>().notNull(),
}, (table) => [
  foreignKey({
    name: 'publications_tender_source_fk',
    columns: [table.tenderId, table.source],
    foreignColumns: [tenders.id, tenders.source],
  }),
  uniqueIndex('publications_source_number_unique').on(table.source, table.publicationNumber),
  uniqueIndex('publications_source_notice_version_unique')
    .on(table.source, table.noticeId, table.noticeVersion)
    .where(sql`${table.noticeId} IS NOT NULL AND ${table.noticeVersion} IS NOT NULL`),
  check('publications_number_not_blank', sql`length(btrim(${table.publicationNumber})) > 0`),
  check('publications_notice_version_positive', sql`${table.noticeVersion} IS NULL OR ${table.noticeVersion} > 0`),
]);

export const tedHistorySearches = pgTable('ted_history_searches', {
  tenderId: uuid('tender_id').primaryKey().references(() => tenders.id),
  procedureId: text('procedure_id').notNull(),
  publicationNumbers: text('publication_numbers').array().notNull(),
  reason: text('reason').$type<'competition-found' | 'competition-not-found' | 'competition-unknown'>().notNull(),
  reviewReason: text('review_reason').$type<'aktivt DPS, ansökningsfrist saknas'>(),
  dpsChecked: boolean('dps_checked').notNull().default(false),
  searchedAt: timestamp('searched_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  check('ted_history_searches_reason_valid', sql`${table.reason} IN ('competition-found', 'competition-not-found', 'competition-unknown')`),
  check('ted_history_searches_review_reason_valid', sql`${table.reviewReason} IS NULL OR ${table.reviewReason} = 'aktivt DPS, ansökningsfrist saknas'`),
]);

export const monitorCheckpoints = pgTable('monitor_checkpoints', {
  source: text('source').primaryKey(),
  through: date('through'),
}, (table) => [
  check('monitor_checkpoints_source_not_blank', sql`length(btrim(${table.source})) > 0`),
]);

export const tenderEvents = pgTable('tender_events', {
  id: uuid('id').defaultRandom().primaryKey(),
  source: text('source').notNull(),
  publicationNumber: text('publication_number').notNull(),
  kind: text('kind').$type<TenderEventKind>().notNull(),
  reviewReason: text('review_reason').notNull().default(''),
  payload: jsonb('payload').$type<TenderEventPayload>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex('tender_events_identity_unique')
    .on(table.source, table.publicationNumber, table.kind, table.reviewReason),
  check('tender_events_source_not_blank', sql`length(btrim(${table.source})) > 0`),
  check('tender_events_publication_not_blank', sql`length(btrim(${table.publicationNumber})) > 0`),
  check('tender_events_kind_valid', sql`${table.kind} IN ('new_tender', 'deadline_changed', 'manual_review')`),
  check('tender_events_reason_valid', sql`(
    (${table.kind} = 'manual_review' AND length(btrim(${table.reviewReason})) > 0)
    OR (${table.kind} <> 'manual_review' AND ${table.reviewReason} = '')
  )`),
]);
