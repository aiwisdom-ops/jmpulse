-- Each agent's Monthly AP goal is now an equal share of COMPANY_AP_GOAL (company goal / active agents and team leaders),
-- so DEFAULT_MONTHLY_AP_GOAL is no longer read. Saved per-agent monthly goals still override the share.
-- Safe to run more than once.
--   psql -U pulse -h localhost -d pulse -v ON_ERROR_STOP=1 -f database\migrations6-11-18_agent_goal_from_company_goal.sql
BEGIN;
SET search_path TO pulse, public;

UPDATE config_setting SET deleted_at = now(), version = version + 1
WHERE key = 'DEFAULT_MONTHLY_AP_GOAL' AND deleted_at IS NULL;

UPDATE config_setting
SET description = 'Company monthly AP goal (D11). Each agent and team leader''s Monthly AP goal is an equal share; adding or disabling one adjusts it by one share.',
    version = version + 1
WHERE key = 'COMPANY_AP_GOAL' AND deleted_at IS NULL
  AND description IS DISTINCT FROM 'Company monthly AP goal (D11). Each agent and team leader''s Monthly AP goal is an equal share; adding or disabling one adjusts it by one share.';

SELECT c.value AS company_ap_goal,
       (SELECT count(*) FROM app_user u WHERE u.deleted_at IS NULL AND u.status = 'Active' AND u.role IN ('agent', 'team_leader')) AS field_users
FROM config_setting c WHERE c.key = 'COMPANY_AP_GOAL' AND c.deleted_at IS NULL;
COMMIT;
