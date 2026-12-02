-- My Activity: agents cancel an entry with a reason. Adds the cancellation columns that schema.sql now creates.
-- A cancelled entry is also soft-deleted (deleted_at), so KPIs, reports and v_activity_fact leave it out.
-- Safe to run more than once.
--   psql -U pulse -h localhost -d pulse -v ON_ERROR_STOP=1 -f database\migrations\2026-12-01_activity_cancellation.sql
SET search_path TO pulse, public;

ALTER TABLE activity_entry ADD COLUMN IF NOT EXISTS cancelled_at  timestamptz;
ALTER TABLE activity_entry ADD COLUMN IF NOT EXISTS cancelled_by  uuid REFERENCES app_user(id);
ALTER TABLE activity_entry ADD COLUMN IF NOT EXISTS cancel_reason varchar(500);

ALTER TABLE activity_entry DROP CONSTRAINT IF EXISTS activity_cancel_has_reason;
ALTER TABLE activity_entry ADD CONSTRAINT activity_cancel_has_reason
  CHECK ((cancelled_at IS NULL) = (cancel_reason IS NULL));
ALTER TABLE activity_entry DROP CONSTRAINT IF EXISTS activity_cancel_is_deleted;
ALTER TABLE activity_entry ADD CONSTRAINT activity_cancel_is_deleted
  CHECK (cancelled_at IS NULL OR deleted_at IS NOT NULL);
