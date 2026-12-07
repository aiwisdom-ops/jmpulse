-- Management > Carriers & Products: insurance carriers and the products each one offers.
-- Creates the carrier and carrier_product tables that schema.sql now creates. Safe to run more than once.
--   psql -U pulse -h localhost -d pulse -v ON_ERROR_STOP=1 -f database\migrations\2026-12-06_carriers_products.sql
SET search_path TO pulse, public;

CREATE TABLE IF NOT EXISTS carrier (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        varchar(100) NOT NULL CHECK (btrim(name) <> ''),
  version     integer NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES app_user(id),
  updated_by  uuid REFERENCES app_user(id),
  deleted_at  timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS carrier_name_uq ON carrier (lower(name)) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS carrier_product (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  carrier_id  uuid NOT NULL REFERENCES carrier(id),
  name        varchar(100) NOT NULL CHECK (btrim(name) <> ''),
  version     integer NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES app_user(id),
  updated_by  uuid REFERENCES app_user(id),
  deleted_at  timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS carrier_product_name_uq ON carrier_product (carrier_id, lower(name)) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS carrier_product_carrier_ix ON carrier_product (carrier_id);

DROP TRIGGER IF EXISTS carrier_touch ON carrier;
CREATE TRIGGER carrier_touch BEFORE UPDATE ON carrier FOR EACH ROW EXECUTE FUNCTION pulse.touch_updated_at();
DROP TRIGGER IF EXISTS carrier_product_touch ON carrier_product;
CREATE TRIGGER carrier_product_touch BEFORE UPDATE ON carrier_product FOR EACH ROW EXECUTE FUNCTION pulse.touch_updated_at();
