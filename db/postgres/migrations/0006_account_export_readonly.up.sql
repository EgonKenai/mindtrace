-- Explicit administrator psql only; migration_sha256 must name this exact file.
-- P1-D account export read-only migration: least-privilege column SELECT + owner/succeeded RLS on mindtrace_feedback.entries.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SELECT pg_catalog.pg_advisory_xact_lock(682104001);

DO $guard$
BEGIN
  IF current_setting('server_version_num')::integer < 160000
    OR current_setting('server_encoding') <> 'UTF8'
    OR NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user)
    OR (SELECT max(version) FROM mindtrace_meta.schema_migrations) IS DISTINCT FROM 5::bigint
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
    OR EXISTS (SELECT FROM pg_policies WHERE schemaname = 'mindtrace_feedback'
      AND tablename = 'entries' AND policyname = 'export_feedback_select') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'EXPORT_MIGRATION_REJECTED';
  END IF;
END;
$guard$;

-- Least-privilege read-only export grant on mindtrace_feedback.entries for mindtrace_app.
-- Deliberately omits operation_id and created_at, and grants no INSERT/UPDATE/DELETE.
SET LOCAL ROLE mindtrace_feedback_owner;

GRANT SELECT (app_user_id, entry_id, revision, state, result, metadata, updated_at)
  ON mindtrace_feedback.entries TO mindtrace_app;

CREATE POLICY export_feedback_select ON mindtrace_feedback.entries
  FOR SELECT TO mindtrace_app
  USING (
    app_user_id = mindtrace.current_app_user_id()
    AND state = 'succeeded'
  );

RESET ROLE;

INSERT INTO mindtrace_meta.schema_migrations(version, name, checksum)
VALUES (6, '0006_account_export_readonly', :'migration_sha256');
COMMIT;
