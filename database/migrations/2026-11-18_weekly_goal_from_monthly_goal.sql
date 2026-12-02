-- Weekly APV goal: when an agent has no goal saved for the week and has never set their own default, it is derived
-- from their Monthly AP goal (x 12 / 52). A NULL default_weekly_apv_goal means "derived"; 0 used to mean "not set".
-- Saving a weekly goal in PULSE always writes a weekly_goal row, so a default on a user with no weekly_goal rows was
-- never chosen by anyone (it came from the demo seed). Those are cleared; defaults people set are kept.
-- Safe to run more than once.
--   psql -U pulse -h localhost -d pulse -v ON_ERROR_STOP=1 -f database\migrations6-11-18_weekly_goal_from_monthly_goal.sql
BEGIN;
SET search_path TO pulse, public;

ALTER TABLE app_user ALTER COLUMN default_weekly_apv_goal DROP NOT NULL;
ALTER TABLE app_user ALTER COLUMN default_weekly_apv_goal DROP DEFAULT;
UPDATE app_user u SET default_weekly_apv_goal = NULL
WHERE u.default_weekly_apv_goal IS NOT NULL
  AND (u.default_weekly_apv_goal = 0 OR NOT EXISTS (SELECT 1 FROM weekly_goal g WHERE g.user_id = u.id));

SELECT count(*) FILTER (WHERE default_weekly_apv_goal IS NULL) AS derived,
       count(*) FILTER (WHERE default_weekly_apv_goal IS NOT NULL) AS own_default
FROM app_user WHERE deleted_at IS NULL AND role IN ('agent', 'team_leader');
COMMIT;
