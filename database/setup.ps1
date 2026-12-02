# Creates the PULSE database and loads schema + DML.
#   powershell -File database\setup.ps1 -SuperPassword <postgres password> [-Demo]
# Re-running the DML is safe (idempotent). -Recreate drops and rebuilds the pulse schema first.
param(
  [Parameter(Mandatory = $true)][string]$SuperPassword,
  [string]$PgBin = "C:\Program Files\PostgreSQL\18\bin",
  [string]$DbName = "pulse",
  [string]$AppUser = "pulse",
  [string]$AppPassword = "pulse",
  [switch]$Recreate,
  [switch]$Demo
)
$ErrorActionPreference = "Stop"
$psql = Join-Path $PgBin "psql.exe"
$root = Split-Path -Parent $PSScriptRoot

$env:PGPASSWORD = $SuperPassword
if (-not (& $psql -U postgres -h localhost -w -tAc "select 1 from pg_roles where rolname='$AppUser'")) {
  & $psql -U postgres -h localhost -w -v ON_ERROR_STOP=1 -c "CREATE ROLE $AppUser LOGIN PASSWORD '$AppPassword' CREATEDB;"
}
if (-not (& $psql -U postgres -h localhost -w -tAc "select 1 from pg_database where datname='$DbName'")) {
  & $psql -U postgres -h localhost -w -v ON_ERROR_STOP=1 -c "CREATE DATABASE $DbName OWNER $AppUser;"
}

$env:PGPASSWORD = $AppPassword
$db = @('-U', $AppUser, '-h', 'localhost', '-w', '-d', $DbName, '-v', 'ON_ERROR_STOP=1', '-q')
$hasSchema = & $psql @db -tAc "select 1 from information_schema.schemata where schema_name='pulse'"
if ($Recreate -and $hasSchema) { & $psql @db -c "DROP SCHEMA pulse CASCADE;"; $hasSchema = $null }
if (-not $hasSchema) { & $psql @db -f (Join-Path $root "database\schema.sql") }
& $psql @db -f (Join-Path $root "database\dml\01_reference_data.sql")
# Customer data is not in the repository. Generate it from the customer's spreadsheets (kept outside git):
#   python -I database\scripts\generate_customer_dml.py
$customer = Join-Path $root "database\dml\02_customer_data.sql"
if (Test-Path $customer) { & $psql @db -f $customer }
else { Write-Warning "Skipped customer data: $customer not found. Put the customer spreadsheets in the project root and run: python -I database\scripts\generate_customer_dml.py" }

if ($Demo) {
  $env:PULSE_DATABASE_URL = "postgresql+psycopg://${AppUser}:${AppPassword}@localhost:5432/$DbName"
  Push-Location (Join-Path $root "backend")
  python ..\database\scripts\seed_demo.py
  Pop-Location
}
Write-Host "PULSE database '$DbName' is ready."
