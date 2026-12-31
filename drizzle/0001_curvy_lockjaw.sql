DROP INDEX "tenders_id_source_unique";--> statement-breakpoint
ALTER TABLE "tenders" ADD CONSTRAINT "tenders_id_source_unique" UNIQUE("id","source");