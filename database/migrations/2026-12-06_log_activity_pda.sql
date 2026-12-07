-- Log Activity: Payroll Deduction / PDA rows by carrier product, and the new meeting and signed-authorization fields.
-- Needs 2026-12-06_carriers_products.sql first. Safe to run more than once.
--   psql -U pulse -h localhost -d pulse -v ON_ERROR_STOP=1 -f database\migrations\2026-12-06_log_activity_pda.sql
SET search_path TO pulse, public;

ALTER TABLE pda_details ADD COLUMN IF NOT EXISTS union_name     varchar(60);
ALTER TABLE pda_details ADD COLUMN IF NOT EXISTS pda_date       date;
ALTER TABLE pda_details ADD COLUMN IF NOT EXISTS pda_status     varchar(12);
ALTER TABLE pda_details ADD COLUMN IF NOT EXISTS signature_date date;
ALTER TABLE pda_details DROP CONSTRAINT IF EXISTS pda_details_pda_status_check;
ALTER TABLE pda_details ADD CONSTRAINT pda_details_pda_status_check
  CHECK (pda_status IS NULL OR pda_status IN ('Signed', 'Pending', 'Not Signed'));

CREATE TABLE IF NOT EXISTS activity_product_line (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_id            uuid NOT NULL REFERENCES activity_entry(id) ON DELETE CASCADE,
  carrier_product_id  uuid REFERENCES carrier_product(id),
  carrier_name        varchar(100) NOT NULL,
  product_name        varchar(100) NOT NULL,
  current_deduction   numeric(12,2) NOT NULL DEFAULT 0 CHECK (current_deduction >= 0),
  change_deduction    numeric(12,2) NOT NULL DEFAULT 0,
  sort_order          smallint NOT NULL DEFAULT 0,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  created_by          uuid REFERENCES app_user(id),
  updated_by          uuid REFERENCES app_user(id),
  CONSTRAINT activity_product_line_result CHECK (current_deduction + change_deduction >= 0)
);
CREATE INDEX IF NOT EXISTS activity_product_line_entry_ix ON activity_product_line (entry_id);

DROP TRIGGER IF EXISTS activity_product_line_touch ON activity_product_line;
CREATE TRIGGER activity_product_line_touch BEFORE UPDATE ON activity_product_line
  FOR EACH ROW EXECUTE FUNCTION pulse.touch_updated_at();
