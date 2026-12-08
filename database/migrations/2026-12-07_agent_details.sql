-- Management > Agents: licensing and contact details captured for each agent, including their Long Term
-- Care certificate number. Adds the columns that schema.sql now creates. Safe to run more than once.
--   psql -U pulse -h localhost -d pulse -v ON_ERROR_STOP=1 -f database\migrations\2026-12-07_agent_details_ltc_certificate.sql
SET search_path TO pulse, public;

ALTER TABLE app_user
  ADD COLUMN IF NOT EXISTS chubb_writing_number  varchar(30),
  ADD COLUMN IF NOT EXISTS nlg_writing_number    varchar(30),
  ADD COLUMN IF NOT EXISTS fl_215_license_number varchar(30),
  ADD COLUMN IF NOT EXISTS npn                   varchar(10) CHECK (npn ~ '^[0-9]{1,10}$'),
  ADD COLUMN IF NOT EXISTS cell_phone            varchar(20),
  ADD COLUMN IF NOT EXISTS address_line1         varchar(150),
  ADD COLUMN IF NOT EXISTS address_line2         varchar(150),
  ADD COLUMN IF NOT EXISTS city                  varchar(80),
  ADD COLUMN IF NOT EXISTS state                 char(2) CHECK (state ~ '^[A-Z]{2}$'),
  ADD COLUMN IF NOT EXISTS zip                   varchar(10) CHECK (zip ~ '^[0-9]{5}(-[0-9]{4})?$'),
  ADD COLUMN IF NOT EXISTS ltc_certificate_number varchar(30);
