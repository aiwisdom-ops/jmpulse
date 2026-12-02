-- =====================================================================
-- PULSE — reference data (DML). Required in every environment.
--   psql -v ON_ERROR_STOP=1 -d pulse -f database/dml/01_reference_data.sql
-- Idempotent: safe to re-run (ON CONFLICT DO NOTHING / upserts).
-- =====================================================================
BEGIN;
SET search_path TO pulse, public;

-- ---------------------------------------------------------------------
-- Regions (PRD §3 seed). D8: codes BRO/MIA/ORA/PBC are provisional —
-- confirm codes and completeness with JM Benefits.
-- ---------------------------------------------------------------------
INSERT INTO region (code, name) VALUES
  ('BRO', 'Broward'),
  ('MIA', 'Miami-Dade'),
  ('ORA', 'Orange'),
  ('PBC', 'Palm Beach')
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------
-- Deduction frequencies (REQ-ACT-05)
-- ---------------------------------------------------------------------
INSERT INTO deduction_frequency (code, label, periods_per_year, sort_order) VALUES
  ('Weekly',       'Weekly (52/yr)',       52, 1),
  ('Bi-Weekly',    'Bi-Weekly (26/yr)',    26, 2),
  ('Semi-Monthly', 'Semi-Monthly (24/yr)', 24, 3),
  ('Monthly',      'Monthly (12/yr)',      12, 4),
  ('20 Pay',       '20 Pay (20/yr)',       20, 5)
ON CONFLICT (code) DO UPDATE SET label = EXCLUDED.label, periods_per_year = EXCLUDED.periods_per_year,
                                 sort_order = EXCLUDED.sort_order;

-- ---------------------------------------------------------------------
-- PDA formats and products — stored as data (REQ-PDA-01, PRD §5.8).
-- D6: CTA / Orange County is a placeholder (is_pending). D7: confirm the Sunshine product list.
-- ---------------------------------------------------------------------
INSERT INTO pda_format (code, layout_key, title, default_frequency, allows_20_pay, is_pending,
                        employer_label, site_label, carrier_label, sort_order) VALUES
  ('Generic', 'Generic', 'Enrollment & Premium (Generic)', 'Bi-Weekly', true, false, 'Employer', 'Location', NULL, 1),
  ('BCSB', 'BCSB', 'BCSB Payroll Premium Deduction Authorization', '20 Pay', true, false,
   'Employer', 'Location', 'Chubb (Combined)', 2),
  ('Sunshine United', 'Sunshine', 'Sunshine United Payroll Premium Deduction Authorization', '20 Pay', true, false,
   'Employer', 'School Name', 'Multiple (Sunshine United)', 3),
  ('CTA / Orange County', 'CTA', 'CTA / Orange County Payroll Deduction Authorization', '20 Pay', true, true,
   'Employer', 'School / Worksite', 'Multiple (CTA / Orange County)', 4)
ON CONFLICT (code) DO NOTHING;

INSERT INTO pda_product (pda_format_id, name, sort_order)
SELECT f.id, p.name, p.ord
FROM pda_format f
JOIN (VALUES
  ('BCSB', 'Accident', 1), ('BCSB', 'Life', 2), ('BCSB', 'Critical Illness', 3),
  ('Sunshine United', 'Chubb Accident', 1), ('Sunshine United', 'Chubb Cancer / Critical Illness', 2),
  ('Sunshine United', 'Chubb Hospital', 3), ('Sunshine United', 'Chubb Disability', 4),
  ('Sunshine United', 'Chubb LifeTime Benefit Term', 5), ('Sunshine United', 'Dental', 6),
  ('Sunshine United', 'Vision', 7), ('Sunshine United', 'US Legal Services', 8),
  ('Sunshine United', 'Pet Membership', 9), ('Sunshine United', 'Aflac Group Accident', 10),
  ('Sunshine United', 'Aflac Group Critical Illness with Cancer', 11),
  ('Sunshine United', 'Aflac Group Hospital Indemnity', 12),
  ('CTA / Orange County', 'Accident', 1), ('CTA / Orange County', 'Critical Illness', 2),
  ('CTA / Orange County', 'Hospital Indemnity', 3), ('CTA / Orange County', 'Disability', 4),
  ('CTA / Orange County', 'Life', 5)
) AS p(fmt, name, ord) ON p.fmt = f.code
ON CONFLICT (pda_format_id, name) DO NOTHING;

-- ---------------------------------------------------------------------
-- Configuration. System keys are read by the app (value editable, key fixed).
-- Keys marked D# keep PRD §9 "Decision needed" items configurable.
-- ---------------------------------------------------------------------
INSERT INTO config_setting (key, value, description, is_system, value_type) VALUES
  ('PPI_GOAL', '800', 'PPI goal for each agent: target premium per interview, in dollars.', true, 'number'),
  ('COMPANY_AP_GOAL', '250000', 'Company monthly AP goal (D11). Each agent and team leader''s Monthly AP goal is an equal share; adding or disabling one adjusts it by one share.', true, 'number'),
  ('DEFAULT_MONTHLY_CLOSED_GOAL', '25', 'Monthly Employees Closed goal used when an agent has none set.', true, 'number'),
  ('DEFAULT_ASSIGNMENT_DAYS', '21', 'Default location assignment window, in days.', true, 'number'),
  ('ACTIVITY_EDIT_WINDOW_DAYS', '7', 'Days an agent can edit or delete their own activity entries.', true, 'number'),
  ('PLAN_BASIS_MIN_INTERVIEWS', '5', 'Fewest interviews in 30 days before the weekly plan falls back to the team, then company.', true, 'number'),
  ('PEOPLE_TO_SEE_FORMULA', 'goal_div_ppi', 'D1: goal_div_ppi or goal_div_ppi_x_closing.', true, 'string'),
  ('PROJECTED_PREMIUM_FORMULA', 'enrollments_x_ppi', 'D2: enrollments_x_ppi, remaining_x_ppi or enrollments_x_ap_per_enrolled.', true, 'string')
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------
-- Default password (REQ-AUTH-06). Argon2id hash of the initial value 'Pulse@2026'.
-- Change it from Management › Agents › Default Password before go-live.
-- ---------------------------------------------------------------------
INSERT INTO auth_setting (id, default_password_hash)
VALUES (1, '$argon2id$v=19$m=65536,t=3,p=4$/xzJB3HGAX99UVlNYjZBNg$D4j/1m5iAjBLEzMIsNBIO7mgJNpDzWnIaVc7Mwdlonc')
ON CONFLICT (id) DO NOTHING;

-- ---------------------------------------------------------------------
-- Bootstrap administrator (REQ-ROLE-04: at least one Active admin).
-- Signs in with the default password and must change it at first sign-in.
-- ---------------------------------------------------------------------
INSERT INTO app_user (name, email, role, team_id, status, start_date, employee_code)
SELECT 'Jojo Vathielil', 'jvathielil@jmbenefits.com', 'admin', NULL, 'Active', DATE '2026-08-24', 'JM-015'
WHERE NOT EXISTS (SELECT 1 FROM app_user WHERE lower(email) = 'jvathielil@jmbenefits.com');

INSERT INTO credential (user_id, password_hash, password_status)
SELECT u.id, NULL, 'default' FROM app_user u
WHERE NOT EXISTS (SELECT 1 FROM credential c WHERE c.user_id = u.id);

COMMIT;
