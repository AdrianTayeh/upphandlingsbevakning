CREATE TABLE "publications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tender_id" uuid NOT NULL,
	"source" text NOT NULL,
	"publication_number" text NOT NULL,
	"notice_id" text,
	"notice_version" integer,
	"data" jsonb NOT NULL,
	CONSTRAINT "publications_number_not_blank" CHECK (length(btrim("publications"."publication_number")) > 0),
	CONSTRAINT "publications_notice_version_positive" CHECK ("publications"."notice_version" IS NULL OR "publications"."notice_version" > 0)
);
--> statement-breakpoint
CREATE TABLE "tenders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source" text NOT NULL,
	"procedure_id" text,
	"missing_procedure_id" boolean NOT NULL,
	"current_publication_number" text NOT NULL,
	"current_publication_date" text NOT NULL,
	"status" text DEFAULT 'unknown' NOT NULL,
	"previous_deadline_dates" text[],
	"previous_deadline_times" text[],
	"deadline_changed_at" timestamp with time zone,
	CONSTRAINT "tenders_source_not_blank" CHECK (length(btrim("tenders"."source")) > 0),
	CONSTRAINT "tenders_procedure_not_blank" CHECK ("tenders"."procedure_id" IS NULL OR length(btrim("tenders"."procedure_id")) > 0),
	CONSTRAINT "tenders_missing_procedure_consistent" CHECK ("tenders"."missing_procedure_id" = ("tenders"."procedure_id" IS NULL)),
	CONSTRAINT "tenders_publication_not_blank" CHECK (length(btrim("tenders"."current_publication_number")) > 0),
	CONSTRAINT "tenders_status_valid" CHECK ("tenders"."status" IN ('unknown', 'active', 'cancelled'))
);
--> statement-breakpoint
ALTER TABLE "tenders" ADD CONSTRAINT "tenders_id_source_unique" UNIQUE ("id","source");--> statement-breakpoint
ALTER TABLE "publications" ADD CONSTRAINT "publications_tender_source_fk" FOREIGN KEY ("tender_id","source") REFERENCES "public"."tenders"("id","source") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "publications_source_number_unique" ON "publications" USING btree ("source","publication_number");--> statement-breakpoint
CREATE UNIQUE INDEX "publications_source_notice_version_unique" ON "publications" USING btree ("source","notice_id","notice_version") WHERE "publications"."notice_id" IS NOT NULL AND "publications"."notice_version" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "tenders_source_procedure_unique" ON "tenders" USING btree ("source","procedure_id") WHERE "tenders"."procedure_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "tenders_source_current_publication_unique" ON "tenders" USING btree ("source","current_publication_number");