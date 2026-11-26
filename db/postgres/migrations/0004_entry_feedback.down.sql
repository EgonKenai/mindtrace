-- Destructive development rollback only; explicit reviewed checksum and empty DB.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
SELECT pg_catalog.pg_advisory_xact_lock(682104001);
DO $guard$
BEGIN
 IF current_database()<>'mindtrace_schema_test' OR inet_server_addr() IS DISTINCT FROM inet '127.0.0.1'
 OR inet_server_port()<>55432 OR current_setting('data_directory')<>'D:/MindTraceLocal/postgres16-test/data'
 OR current_setting('mindtrace.allow_feedback_rollback',true) IS DISTINCT FROM 'yes'
 OR NOT (SELECT rolsuper FROM pg_roles WHERE rolname=current_user)
 OR (SELECT max(version) FROM mindtrace_meta.schema_migrations) IS DISTINCT FROM 4::bigint
 OR NOT EXISTS(SELECT FROM mindtrace_meta.schema_migrations WHERE version=4 AND checksum=current_setting('mindtrace.feedback_rollback_checksum',true))
 OR EXISTS(SELECT FROM mindtrace.accounts) OR EXISTS(SELECT FROM mindtrace.auth_identities)
 OR EXISTS(SELECT FROM mindtrace.product_consents) OR EXISTS(SELECT FROM mindtrace.ai_processing_consents)
 OR EXISTS(SELECT FROM mindtrace.journal_entries) OR EXISTS(SELECT FROM mindtrace_feedback.entries)
 OR EXISTS(SELECT FROM mindtrace_auth.sessions) OR EXISTS(SELECT FROM mindtrace_auth.session_credentials)
 OR EXISTS(SELECT FROM mindtrace_auth.verification_challenges) OR EXISTS(SELECT FROM mindtrace_auth.rate_limit_buckets) THEN
 RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='FEEDBACK_ROLLBACK_REJECTED'; END IF;
END;
$guard$;
DROP TRIGGER feedback_consent_invalidation ON mindtrace.ai_processing_consents;
DROP FUNCTION mindtrace.invalidate_feedback_consent() RESTRICT;
DROP FUNCTION mindtrace_feedback.operation(text,text,bigint,uuid,jsonb,jsonb) RESTRICT;
DROP FUNCTION mindtrace_feedback.access_entry(text,bigint) RESTRICT;
DROP TABLE mindtrace_feedback.entries RESTRICT;
DROP SCHEMA mindtrace_feedback RESTRICT;
DROP POLICY feedback_accounts ON mindtrace.accounts;
DROP POLICY feedback_journals ON mindtrace.journal_entries;
DROP POLICY feedback_ai_consent ON mindtrace.ai_processing_consents;
DROP POLICY feedback_product_consent ON mindtrace.product_consents;
REVOKE ALL ON mindtrace.accounts,mindtrace.journal_entries,mindtrace.ai_processing_consents,mindtrace.product_consents FROM mindtrace_feedback_owner;
REVOKE UPDATE(status) ON mindtrace.accounts FROM mindtrace_feedback_owner;
REVOKE UPDATE(revision),REFERENCES(app_user_id,entry_id) ON mindtrace.journal_entries FROM mindtrace_feedback_owner;
REVOKE ALL ON FUNCTION mindtrace.current_app_user_id() FROM mindtrace_feedback_owner;
REVOKE ALL ON TYPE mindtrace.app_user_id FROM mindtrace_feedback_owner;
REVOKE ALL ON SCHEMA mindtrace FROM mindtrace_feedback_owner;
DROP ROLE mindtrace_feedback_owner;
DELETE FROM mindtrace_meta.schema_migrations WHERE version=4;
COMMIT;
