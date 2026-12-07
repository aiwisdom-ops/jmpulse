-- Location Assignment: the admin's notes for the assigned agents to review. Adds the column that schema.sql now creates.
-- Safe to run more than once.
--   psql -U pulse -h localhost -d pulse -v ON_ERROR_STOP=1 -f database\migrations\2026-12-06_location_assignment_notes.sql
SET search_path TO pulse, public;

ALTER TABLE location_assignment ADD COLUMN IF NOT EXISTS notes text;
