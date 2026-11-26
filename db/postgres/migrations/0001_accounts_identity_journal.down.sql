-- Destructive development-only rollback. Never called on application startup/failure.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SELECT pg_catalog.pg_advisory_xact_lock(682104001);
DO $guard$
BEGIN
  IF current_database() <> 'mindtrace_schema_test'
    OR current_setting('mindtrace.allow_destructive_rollback', true) IS DISTINCT FROM 'yes'
    OR inet_server_addr() IS NULL OR inet_server_addr() NOT IN (inet '127.0.0.1', inet '::1') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'DEVELOPMENT_ROLLBACK_NOT_AUTHORIZED';
  END IF;
  IF (SELECT max(version) FROM mindtrace_meta.schema_migrations) IS DISTINCT FROM 1::bigint THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'ROLLBACK_ORDER_INVALID';
  END IF;
END;
$guard$;
SET LOCAL ROLE mindtrace_owner;
DROP TABLE mindtrace.journal_entries;
DROP TABLE mindtrace.ai_processing_consents;
DROP TABLE mindtrace.product_consents;
DROP TABLE mindtrace.auth_identities;
DROP TABLE mindtrace.accounts;
DROP FUNCTION mindtrace.guard_journal_write();
DROP FUNCTION mindtrace.guard_account_write();
DROP FUNCTION mindtrace.stamp_record_time();
DROP FUNCTION mindtrace.current_app_user_id();
DROP FUNCTION mindtrace.set_local_user(text);
DROP FUNCTION mindtrace.valid_event_tags(text[]);
DROP FUNCTION mindtrace.valid_time_zone(text);
DROP FUNCTION mindtrace.instant_to_timestamp(bigint, integer);
DROP DOMAIN mindtrace.nano_fraction;
DROP DOMAIN mindtrace.epoch_seconds;
DROP DOMAIN mindtrace.app_user_id;
ALTER DEFAULT PRIVILEGES IN SCHEMA mindtrace GRANT EXECUTE ON FUNCTIONS TO PUBLIC;
DROP SCHEMA mindtrace;
DELETE FROM mindtrace_meta.schema_migrations WHERE version = 1;
COMMIT;
