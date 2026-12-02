-- Region > Account > Location: a location's region is always its account's region.
-- Applies to an existing database the triggers that schema.sql now creates. Safe to run more than once.
--   psql -U pulse -h localhost -d pulse -v ON_ERROR_STOP=1 -f database\migrations\2026-11-17_location_region_from_account.sql
SET search_path TO pulse, public;

CREATE OR REPLACE FUNCTION pulse.location_region_from_account() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  SELECT a.region_id INTO NEW.region_id FROM pulse.account a WHERE a.id = NEW.account_id;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION pulse.account_region_to_locations() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE pulse.location SET region_id = NEW.region_id WHERE account_id = NEW.id AND region_id IS DISTINCT FROM NEW.region_id;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS location_region_from_account ON location;
CREATE TRIGGER location_region_from_account BEFORE INSERT OR UPDATE OF region_id, account_id ON location
  FOR EACH ROW EXECUTE FUNCTION pulse.location_region_from_account();

DROP TRIGGER IF EXISTS account_region_to_locations ON account;
CREATE TRIGGER account_region_to_locations AFTER UPDATE OF region_id ON account
  FOR EACH ROW WHEN (OLD.region_id IS DISTINCT FROM NEW.region_id)
  EXECUTE FUNCTION pulse.account_region_to_locations();

-- Report any rows that were already out of line (none expected). Fix them by re-saving from the account:
--   UPDATE pulse.location l SET region_id = a.region_id FROM pulse.account a WHERE a.id = l.account_id AND l.region_id <> a.region_id;
SELECT count(*) AS locations_not_in_account_region
FROM pulse.location l JOIN pulse.account a ON a.id = l.account_id
WHERE l.region_id <> a.region_id;
