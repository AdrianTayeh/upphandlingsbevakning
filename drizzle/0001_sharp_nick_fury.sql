ALTER TABLE "tenders" ADD COLUMN "current_data" jsonb;
UPDATE "tenders" AS tender
SET "current_data" = publication."data"
FROM "publications" AS publication
WHERE publication."tender_id" = tender."id"
  AND publication."source" = tender."source"
  AND publication."publication_number" = tender."current_publication_number";