-- =====================================================================
-- PULSE — PostgreSQL schema (DDL)
-- Target: PostgreSQL 16+ (tested on 18). Run as the schema owner:
--   psql -v ON_ERROR_STOP=1 -d pulse -f database/schema.sql
--
-- Conventions (PRD §3):
--   * Every table: id uuid, created_at, updated_at, created_by, updated_by.
--   * Anything the UI can delete has deleted_at (soft delete) so reports
--     stay reproducible. Uniqueness rules apply to live rows only.
--   * Mutable rows carry `version` for optimistic locking (If-Match / 409).
--   * Money is numeric(12,2) USD; plain dates are `date`; timestamps are
--     UTC timestamptz. Day/week boundaries are computed in America/New_York
--     by the application domain module.
--   * Records reference ids, never names (REQ-DATA-01). Region is never
--     copied onto users or activity entries (REQ-DATA-02).
-- =====================================================================

BEGIN;

CREATE SCHEMA IF NOT EXISTS pulse;
SET search_path TO pulse, public;

-- ---------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION pulse.touch_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

-- Append-only guard for the audit log.
CREATE OR REPLACE FUNCTION pulse.forbid_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'table % is append-only', TG_TABLE_NAME;
END $$;

-- ---------------------------------------------------------------------
-- Organisation
-- ---------------------------------------------------------------------
CREATE TABLE region (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        varchar(10)  NOT NULL CHECK (code ~ '^[A-Z0-9]{1,10}$'),
  name        varchar(100) NOT NULL CHECK (btrim(name) <> ''),
  version     integer NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  updated_by  uuid,
  deleted_at  timestamptz
);
CREATE UNIQUE INDEX region_code_uq ON region (code) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX region_name_uq ON region (lower(name)) WHERE deleted_at IS NULL;

CREATE TABLE team (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        varchar(100) NOT NULL CHECK (btrim(name) <> ''),
  version     integer NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  updated_by  uuid,
  deleted_at  timestamptz
);
CREATE UNIQUE INDEX team_name_uq ON team (lower(name)) WHERE deleted_at IS NULL;

-- A team works in one or more regions; its agents and leaders work in all of them.
-- The API requires at least one region per team.
CREATE TABLE team_region (
  team_id     uuid NOT NULL REFERENCES team(id) ON DELETE CASCADE,
  region_id   uuid NOT NULL REFERENCES region(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  PRIMARY KEY (team_id, region_id)
);
CREATE INDEX team_region_region_ix ON team_region (region_id);

CREATE TABLE app_user (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name                     varchar(150) NOT NULL CHECK (btrim(name) <> ''),
  email                    varchar(254) NOT NULL CHECK (email ~* '^[^\s@]+@[^\s@]+\.[^\s@]+$'),
  role                     varchar(20)  NOT NULL CHECK (role IN ('agent', 'team_leader', 'admin')),
  team_id                  uuid REFERENCES team(id),
  status                   varchar(10)  NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Disabled')),
  start_date               date,
  employee_code            varchar(30),           -- e.g. JM-001 from the current agent roster
  default_weekly_apv_goal  numeric(12,2) CHECK (default_weekly_apv_goal >= 0),  -- NULL: derived from the Monthly AP goal (x 12 / 52)
  -- Agent licensing and contact details, captured when an agent is added (all optional).
  chubb_writing_number     varchar(30),
  nlg_writing_number       varchar(30),           -- National Life Group
  fl_215_license_number    varchar(30),           -- Florida 2-15 (Life, Health and Variable Annuity) license
  npn                      varchar(10) CHECK (npn ~ '^[0-9]{1,10}$'),  -- National Producer Number
  cell_phone               varchar(20),
  address_line1            varchar(150),
  address_line2            varchar(150),
  city                     varchar(80),
  state                    char(2) CHECK (state ~ '^[A-Z]{2}$'),
  zip                      varchar(10) CHECK (zip ~ '^[0-9]{5}(-[0-9]{4})?$'),
  ltc_certificate_number   varchar(30),           -- Long Term Care certificate
  version                  integer NOT NULL DEFAULT 1,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  created_by               uuid,
  updated_by               uuid,
  deleted_at               timestamptz,
  -- REQ-ROLE-02: admins belong to no team; agents and leaders have exactly one.
  CONSTRAINT app_user_team_by_role CHECK (
    (role = 'admin' AND team_id IS NULL) OR (role <> 'admin' AND team_id IS NOT NULL))
);
CREATE UNIQUE INDEX app_user_email_uq ON app_user (lower(email)) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX app_user_code_uq ON app_user (employee_code) WHERE employee_code IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX app_user_team_ix ON app_user (team_id);

-- Audit columns reference users; added after app_user exists.
ALTER TABLE region ADD CONSTRAINT region_created_by_fk FOREIGN KEY (created_by) REFERENCES app_user(id);
ALTER TABLE team   ADD CONSTRAINT team_created_by_fk   FOREIGN KEY (created_by) REFERENCES app_user(id);

CREATE TABLE credential (
  user_id          uuid PRIMARY KEY REFERENCES app_user(id) ON DELETE CASCADE,
  -- NULL while password_status = 'default': the user signs in with the
  -- organisation's current default password (auth_setting.default_password_hash).
  password_hash    text,
  password_status  varchar(10) NOT NULL DEFAULT 'default' CHECK (password_status IN ('default', 'temporary', 'changed')),
  set_at           timestamptz NOT NULL DEFAULT now(),
  version          integer NOT NULL DEFAULT 1,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid REFERENCES app_user(id),
  updated_by       uuid REFERENCES app_user(id),
  CONSTRAINT credential_hash_by_status CHECK (
    (password_status = 'default' AND password_hash IS NULL) OR (password_status <> 'default' AND password_hash IS NOT NULL))
);

-- Single-row table holding the organisation-wide default password (REQ-AUTH-06). Argon2id hash only.
CREATE TABLE auth_setting (
  id                     smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  default_password_hash  text NOT NULL,
  default_set_at         timestamptz NOT NULL DEFAULT now(),
  version                integer NOT NULL DEFAULT 1,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  created_by             uuid REFERENCES app_user(id),
  updated_by             uuid REFERENCES app_user(id)
);

-- Server-side sessions: lets a disable end every session at once (REQ-ROLE-03).
CREATE TABLE user_session (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  token_hash    char(64) NOT NULL UNIQUE,      -- sha256 of the opaque cookie token
  expires_at    timestamptz NOT NULL,
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at    timestamptz,
  ip            varchar(64),
  user_agent    varchar(300),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid,
  updated_by    uuid
);
CREATE INDEX user_session_user_ix ON user_session (user_id) WHERE revoked_at IS NULL;

-- Sign-in attempts: rate limiting and lockout after 10 failures in 15 minutes (REQ-AUTH-07).
CREATE TABLE login_attempt (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email       varchar(254) NOT NULL,
  ip          varchar(64),
  success     boolean NOT NULL,
  at          timestamptz NOT NULL DEFAULT now(),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  updated_by  uuid
);
CREATE INDEX login_attempt_email_at_ix ON login_attempt (lower(email), at DESC);
CREATE INDEX login_attempt_ip_at_ix ON login_attempt (ip, at DESC);

CREATE TABLE config_setting (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key          varchar(50) NOT NULL CHECK (key ~ '^[A-Z][A-Z0-9_]*$'),
  value        text NOT NULL CHECK (value <> ''),
  description  varchar(200) NOT NULL DEFAULT '',
  is_system    boolean NOT NULL DEFAULT false,
  value_type   varchar(10) NOT NULL DEFAULT 'string' CHECK (value_type IN ('string', 'number', 'boolean')),
  version      integer NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid REFERENCES app_user(id),
  updated_by   uuid REFERENCES app_user(id),
  deleted_at   timestamptz
);
CREATE UNIQUE INDEX config_setting_key_uq ON config_setting (key) WHERE deleted_at IS NULL;

-- Per-user UI preferences remembered across devices: theme, calendar view, chart type, sidebar.
CREATE TABLE user_preference (
  user_id     uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  key         varchar(50) NOT NULL,
  value       varchar(200) NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  updated_by  uuid,
  id          uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  PRIMARY KEY (user_id, key)
);

-- ---------------------------------------------------------------------
-- Payroll deduction formats — data, not code (REQ-PDA-01)
-- ---------------------------------------------------------------------
CREATE TABLE deduction_frequency (
  code              varchar(20) PRIMARY KEY,           -- 'Weekly', 'Bi-Weekly', ...
  label             varchar(40) NOT NULL,
  periods_per_year  smallint NOT NULL CHECK (periods_per_year > 0),
  sort_order        smallint NOT NULL DEFAULT 0,
  id                uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid,
  updated_by        uuid
);

CREATE TABLE pda_format (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code               varchar(30) NOT NULL UNIQUE,      -- 'BCSB', 'Sunshine United', 'CTA / Orange County', 'Generic'
  layout_key         varchar(20) NOT NULL CHECK (layout_key IN ('BCSB', 'Sunshine', 'CTA', 'Generic')),
  title              varchar(150) NOT NULL,
  default_frequency  varchar(20) NOT NULL REFERENCES deduction_frequency(code),
  allows_20_pay      boolean NOT NULL DEFAULT true,
  is_pending         boolean NOT NULL DEFAULT false,   -- "Template pending confirmation" (D6)
  employer_label     varchar(40) NOT NULL DEFAULT 'Employer',
  site_label         varchar(40) NOT NULL DEFAULT 'Location',
  carrier_label      varchar(60),
  sort_order         smallint NOT NULL DEFAULT 0,
  version            integer NOT NULL DEFAULT 1,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid REFERENCES app_user(id),
  updated_by         uuid REFERENCES app_user(id)
);

CREATE TABLE pda_product (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pda_format_id  uuid NOT NULL REFERENCES pda_format(id),
  name           varchar(100) NOT NULL,
  sort_order     smallint NOT NULL DEFAULT 0,
  is_active      boolean NOT NULL DEFAULT true,
  version        integer NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid REFERENCES app_user(id),
  updated_by     uuid REFERENCES app_user(id),
  UNIQUE (pda_format_id, name)
);

-- Insurance carriers and the products each one offers (Management > Carriers & Products).
CREATE TABLE carrier (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        varchar(100) NOT NULL CHECK (btrim(name) <> ''),
  version     integer NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES app_user(id),
  updated_by  uuid REFERENCES app_user(id),
  deleted_at  timestamptz
);
CREATE UNIQUE INDEX carrier_name_uq ON carrier (lower(name)) WHERE deleted_at IS NULL;

CREATE TABLE carrier_product (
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
CREATE UNIQUE INDEX carrier_product_name_uq ON carrier_product (carrier_id, lower(name)) WHERE deleted_at IS NULL;
CREATE INDEX carrier_product_carrier_ix ON carrier_product (carrier_id);

-- ---------------------------------------------------------------------
-- Accounts and locations
-- ---------------------------------------------------------------------
CREATE TABLE account (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name           varchar(200) NOT NULL CHECK (btrim(name) <> ''),
  type           varchar(20)  NOT NULL CHECK (type IN ('School District', 'Union', 'Business', 'Other')),
  region_id      uuid NOT NULL REFERENCES region(id),
  pda_format_id  uuid NOT NULL REFERENCES pda_format(id),
  status         varchar(10)  NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Disabled')),
  version        integer NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid REFERENCES app_user(id),
  updated_by     uuid REFERENCES app_user(id),
  deleted_at     timestamptz
);
CREATE UNIQUE INDEX account_name_uq ON account (lower(name)) WHERE deleted_at IS NULL;
CREATE INDEX account_region_ix ON account (region_id);

CREATE TABLE location (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id       uuid NOT NULL REFERENCES account(id),
  name             varchar(200) NOT NULL CHECK (btrim(name) <> ''),
  region_id        uuid NOT NULL REFERENCES region(id),
  status           varchar(10)  NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Disabled')),
  -- Agent-editable field details (REQ-LOC-03)
  address          varchar(300),
  contact_name     varchar(150),
  contact_phone    varchar(40),
  contact_email    varchar(254),
  location_status  varchar(20) NOT NULL DEFAULT 'Not Started'
                   CHECK (location_status IN ('Not Started', 'Scheduled', 'Contacted', 'Follow Up', 'No Vendor')),
  location_notes   text,
  -- Reference data carried over from the customer's master lists
  external_ref     varchar(30),     -- e.g. M-DCPS school number
  district_zone    varchar(10),     -- e.g. BCSB zone 1-8, M-DCPS N/C/S/AC/AE
  total_staff      integer CHECK (total_staff IS NULL OR total_staff >= 0),
  version          integer NOT NULL DEFAULT 1,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid REFERENCES app_user(id),
  updated_by       uuid REFERENCES app_user(id),
  deleted_at       timestamptz
);
CREATE UNIQUE INDEX location_account_name_uq ON location (account_id, lower(name)) WHERE deleted_at IS NULL;
CREATE INDEX location_region_ix ON location (region_id);

-- Hierarchy Region > Account > Location: a location's region is always its account's region.
-- location.region_id is kept for filtering and indexing, but the database derives it and never takes it from the caller.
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

-- History rows; never overwritten. At most one current row per location.
CREATE TABLE location_assignment (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  location_id          uuid NOT NULL REFERENCES location(id),
  primary_agent_id     uuid NOT NULL REFERENCES app_user(id),
  secondary_agent_id   uuid REFERENCES app_user(id),
  start_date           date NOT NULL,
  end_date             date NOT NULL,
  target_ap            numeric(12,2) CHECK (target_ap IS NULL OR target_ap > 0),
  target_enrollments   integer CHECK (target_enrollments IS NULL OR target_enrollments > 0),
  notes                text,          -- admin's notes for the assigned agents to review
  is_current           boolean NOT NULL DEFAULT true,
  ended_at             timestamptz,
  ended_reason         varchar(40),   -- 'reassigned', 'unassigned', 'location_disabled', 'agent_disabled', ...
  version              integer NOT NULL DEFAULT 1,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  created_by           uuid REFERENCES app_user(id),
  updated_by           uuid REFERENCES app_user(id),
  CONSTRAINT location_assignment_dates CHECK (end_date >= start_date),
  CONSTRAINT location_assignment_two_agents CHECK (secondary_agent_id IS NULL OR secondary_agent_id <> primary_agent_id),
  CONSTRAINT location_assignment_current_open CHECK (is_current OR ended_at IS NOT NULL)
);
CREATE UNIQUE INDEX location_assignment_current_uq ON location_assignment (location_id) WHERE is_current;
CREATE INDEX location_assignment_primary_ix ON location_assignment (primary_agent_id) WHERE is_current;
CREATE INDEX location_assignment_secondary_ix ON location_assignment (secondary_agent_id) WHERE is_current;
CREATE INDEX location_assignment_hist_ix ON location_assignment (location_id, start_date, end_date);

CREATE TABLE prospect (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id        uuid NOT NULL REFERENCES app_user(id),
  business        varchar(200) NOT NULL CHECK (btrim(business) <> ''),
  employees       integer CHECK (employees IS NULL OR employees >= 1),
  contact_name    varchar(150) NOT NULL CHECK (btrim(contact_name) <> ''),
  contact_title   varchar(100),
  phone           varchar(40),
  email           varchar(254),
  location        varchar(300),
  payment_method  varchar(20) NOT NULL DEFAULT 'Payroll' CHECK (payment_method IN ('Payroll', 'Direct Bank Draft')),
  status          varchar(30) NOT NULL DEFAULT 'Contacted' CHECK (status IN
                    ('Contacted', 'Appointment Set', 'Appointment Follow-up', 'Enrollment Scheduled', 'Enrollment Completed')),
  notes           text,
  -- Admin review of a new group: once confirmed it becomes a location on the Referral account.
  review_status   varchar(10) NOT NULL DEFAULT 'Pending' CHECK (review_status IN ('Pending', 'Confirmed', 'Rejected')),
  reviewed_by     uuid REFERENCES app_user(id),
  reviewed_at     timestamptz,
  review_note     text,                 -- the admin's reason when rejecting
  location_id     uuid REFERENCES location(id),
  version         integer NOT NULL DEFAULT 1,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid REFERENCES app_user(id),
  updated_by      uuid REFERENCES app_user(id),
  deleted_at      timestamptz,
  CONSTRAINT prospect_confirmed_has_location CHECK (review_status <> 'Confirmed' OR location_id IS NOT NULL),
  CONSTRAINT prospect_reachable CHECK (coalesce(btrim(phone), '') <> '' OR coalesce(btrim(email), '') <> '')
);
CREATE INDEX prospect_agent_ix ON prospect (agent_id) WHERE deleted_at IS NULL;
CREATE INDEX prospect_review_ix ON prospect (review_status) WHERE deleted_at IS NULL;

-- ---------------------------------------------------------------------
-- Activity (one row per employee interview)
-- ---------------------------------------------------------------------
CREATE TABLE activity_entry (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_date           date NOT NULL,
  agent_id             uuid NOT NULL REFERENCES app_user(id),
  account_id           uuid NOT NULL REFERENCES account(id),
  location_id          uuid NOT NULL REFERENCES location(id),
  pda_format_id        uuid NOT NULL REFERENCES pda_format(id),   -- format in force when logged
  account_kind         varchar(10) NOT NULL CHECK (account_kind IN ('New', 'Existing')),
  meeting_mode         varchar(10) NOT NULL CHECK (meeting_mode IN ('In-Person', 'Virtual')),
  employee_name        varchar(150) NOT NULL CHECK (btrim(employee_name) <> ''),
  employee_dob         date,
  employee_email       varchar(254),
  employee_cell        varchar(20),
  status               varchar(10) NOT NULL CHECK (status IN ('Enrolled', 'Waived', 'Follow-Up')),
  carrier              varchar(30),
  deduction_frequency  varchar(20) REFERENCES deduction_frequency(code),
  deduction_amount     numeric(12,2) CHECK (deduction_amount IS NULL OR deduction_amount >= 0),
  total_ap             numeric(12,2) NOT NULL DEFAULT 0 CHECK (total_ap >= 0),   -- computed server-side
  referral_count       smallint NOT NULL DEFAULT 0 CHECK (referral_count >= 0),
  notes                text,
  source               varchar(20) NOT NULL DEFAULT 'app' CHECK (source IN ('app', 'import', 'demo')),
  version              integer NOT NULL DEFAULT 1,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  created_by           uuid REFERENCES app_user(id),
  updated_by           uuid REFERENCES app_user(id),
  deleted_at           timestamptz,
  -- Cancelled by the agent with a reason (My Activity). A cancelled entry is also soft-deleted, so every KPI,
  -- report and view leaves it out; it stays listed on the agent's My Activity page with the reason.
  cancelled_at         timestamptz,
  cancelled_by         uuid REFERENCES app_user(id),
  cancel_reason        varchar(500),
  CONSTRAINT activity_ap_only_enrolled CHECK (status = 'Enrolled' OR total_ap = 0),
  CONSTRAINT activity_cancel_has_reason CHECK ((cancelled_at IS NULL) = (cancel_reason IS NULL)),
  CONSTRAINT activity_cancel_is_deleted CHECK (cancelled_at IS NULL OR deleted_at IS NOT NULL)
);
CREATE INDEX activity_entry_date_ix ON activity_entry (entry_date) WHERE deleted_at IS NULL;
CREATE INDEX activity_entry_agent_date_ix ON activity_entry (agent_id, entry_date) WHERE deleted_at IS NULL;
CREATE INDEX activity_entry_location_ix ON activity_entry (location_id, agent_id) WHERE deleted_at IS NULL;
CREATE INDEX activity_entry_account_ix ON activity_entry (account_id) WHERE deleted_at IS NULL;

CREATE TABLE pda_details (
  entry_id               uuid PRIMARY KEY REFERENCES activity_entry(id) ON DELETE CASCADE,
  employee_ext_id        varchar(40),
  ssn_last4_enc          bytea,          -- PII: field-level encrypted (Fernet / AES); never returned unmasked
  employer_group_number  varchar(40),
  pda_region             varchar(10) CHECK (pda_region IS NULL OR pda_region IN ('North', 'Central', 'South')),
  deduction_start_date   date,
  union_name             varchar(60),
  pda_date               date,
  pda_status             varchar(12) CHECK (pda_status IS NULL OR pda_status IN ('Signed', 'Pending', 'Not Signed')),
  signature_date         date,
  id                     uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  created_by             uuid REFERENCES app_user(id),
  updated_by             uuid REFERENCES app_user(id)
);

CREATE TABLE pda_product_line (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_id           uuid NOT NULL REFERENCES activity_entry(id) ON DELETE CASCADE,
  product_id         uuid NOT NULL REFERENCES pda_product(id),
  current_deduction  numeric(12,2) NOT NULL DEFAULT 0 CHECK (current_deduction >= 0),
  change_deduction   numeric(12,2) NOT NULL DEFAULT 0,      -- may be negative (+/-)
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid REFERENCES app_user(id),
  updated_by         uuid REFERENCES app_user(id),
  UNIQUE (entry_id, product_id)
);

-- Log Activity > Payroll Deduction: one row per carrier product the employee has. Carrier and product names are
-- copied in, so the entry still reads correctly if the admin later renames or deletes them.
CREATE TABLE activity_product_line (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_id            uuid NOT NULL REFERENCES activity_entry(id) ON DELETE CASCADE,
  carrier_product_id  uuid REFERENCES carrier_product(id),
  carrier_name        varchar(100) NOT NULL,
  product_name        varchar(100) NOT NULL,
  current_deduction   numeric(12,2) NOT NULL DEFAULT 0 CHECK (current_deduction >= 0),
  change_deduction    numeric(12,2) NOT NULL DEFAULT 0,      -- may be negative (+/-)
  sort_order          smallint NOT NULL DEFAULT 0,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  created_by          uuid REFERENCES app_user(id),
  updated_by          uuid REFERENCES app_user(id),
  CONSTRAINT activity_product_line_result CHECK (current_deduction + change_deduction >= 0)
);
CREATE INDEX activity_product_line_entry_ix ON activity_product_line (entry_id);

CREATE TABLE referral (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_id    uuid NOT NULL REFERENCES activity_entry(id) ON DELETE CASCADE,
  agent_id    uuid NOT NULL REFERENCES app_user(id),
  type        varchar(12) NOT NULL CHECK (type IN ('Individual', 'Group')),
  name        varchar(200) NOT NULL CHECK (btrim(name) <> ''),
  contact     varchar(254),
  status      varchar(12) NOT NULL DEFAULT 'New' CHECK (status IN ('New', 'Contacted', 'Converted')),
  version     integer NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES app_user(id),
  updated_by  uuid REFERENCES app_user(id),
  deleted_at  timestamptz
);
CREATE INDEX referral_agent_ix ON referral (agent_id);
CREATE INDEX referral_entry_ix ON referral (entry_id);

CREATE TABLE follow_up (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_id       uuid NOT NULL REFERENCES activity_entry(id) ON DELETE CASCADE,
  agent_id       uuid NOT NULL REFERENCES app_user(id),
  employee_name  varchar(150) NOT NULL,
  location_id    uuid NOT NULL REFERENCES location(id),
  status         varchar(10) NOT NULL DEFAULT 'Open' CHECK (status IN ('Open', 'Resolved')),
  notes          text,
  resolved_at    timestamptz,
  version        integer NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid REFERENCES app_user(id),
  updated_by     uuid REFERENCES app_user(id),
  deleted_at     timestamptz
);
CREATE INDEX follow_up_agent_status_ix ON follow_up (agent_id, status) WHERE deleted_at IS NULL;

-- ---------------------------------------------------------------------
-- Planning
-- ---------------------------------------------------------------------
CREATE TABLE calendar_event (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type         varchar(12) NOT NULL CHECK (type IN ('enrollment', 'followup', 'sitevisit', 'meeting', 'training', 'timeoff', 'other')),
  title        varchar(200) NOT NULL CHECK (btrim(title) <> ''),
  event_date   date NOT NULL,
  end_date     date,
  all_day      boolean NOT NULL DEFAULT false,
  start_time   time,
  end_time     time,
  team_id      uuid REFERENCES team(id),            -- NULL = company-wide
  location_id  uuid REFERENCES location(id),
  notes        text,
  status       varchar(10) CHECK (status IN ('Assigned', 'Completed')),
  assigned_by  uuid REFERENCES app_user(id),
  assigned_at  timestamptz,
  interviews   integer CHECK (interviews IS NULL OR interviews >= 1),
  version      integer NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid REFERENCES app_user(id),
  updated_by   uuid REFERENCES app_user(id),
  deleted_at   timestamptz,
  CONSTRAINT calendar_event_end_date CHECK (end_date IS NULL OR end_date >= event_date),
  CONSTRAINT calendar_event_times CHECK (all_day OR (start_time IS NOT NULL AND end_time IS NOT NULL AND end_time > start_time)),
  CONSTRAINT calendar_event_status_work CHECK ((type IN ('enrollment', 'followup', 'sitevisit')) = (status IS NOT NULL)),
  CONSTRAINT calendar_event_interviews CHECK (type <> 'enrollment' OR interviews IS NOT NULL),
  CONSTRAINT calendar_event_timeoff_allday CHECK (type <> 'timeoff' OR all_day)
);
CREATE INDEX calendar_event_dates_ix ON calendar_event (event_date, coalesce(end_date, event_date)) WHERE deleted_at IS NULL;
CREATE INDEX calendar_event_team_ix ON calendar_event (team_id) WHERE deleted_at IS NULL;

CREATE TABLE event_attendee (
  event_id    uuid NOT NULL REFERENCES calendar_event(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES app_user(id),
  role        varchar(10) NOT NULL DEFAULT 'primary' CHECK (role IN ('primary', 'secondary')),
  id          uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES app_user(id),
  updated_by  uuid REFERENCES app_user(id),
  PRIMARY KEY (event_id, user_id)
);
CREATE INDEX event_attendee_user_ix ON event_attendee (user_id);

CREATE TABLE assignment_ack (
  user_id          uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  event_id         uuid NOT NULL REFERENCES calendar_event(id) ON DELETE CASCADE,
  acknowledged_at  timestamptz NOT NULL DEFAULT now(),
  id               uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid,
  updated_by       uuid,
  PRIMARY KEY (user_id, event_id)
);

CREATE TABLE weekly_goal (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  week_start  date NOT NULL CHECK (extract(dow FROM week_start) = 0),   -- Sundays (REQ-WEEK-01)
  apv_goal    numeric(12,2) NOT NULL CHECK (apv_goal >= 0),
  version     integer NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES app_user(id),
  updated_by  uuid REFERENCES app_user(id),
  UNIQUE (user_id, week_start)
);

CREATE TABLE monthly_goal (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id                uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  month                  date NOT NULL CHECK (extract(day FROM month) = 1),
  ap_goal                numeric(12,2) NOT NULL DEFAULT 0 CHECK (ap_goal >= 0),
  employees_closed_goal  integer NOT NULL DEFAULT 0 CHECK (employees_closed_goal >= 0),
  version                integer NOT NULL DEFAULT 1,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  created_by             uuid REFERENCES app_user(id),
  updated_by             uuid REFERENCES app_user(id),
  UNIQUE (user_id, month)
);

CREATE TABLE holiday (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  date        date NOT NULL UNIQUE,
  name        varchar(120) NOT NULL,
  source      varchar(10) NOT NULL CHECK (source IN ('computed', 'nager')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  updated_by  uuid
);

-- ---------------------------------------------------------------------
-- Imports, notifications, idempotency, audit
-- ---------------------------------------------------------------------
CREATE TABLE import_job (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind             varchar(20) NOT NULL CHECK (kind IN ('locations', 'users')),
  status           varchar(12) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'previewed', 'committing', 'committed', 'failed')),
  filename         varchar(255),
  file_sha256      char(64) NOT NULL,
  total_rows       integer NOT NULL DEFAULT 0,
  ready_rows       integer NOT NULL DEFAULT 0,
  imported_rows    integer NOT NULL DEFAULT 0,
  skipped_rows     integer NOT NULL DEFAULT 0,
  rows             jsonb NOT NULL DEFAULT '[]'::jsonb,   -- preview: [{row, values, status, error}]
  error            text,
  committed_at     timestamptz,
  version          integer NOT NULL DEFAULT 1,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid REFERENCES app_user(id),
  updated_by       uuid REFERENCES app_user(id)
);
CREATE INDEX import_job_hash_ix ON import_job (kind, file_sha256);

CREATE TABLE idempotency_record (
  key            varchar(100) NOT NULL,
  user_id        uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  endpoint       varchar(200) NOT NULL,
  status_code    smallint NOT NULL,
  response_body  jsonb NOT NULL,
  id             uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  updated_by     uuid,
  PRIMARY KEY (user_id, endpoint, key)
);

CREATE TABLE notification_log (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  trigger     varchar(30) NOT NULL,      -- 'new_assignment', 'work_soon', 'unscheduled_agents', 'location_expiring', 'new_group'
  target_id   varchar(100) NOT NULL,     -- event id, location id, or week key
  channel     varchar(10) NOT NULL CHECK (channel IN ('inapp', 'push', 'email')),
  title       varchar(200) NOT NULL,     -- never contains employee PII (REQ-NOT-03)
  body        varchar(500),
  url         varchar(300),
  read_at     timestamptz,
  sent_at     timestamptz NOT NULL DEFAULT now(),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  updated_by  uuid,
  UNIQUE (user_id, trigger, target_id, channel)    -- REQ-NOT-01: at most once per trigger per user
);

CREATE TABLE notification_preference (
  user_id        uuid PRIMARY KEY REFERENCES app_user(id) ON DELETE CASCADE,
  push_enabled   boolean NOT NULL DEFAULT false,
  email_enabled  boolean NOT NULL DEFAULT false,
  id             uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  version        integer NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  updated_by     uuid
);

CREATE TABLE push_subscription (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  endpoint    text NOT NULL UNIQUE,
  p256dh      text NOT NULL,
  auth        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  updated_by  uuid
);

CREATE TABLE audit_log (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id    uuid REFERENCES app_user(id),
  action      varchar(40) NOT NULL,          -- 'create', 'update', 'delete', 'disable', 'password_reset', ...
  entity      varchar(40) NOT NULL,
  entity_id   varchar(100),
  before      jsonb,
  after       jsonb,
  request_id  varchar(64),
  at          timestamptz NOT NULL DEFAULT now(),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  updated_by  uuid
);
CREATE INDEX audit_log_entity_ix ON audit_log (entity, entity_id, at DESC);
CREATE INDEX audit_log_at_ix ON audit_log (at DESC);
CREATE TRIGGER audit_log_append_only BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION pulse.forbid_mutation();

-- ---------------------------------------------------------------------
-- updated_at triggers on every table that has the column
-- ---------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOR t IN
    SELECT c.table_name FROM information_schema.columns c
    WHERE c.table_schema = 'pulse' AND c.column_name = 'updated_at' AND c.table_name <> 'audit_log'
  LOOP
    EXECUTE format('CREATE TRIGGER %I_touch BEFORE UPDATE ON pulse.%I FOR EACH ROW EXECUTE FUNCTION pulse.touch_updated_at()', t, t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------
-- Reporting views (read-only conveniences; the API's domain module is the
-- single source of the formulas — these only expose base facts)
-- ---------------------------------------------------------------------
CREATE VIEW v_current_assignment AS
  SELECT la.*, l.account_id, l.region_id AS location_region_id
  FROM location_assignment la JOIN location l ON l.id = la.location_id
  WHERE la.is_current AND l.deleted_at IS NULL;

-- Region > Account > Location: activity is attributed to its account's region, whoever logged it.
CREATE VIEW v_activity_fact AS
  SELECT e.id, e.entry_date, e.agent_id, u.team_id, a.region_id,
         e.account_id, e.location_id, e.status, e.total_ap, e.referral_count
  FROM activity_entry e
  JOIN app_user u ON u.id = e.agent_id
  JOIN account a ON a.id = e.account_id
  WHERE e.deleted_at IS NULL;

COMMIT;
