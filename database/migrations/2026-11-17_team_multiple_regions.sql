-- Teams work in one or more regions (team_region) instead of exactly one (team.region_id).
-- Each team keeps its current region, the JM Benefits roster team also gets Miami-Dade, and team.region_id is dropped.
-- Safe to run more than once.
--   psql -U pulse -h localhost -d pulse -v ON_ERROR_STOP=1 -f database\migrations\2026-11-17_team_multiple_regions.sql
BEGIN;
SET search_path TO pulse, public;

CREATE TABLE IF NOT EXISTS team_region (
  team_id     uuid NOT NULL REFERENCES team(id) ON DELETE CASCADE,
  region_id   uuid NOT NULL REFERENCES region(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  PRIMARY KEY (team_id, region_id)
);
CREATE INDEX IF NOT EXISTS team_region_region_ix ON team_region (region_id);

-- The old view reads team.region_id, so it goes first. It is recreated below on the account's region.
DROP VIEW IF EXISTS v_activity_fact;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'pulse' AND table_name = 'team' AND column_name = 'region_id') THEN
    INSERT INTO pulse.team_region (team_id, region_id)
    SELECT id, region_id FROM pulse.team ON CONFLICT DO NOTHING;
    ALTER TABLE pulse.team DROP COLUMN region_id;   -- also drops team_region_ix
  END IF;
END $$;

-- The roster team works both districts (matches dml/02_customer_data.sql).
INSERT INTO team_region (team_id, region_id)
SELECT t.id, r.id FROM team t JOIN region r ON r.code IN ('BRO', 'MIA') AND r.deleted_at IS NULL
WHERE lower(t.name) = lower('JM Benefits') AND t.deleted_at IS NULL
ON CONFLICT DO NOTHING;

-- Region > Account > Location: activity is attributed to its account's region, whoever logged it.
CREATE VIEW v_activity_fact AS
  SELECT e.id, e.entry_date, e.agent_id, u.team_id, a.region_id,
         e.account_id, e.location_id, e.status, e.total_ap, e.referral_count
  FROM activity_entry e
  JOIN app_user u ON u.id = e.agent_id
  JOIN account a ON a.id = e.account_id
  WHERE e.deleted_at IS NULL;

SELECT t.name AS team, string_agg(r.name, ', ' ORDER BY r.name) AS regions
FROM team t LEFT JOIN team_region tr ON tr.team_id = t.id LEFT JOIN region r ON r.id = tr.region_id
WHERE t.deleted_at IS NULL GROUP BY t.name ORDER BY t.name;
COMMIT;
