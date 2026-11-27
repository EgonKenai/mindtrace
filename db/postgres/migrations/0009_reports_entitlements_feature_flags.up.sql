-- Explicit administrator psql only; migration_sha256 must name this exact file.
-- P2-C migration: feature_flags, entitlements, and 30-day idempotent monthly_reports
-- with FORCE RLS, 14-day threshold checks, state-transition triggers,
-- least-privilege app/export grants, and ON DELETE CASCADE account deletion coverage.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SELECT pg_catalog.pg_advisory_xact_lock(682104001);

DO $guard$
BEGIN
  IF current_setting('server_version_num')::integer < 160000
    OR current_setting('server_encoding') <> 'UTF8'
    OR NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user)
    OR (SELECT max(version) FROM mindtrace_meta.schema_migrations) IS DISTINCT FROM 8::bigint
    OR NOT EXISTS (SELECT FROM mindtrace_meta.schema_migrations WHERE version = 1
      AND checksum = '18a7457cc71f15e7969806ade3053be8ba091c6f8cabf031ccde5af87cd5d87d')
    OR NOT EXISTS (SELECT FROM mindtrace_meta.schema_migrations WHERE version = 2
      AND checksum = '16b7e889d45c4217f6c12185b35bb10ac5681fc3201ec91ce691bc69e5293693')
    OR NOT EXISTS (SELECT FROM mindtrace_meta.schema_migrations WHERE version = 3
      AND checksum = '05a606421de6463e2ff6fa6c763a18bb0d1ed2e621ba9a687610c071b2d41efa')
    OR NOT EXISTS (SELECT FROM mindtrace_meta.schema_migrations WHERE version = 4
      AND checksum = 'f7c24deba075a1051554493f59e75c967e01da9cf60d33173d281329b58f2300')
    OR NOT EXISTS (SELECT FROM mindtrace_meta.schema_migrations WHERE version = 5
      AND checksum = 'bb04b456bb2cd7bd921fd190dbdc38f67346c02496e2d85d4c4fa271c2e8eef0')
    OR NOT EXISTS (SELECT FROM mindtrace_meta.schema_migrations WHERE version = 6
      AND checksum = 'a3cb3d7abd2f0375bd7f5ae5668a092cdd11a2a8befe90ef88f60edc55293bd9')
    OR NOT EXISTS (SELECT FROM mindtrace_meta.schema_migrations WHERE version = 7
      AND checksum = '3b27bc55b04ae53bb5a174a5cbfe3c45f209a1302674c5ba296c1941022aa097')
    OR NOT EXISTS (SELECT FROM mindtrace_meta.schema_migrations WHERE version = 8
      AND checksum = '643cf02adbc0fccb538eff382120d808d8cc9b1dd7669b48097238a256d71751')
    OR to_regclass('mindtrace.feature_flags') IS NOT NULL
    OR to_regclass('mindtrace.entitlements') IS NOT NULL
    OR to_regclass('mindtrace.monthly_reports') IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'P2C_REPORTS_BILLING_MIGRATION_REJECTED';
  END IF;
END;
$guard$;

SET LOCAL ROLE mindtrace_owner;

-- 1. Global server-readable feature flags (fail-closed when absent; read-only for mindtrace_app).
CREATE TABLE mindtrace.feature_flags (
  flag_key text COLLATE "C" PRIMARY KEY
    CHECK (flag_key ~ '^[A-Za-z][A-Za-z0-9_]{0,63}$'),
  enabled boolean NOT NULL DEFAULT false,
  rollout_percent smallint NOT NULL DEFAULT 0
    CHECK (rollout_percent BETWEEN 0 AND 100),
  description text NOT NULL DEFAULT ''
    CHECK (char_length(description) <= 240),
  schema_version smallint NOT NULL DEFAULT 1
    CHECK (schema_version = 1),
  created_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  CHECK (isfinite(created_at) AND isfinite(updated_at))
);

-- 2. Per-user billing/test entitlements (read-only for mindtrace_app; ON DELETE CASCADE on account deletion).
CREATE TABLE mindtrace.entitlements (
  app_user_id mindtrace.app_user_id PRIMARY KEY
    REFERENCES mindtrace.accounts(app_user_id) ON DELETE CASCADE,
  provider text COLLATE "C" NOT NULL DEFAULT 'test'
    CHECK (provider IN ('test', 'manual_grant', 'stripe', 'alipay', 'wechat_pay')),
  features jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(features) = 'object' AND octet_length(features::text) <= 4096),
  valid_until timestamptz(6)
    CHECK (valid_until IS NULL OR isfinite(valid_until)),
  reason text NOT NULL DEFAULT ''
    CHECK (char_length(reason) <= 240),
  schema_version smallint NOT NULL DEFAULT 1
    CHECK (schema_version = 1),
  created_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  CHECK (isfinite(created_at) AND isfinite(updated_at))
);

-- 3. 30-day idempotent personal mood pattern reports (zero-PII, 14-day threshold, per-period unique).
CREATE TABLE mindtrace.monthly_reports (
  app_user_id mindtrace.app_user_id NOT NULL
    REFERENCES mindtrace.accounts(app_user_id) ON DELETE CASCADE,
  report_id text COLLATE "C" NOT NULL
    CHECK (char_length(report_id) BETWEEN 1 AND 128),
  period_start date NOT NULL
    CHECK (period_start BETWEEN date '0001-01-01' AND date '9999-12-31'),
  period_end date NOT NULL
    CHECK (
      period_end BETWEEN date '0001-01-01' AND date '9999-12-31'
      AND period_end >= period_start
      AND (period_end - period_start) = 29
    ),
  time_zone text NOT NULL
    CHECK (char_length(time_zone) BETWEEN 1 AND 100),
  status text NOT NULL
    CHECK (status IN ('pending', 'ready', 'insufficient_data', 'failed')),
  entry_day_count smallint NOT NULL
    CHECK (entry_day_count BETWEEN 0 AND 30),
  entry_count integer NOT NULL
    CHECK (entry_count >= 0),
  statistics jsonb NOT NULL
    CHECK (jsonb_typeof(statistics) = 'object' AND octet_length(statistics::text) <= 32768),
  content jsonb
    CHECK (content IS NULL OR (jsonb_typeof(content) = 'object' AND octet_length(content::text) <= 49152)),
  source_type text NOT NULL
    CHECK (source_type IN ('ai_generated', 'rules_fallback', 'insufficient_data', 'pending')),
  safety_label text NOT NULL
    CHECK (safety_label IN ('low_risk', 'safe_fallback', 'insufficient_data', 'pending')),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(metadata) = 'object' AND octet_length(metadata::text) <= 4096),
  schema_version smallint NOT NULL DEFAULT 1
    CHECK (schema_version = 1),
  generated_at timestamptz(6)
    CHECK (generated_at IS NULL OR isfinite(generated_at)),
  created_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (app_user_id, report_id),
  UNIQUE (app_user_id, period_start, period_end),
  CHECK ((status = 'ready') = (content IS NOT NULL)),
  CHECK (status <> 'ready' OR entry_day_count >= 14),
  CHECK (status <> 'insufficient_data' OR entry_day_count < 14),
  CHECK ((status IN ('ready', 'insufficient_data')) = (generated_at IS NOT NULL)),
  CHECK (entry_count >= entry_day_count),
  CHECK (isfinite(created_at) AND isfinite(updated_at))
);

CREATE INDEX monthly_reports_owner_period_idx
  ON mindtrace.monthly_reports (app_user_id, period_end DESC, report_id DESC);

-- Triggers: enforce immutable identity/period/provenance fields, timestamps, and valid state transitions.
CREATE FUNCTION mindtrace.guard_feature_flag_write()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog
AS $flag$
DECLARE now_ts timestamptz(6) := clock_timestamp();
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.flag_key IS DISTINCT FROM OLD.flag_key
      OR NEW.schema_version IS DISTINCT FROM OLD.schema_version
      OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'IMMUTABLE_FEATURE_FLAG_FIELD';
    END IF;
  ELSE
    NEW.schema_version := 1;
    NEW.created_at := now_ts;
  END IF;
  NEW.updated_at := now_ts;
  RETURN NEW;
END;
$flag$;

CREATE TRIGGER feature_flag_write BEFORE INSERT OR UPDATE ON mindtrace.feature_flags
  FOR EACH ROW EXECUTE FUNCTION mindtrace.guard_feature_flag_write();

CREATE FUNCTION mindtrace.guard_entitlement_write()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog
AS $entitlement$
DECLARE now_ts timestamptz(6) := clock_timestamp();
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.app_user_id IS DISTINCT FROM OLD.app_user_id
      OR NEW.schema_version IS DISTINCT FROM OLD.schema_version
      OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'IMMUTABLE_ENTITLEMENT_FIELD';
    END IF;
  ELSE
    NEW.schema_version := 1;
    NEW.created_at := now_ts;
  END IF;
  NEW.updated_at := now_ts;
  RETURN NEW;
END;
$entitlement$;

CREATE TRIGGER entitlement_write BEFORE INSERT OR UPDATE ON mindtrace.entitlements
  FOR EACH ROW EXECUTE FUNCTION mindtrace.guard_entitlement_write();

CREATE FUNCTION mindtrace.guard_monthly_report_write()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog
AS $report$
DECLARE now_ts timestamptz(6) := clock_timestamp();
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.app_user_id IS DISTINCT FROM OLD.app_user_id
      OR NEW.report_id IS DISTINCT FROM OLD.report_id
      OR NEW.period_start IS DISTINCT FROM OLD.period_start
      OR NEW.period_end IS DISTINCT FROM OLD.period_end
      OR NEW.time_zone IS DISTINCT FROM OLD.time_zone
      OR NEW.schema_version IS DISTINCT FROM OLD.schema_version
      OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'IMMUTABLE_MONTHLY_REPORT_FIELD';
    END IF;
    IF OLD.status <> 'pending' OR NEW.status NOT IN ('ready', 'insufficient_data', 'failed') THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'INVALID_MONTHLY_REPORT_TRANSITION';
    END IF;
    IF NEW.status IN ('ready', 'insufficient_data') THEN
      NEW.generated_at := now_ts;
    ELSE
      NEW.generated_at := NULL;
    END IF;
  ELSE
    NEW.schema_version := 1;
    NEW.created_at := now_ts;
    IF NEW.status IN ('ready', 'insufficient_data') THEN
      NEW.generated_at := now_ts;
    ELSE
      NEW.generated_at := NULL;
    END IF;
  END IF;
  NEW.updated_at := now_ts;
  RETURN NEW;
END;
$report$;

CREATE TRIGGER monthly_report_write BEFORE INSERT OR UPDATE ON mindtrace.monthly_reports
  FOR EACH ROW EXECUTE FUNCTION mindtrace.guard_monthly_report_write();

-- FORCE RLS on all three P2-C tables.
ALTER TABLE mindtrace.feature_flags ENABLE ROW LEVEL SECURITY;
ALTER TABLE mindtrace.feature_flags FORCE ROW LEVEL SECURITY;
ALTER TABLE mindtrace.entitlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE mindtrace.entitlements FORCE ROW LEVEL SECURITY;
ALTER TABLE mindtrace.monthly_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE mindtrace.monthly_reports FORCE ROW LEVEL SECURITY;

-- Server-readable policy for global feature flags (read-only for mindtrace_app).
CREATE POLICY feature_flags_app_read ON mindtrace.feature_flags
  FOR SELECT TO mindtrace_app USING (true);

-- Owner-scoped read-only policy for entitlements (mindtrace_app cannot self-grant).
CREATE POLICY entitlements_owner_read ON mindtrace.entitlements
  FOR SELECT TO mindtrace_app
  USING (app_user_id = mindtrace.current_app_user_id());

-- Owner-scoped policy for monthly reports.
CREATE POLICY monthly_reports_owner ON mindtrace.monthly_reports TO mindtrace_app
  USING (app_user_id = mindtrace.current_app_user_id())
  WITH CHECK (app_user_id = mindtrace.current_app_user_id());

-- Account deletion policies for mindtrace_deletion_owner on user-owned P2-C tables.
CREATE POLICY deletion_entitlements_select ON mindtrace.entitlements
  FOR SELECT TO mindtrace_deletion_owner USING (true);
CREATE POLICY deletion_entitlements_delete ON mindtrace.entitlements
  FOR DELETE TO mindtrace_deletion_owner USING (true);

CREATE POLICY deletion_monthly_reports_select ON mindtrace.monthly_reports
  FOR SELECT TO mindtrace_deletion_owner USING (true);
CREATE POLICY deletion_monthly_reports_delete ON mindtrace.monthly_reports
  FOR DELETE TO mindtrace_deletion_owner USING (true);

-- Least-privilege grants: omit server-managed timestamp/schema_version columns from DML.
REVOKE ALL ON mindtrace.feature_flags, mindtrace.entitlements, mindtrace.monthly_reports
  FROM PUBLIC, mindtrace_app, mindtrace_identity;
REVOKE ALL ON FUNCTION mindtrace.guard_feature_flag_write(),
  mindtrace.guard_entitlement_write(),
  mindtrace.guard_monthly_report_write() FROM PUBLIC;

GRANT SELECT ON mindtrace.feature_flags, mindtrace.entitlements, mindtrace.monthly_reports
  TO mindtrace_app;

GRANT INSERT (app_user_id, report_id, period_start, period_end, time_zone, status, entry_day_count, entry_count, statistics, content, source_type, safety_label, metadata),
  UPDATE (status, entry_day_count, entry_count, statistics, content, source_type, safety_label, metadata)
  ON mindtrace.monthly_reports TO mindtrace_app;

-- Account deletion coverage for mindtrace_deletion_owner.
GRANT SELECT (app_user_id), DELETE ON mindtrace.entitlements TO mindtrace_deletion_owner;
GRANT SELECT (app_user_id, report_id), DELETE ON mindtrace.monthly_reports TO mindtrace_deletion_owner;

RESET ROLE;

INSERT INTO mindtrace_meta.schema_migrations(version, name, checksum)
VALUES (9, '0009_reports_entitlements_feature_flags', :'migration_sha256');
COMMIT;
