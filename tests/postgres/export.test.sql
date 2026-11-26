-- psql only; isolated local export test database only. Never run against production or V2.
\set ON_ERROR_STOP on
SET lock_timeout = '5s';
SET statement_timeout = '15s';

DO $guard$
BEGIN
  IF current_database() <> 'mindtrace_export_test'
    OR inet_server_addr() IS DISTINCT FROM inet '127.0.0.1'
    OR inet_server_port() <> 55435
    OR current_setting('server_version_num')::int < 160000
    OR current_setting('server_encoding') <> 'UTF8'
    OR NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user)
    OR current_setting('mindtrace.allow_export_sql_test', true) IS DISTINCT FROM 'yes'
    OR (SELECT max(version) FROM mindtrace_meta.schema_migrations) IS DISTINCT FROM 6::bigint
    OR NOT EXISTS (
      SELECT FROM mindtrace_meta.schema_migrations
      WHERE version = 6 AND checksum = current_setting('mindtrace.export_test_checksum', true)
    )
    OR EXISTS (SELECT FROM mindtrace.accounts)
    OR EXISTS (SELECT FROM mindtrace.auth_identities)
    OR EXISTS (SELECT FROM mindtrace.product_consents)
    OR EXISTS (SELECT FROM mindtrace.ai_processing_consents)
    OR EXISTS (SELECT FROM mindtrace.journal_entries)
    OR EXISTS (SELECT FROM mindtrace_feedback.entries)
    OR EXISTS (SELECT FROM mindtrace_auth.sessions)
    OR EXISTS (SELECT FROM mindtrace_auth.session_credentials)
    OR EXISTS (SELECT FROM mindtrace_deletion.tasks) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'EXPORT_TEST_GATES_REQUIRED';
  END IF;
END;
$guard$;

CREATE FUNCTION pg_temp.assert_true(value boolean, label text) RETURNS void LANGUAGE plpgsql AS $assert$
BEGIN
  IF value IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'EXPORT_ASSERTION_FAILED:%', label;
  END IF;
END;
$assert$;

CREATE FUNCTION pg_temp.expect_error(command text, expected_state text, label text) RETURNS void LANGUAGE plpgsql AS $error$
BEGIN
  BEGIN
    EXECUTE command;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE = expected_state THEN
      RETURN;
    END IF;
    RAISE EXCEPTION 'EXPORT_UNEXPECTED_SQLSTATE:%:%', label, SQLSTATE;
  END;
  RAISE EXCEPTION 'EXPORT_EXPECTED_ERROR_NOT_OBSERVED:%', label;
END;
$error$;

DO $pgtemp$
BEGIN
  EXECUTE format(
    'GRANT USAGE ON SCHEMA %I TO mindtrace_app',
    (SELECT nspname FROM pg_namespace WHERE oid = pg_my_temp_schema())
  );
END;
$pgtemp$;

-- 1. Catalog, FORCE RLS, policy, and least-privilege column permission matrix for 0006
SELECT pg_temp.assert_true(
  (SELECT c.relrowsecurity AND c.relforcerowsecurity
     AND c.relowner = (SELECT oid FROM pg_roles WHERE rolname = 'mindtrace_feedback_owner')
   FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'mindtrace_feedback' AND c.relname = 'entries'),
  'feedback_entries_force_rls'
);

SELECT pg_temp.assert_true(
  (SELECT count(*) = 1
   FROM pg_policies
   WHERE schemaname = 'mindtrace_feedback'
     AND tablename = 'entries'
     AND policyname = 'export_feedback_select'
     AND cmd = 'SELECT'
     AND 'mindtrace_app' = ANY(roles)),
  'export_feedback_select_policy_exists'
);

-- Allowed SELECT columns for mindtrace_app
SELECT pg_temp.assert_true(
  has_column_privilege('mindtrace_app', 'mindtrace_feedback.entries', 'app_user_id', 'SELECT')
  AND has_column_privilege('mindtrace_app', 'mindtrace_feedback.entries', 'entry_id', 'SELECT')
  AND has_column_privilege('mindtrace_app', 'mindtrace_feedback.entries', 'revision', 'SELECT')
  AND has_column_privilege('mindtrace_app', 'mindtrace_feedback.entries', 'state', 'SELECT')
  AND has_column_privilege('mindtrace_app', 'mindtrace_feedback.entries', 'result', 'SELECT')
  AND has_column_privilege('mindtrace_app', 'mindtrace_feedback.entries', 'metadata', 'SELECT')
  AND has_column_privilege('mindtrace_app', 'mindtrace_feedback.entries', 'updated_at', 'SELECT'),
  'export_allowed_columns_granted'
);

-- Forbidden columns and write privileges must NOT be granted to mindtrace_app
SELECT pg_temp.assert_true(
  NOT has_column_privilege('mindtrace_app', 'mindtrace_feedback.entries', 'operation_id', 'SELECT')
  AND NOT has_column_privilege('mindtrace_app', 'mindtrace_feedback.entries', 'created_at', 'SELECT')
  AND NOT has_table_privilege('mindtrace_app', 'mindtrace_feedback.entries', 'INSERT')
  AND NOT has_table_privilege('mindtrace_app', 'mindtrace_feedback.entries', 'UPDATE')
  AND NOT has_table_privilege('mindtrace_app', 'mindtrace_feedback.entries', 'DELETE')
  AND NOT has_table_privilege('mindtrace_app', 'mindtrace_feedback.entries', 'TRUNCATE'),
  'export_forbidden_columns_and_writes_revoked'
);

-- 2. Seed two isolated fictional users with succeeded and non-succeeded feedback rows
BEGIN;

INSERT INTO mindtrace.accounts(
  app_user_id, locale, time_zone, status, display_name, safety_region,
  adult_confirmed_at_seconds, adult_confirmed_at_nanoseconds,
  created_at_seconds, created_at_nanoseconds, updated_at_seconds, updated_at_nanoseconds
) VALUES
  ('fictional-exp-sql-a', 'zh-CN', 'Asia/Shanghai', 'active', 'User A', 'CN', 1782259200, 0, 1782259200, 0, 1782259200, 0),
  ('fictional-exp-sql-b', 'zh-CN', 'Asia/Shanghai', 'active', 'User B', 'CN', 1782259200, 0, 1782259200, 0, 1782259200, 0);

INSERT INTO mindtrace.journal_entries(
  app_user_id, entry_id, mood, stress, energy, sleep_hours, sleep_quality,
  event_tags, note, occurred_at_seconds, occurred_at_nanoseconds,
  local_date, time_zone, revision,
  created_at_seconds, created_at_nanoseconds, updated_at_seconds, updated_at_nanoseconds
) VALUES
  ('fictional-exp-sql-a', 'entry-a-1', 7, 3, 6, 7.5, 7, ARRAY['study'], 'fictional note a', 1782259200, 0, '2026-06-24', 'Asia/Shanghai', 5, 1782259200, 0, 1782259200, 0),
  ('fictional-exp-sql-b', 'entry-b-1', 5, 5, 5, 6.5, 5, ARRAY['work'], 'fictional note b', 1782259200, 0, '2026-06-24', 'Asia/Shanghai', 1, 1782259200, 0, 1782259200, 0);

INSERT INTO mindtrace_feedback.entries(app_user_id, entry_id, revision, operation_id, state, result, metadata) VALUES
  ('fictional-exp-sql-a', 'entry-a-1', 1, '00000000-0000-4000-8000-000000000101', 'succeeded', '{"kind":"normal"}'::jsonb, '{"source":"ai"}'::jsonb),
  ('fictional-exp-sql-a', 'entry-a-1', 2, '00000000-0000-4000-8000-000000000102', 'claimed', NULL, '{}'::jsonb),
  ('fictional-exp-sql-a', 'entry-a-1', 3, '00000000-0000-4000-8000-000000000103', 'dispatched', NULL, '{}'::jsonb),
  ('fictional-exp-sql-a', 'entry-a-1', 4, '00000000-0000-4000-8000-000000000104', 'failed', NULL, '{}'::jsonb),
  ('fictional-exp-sql-a', 'entry-a-1', 5, '00000000-0000-4000-8000-000000000105', 'uncertain', NULL, '{}'::jsonb),
  ('fictional-exp-sql-b', 'entry-b-1', 1, '00000000-0000-4000-8000-000000000201', 'succeeded', '{"kind":"normal"}'::jsonb, '{"source":"ai"}'::jsonb);

-- 3. Verify fail-closed RLS and column/write restrictions as mindtrace_app
SET LOCAL ROLE mindtrace_app;

-- Without set_local_user, 0 rows must be visible
SELECT pg_temp.assert_true(
  (SELECT count(*) = 0 FROM mindtrace_feedback.entries),
  'rls_fail_closed_without_user_context'
);

-- With User A context, only User A's succeeded row is visible
SELECT mindtrace.set_local_user('fictional-exp-sql-a');
SELECT pg_temp.assert_true(
  (SELECT count(*) = 1 AND bool_and(app_user_id = 'fictional-exp-sql-a' AND entry_id = 'entry-a-1' AND revision = 1 AND state = 'succeeded')
   FROM (
     SELECT app_user_id, entry_id, revision, state, result, metadata, updated_at
     FROM mindtrace_feedback.entries
   ) AS visible),
  'rls_user_a_only_own_succeeded_feedback'
);

-- Forbidden columns and SELECT * must fail with 42501
SELECT pg_temp.expect_error(
  'SELECT operation_id FROM mindtrace_feedback.entries',
  '42501',
  'forbid_operation_id_select'
);
SELECT pg_temp.expect_error(
  'SELECT created_at FROM mindtrace_feedback.entries',
  '42501',
  'forbid_created_at_select'
);
SELECT pg_temp.expect_error(
  'SELECT * FROM mindtrace_feedback.entries',
  '42501',
  'forbid_select_star'
);

-- Write operations must fail with 42501
SELECT pg_temp.expect_error(
  $$INSERT INTO mindtrace_feedback.entries(app_user_id, entry_id, revision, operation_id, state) VALUES ('fictional-exp-sql-a', 'entry-a-1', 99, '00000000-0000-4000-8000-000000000999', 'claimed')$$,
  '42501',
  'forbid_feedback_insert'
);
SELECT pg_temp.expect_error(
  $$UPDATE mindtrace_feedback.entries SET state = 'failed' WHERE entry_id = 'entry-a-1'$$,
  '42501',
  'forbid_feedback_update'
);
SELECT pg_temp.expect_error(
  $$DELETE FROM mindtrace_feedback.entries WHERE entry_id = 'entry-a-1'$$,
  '42501',
  'forbid_feedback_delete'
);

-- Switch to User B context -> only User B's succeeded row is visible
SELECT mindtrace.set_local_user('fictional-exp-sql-b');
SELECT pg_temp.assert_true(
  (SELECT count(*) = 1 AND bool_and(app_user_id = 'fictional-exp-sql-b' AND entry_id = 'entry-b-1' AND revision = 1 AND state = 'succeeded')
   FROM (
     SELECT app_user_id, entry_id, revision, state, result, metadata, updated_at
     FROM mindtrace_feedback.entries
   ) AS visible),
  'rls_user_b_only_own_succeeded_feedback'
);

ROLLBACK;

SELECT 'EXPORT_SQL_TESTS_PASSED';
