-- ADR-0166 §25: a description a member's own AI assistant wrote, kept with the trip's place.
ALTER TABLE "Place" ADD COLUMN "aiSummary" JSONB;
