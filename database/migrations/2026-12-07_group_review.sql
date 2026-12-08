-- Groups: an admin confirms or rejects each new group an agent adds. A confirmed group becomes a location on the
-- Referral account (created on first use). Adds the columns that schema.sql now creates. Safe to run more than once.
-- Existing groups start as Pending.
--   psql -U pulse -h localhost -d pulse -v ON_ERROR_STOP=1 -f database\migrations6-12-07_group_review.sql
SET search_path TO pulse, public;

ALTER TABLE prospect
  ADD COLUMN IF NOT EXISTS review_status varchar(10) NOT NULL DEFAULT 'Pending'
    CHECK (review_status IN ('Pending', 'Confirmed', 'Rejected')),
  ADD COLUMN IF NOT EXISTS reviewed_by   uuid REFERENCES app_user(id),
  ADD COLUMN IF NOT EXISTS reviewed_at   timestamptz,
  ADD COLUMN IF NOT EXISTS review_note   text,
  ADD COLUMN IF NOT EXISTS location_id   uuid REFERENCES location(id);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'prospect_confirmed_has_location') THEN
    ALTER TABLE prospect ADD CONSTRAINT prospect_confirmed_has_location
      CHECK (review_status <> 'Confirmed' OR location_id IS NOT NULL);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS prospect_review_ix ON prospect (review_status) WHERE deleted_at IS NULL;
