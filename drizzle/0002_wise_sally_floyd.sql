CREATE TABLE "monitor_checkpoints" (
	"source" text PRIMARY KEY NOT NULL,
	"through" date,
	CONSTRAINT "monitor_checkpoints_source_not_blank" CHECK (length(btrim("monitor_checkpoints"."source")) > 0)
);
