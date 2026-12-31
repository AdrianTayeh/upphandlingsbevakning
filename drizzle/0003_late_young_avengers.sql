CREATE TABLE "tender_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source" text NOT NULL,
	"publication_number" text NOT NULL,
	"kind" text NOT NULL,
	"review_reason" text DEFAULT '' NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tender_events_source_not_blank" CHECK (length(btrim("tender_events"."source")) > 0),
	CONSTRAINT "tender_events_publication_not_blank" CHECK (length(btrim("tender_events"."publication_number")) > 0),
	CONSTRAINT "tender_events_kind_valid" CHECK ("tender_events"."kind" IN ('new_tender', 'deadline_changed', 'manual_review')),
	CONSTRAINT "tender_events_reason_valid" CHECK ((
    ("tender_events"."kind" = 'manual_review' AND length(btrim("tender_events"."review_reason")) > 0)
    OR ("tender_events"."kind" <> 'manual_review' AND "tender_events"."review_reason" = '')
  ))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "tender_events_identity_unique" ON "tender_events" USING btree ("source","publication_number","kind","review_reason");