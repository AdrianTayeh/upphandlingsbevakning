CREATE TABLE "ted_history_searches" (
	"tender_id" uuid PRIMARY KEY NOT NULL,
	"procedure_id" text NOT NULL,
	"publication_numbers" text[] NOT NULL,
	"reason" text NOT NULL,
	"searched_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ted_history_searches_reason_valid" CHECK ("ted_history_searches"."reason" IN ('competition-found', 'competition-not-found', 'competition-unknown'))
);
--> statement-breakpoint
ALTER TABLE "ted_history_searches" ADD CONSTRAINT "ted_history_searches_tender_id_tenders_id_fk" FOREIGN KEY ("tender_id") REFERENCES "public"."tenders"("id") ON DELETE no action ON UPDATE no action;