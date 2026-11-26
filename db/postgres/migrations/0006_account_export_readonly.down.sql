-- Destructive development rollback only; explicit reviewed checksum and empty DB.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SELECT pg_catalog.pg_advisory_xact_lock(682104001);

DO $guard$
BEGIN
  IF current_database() <> 'mindtrace_schema_test'
    OR inet_server_addr() IS DISTINCT FROM inet '127.0.0.1'
    OR inet_server_port() <> 55432
    OR current_setting('data_directory') <> 'D:/MindTraceLocal/postgres16-test/data'
    OR current_setting('mindtrace.allow_export_rollback', true) IS DISTINCT FROM 'yes'
    OR NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user)
    OR (SELECT max(version) FROM mindtrace_meta.schema_migrations) IS DISTINCT FROM 6::bigint
    OR NOT EXISTS (SELECT FROM mindtrace_meta.schema_migrations WHERE version = 6
      AND checksum = current_setting('mindtrace.export_rollback_checksum', true))
    OR EXISTS (SELECT FROM mindtrace.accounts)
    OR EXISTS (SELECT FROM mindtrace.auth_identities)
    OR EXISTS (SELECT FROM mindtrace.product_consents)
    OR EXISTS (SELECT FROM mindtrace.ai_processing_consents)
    OR EXISTS (SELECT FROM mindtrace.journal_entries)
    OR EXISTS (SELECT FROM mindtrace_feedback.entries)
    OR EXISTS (SELECT FROM mindtrace_auth.sessions)
    OR EXISTS (SELECT FROM mindtrace_auth.session_credentials)
    OR EXISTS (SELECT FROM mindtrace_auth.verification_challenges)
    OR EXISTS (SELECT FROM mindtrace_auth.rate_limit_buckets)
    OR EXISTS (SELECT FROM mindtrace_deletion.tasks) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'EXPORT_ROLLBACK_REJECTED';
  END IF;
END;
$guard$;

SET LOCAL ROLE mindtrace_feedback_owner;
DROP POLICY export_feedback_select ON mindtrace_feedback.entries;
REVOKE SELECT ON mindtrace_feedback.entries FROM mindtrace_app;
RESET ROLE;

DELETE FROM mindtrace_meta.schema_migrations WHERE version = 6;
COMMIT;
