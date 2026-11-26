BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
SELECT pg_catalog.pg_advisory_xact_lock(682104001);
DO $guard$
BEGIN
 IF current_database()<>'mindtrace_schema_test' OR inet_server_addr() IS DISTINCT FROM inet '127.0.0.1'
 OR inet_server_port()<>55432 OR current_setting('mindtrace.allow_session_rollback',true) IS DISTINCT FROM 'yes'
 OR current_setting('data_directory')<>'D:/MindTraceLocal/postgres16-test/data'
 OR current_setting('server_version_num')::int<>160016
 OR NOT (SELECT rolsuper FROM pg_roles WHERE rolname=current_user)
 OR (SELECT max(version) FROM mindtrace_meta.schema_migrations) IS DISTINCT FROM 3::bigint
 OR (SELECT count(*) FROM mindtrace_meta.schema_migrations)<>3
 OR NOT EXISTS(SELECT FROM mindtrace_meta.schema_migrations WHERE version=1 AND checksum='18a7457cc71f15e7969806ade3053be8ba091c6f8cabf031ccde5af87cd5d87d')
 OR NOT EXISTS(SELECT FROM mindtrace_meta.schema_migrations WHERE version=2 AND checksum='16b7e889d45c4217f6c12185b35bb10ac5681fc3201ec91ce691bc69e5293693')
 OR NOT EXISTS(SELECT FROM mindtrace_meta.schema_migrations WHERE version=3 AND checksum='05a606421de6463e2ff6fa6c763a18bb0d1ed2e621ba9a687610c071b2d41efa')
 OR EXISTS(SELECT FROM mindtrace.accounts) OR EXISTS(SELECT FROM mindtrace.auth_identities)
 OR EXISTS(SELECT FROM mindtrace.product_consents) OR EXISTS(SELECT FROM mindtrace.ai_processing_consents)
 OR EXISTS(SELECT FROM mindtrace.journal_entries)
 OR EXISTS(SELECT FROM mindtrace_auth.sessions) OR EXISTS(SELECT FROM mindtrace_auth.session_credentials)
 OR EXISTS(SELECT FROM mindtrace_auth.verification_challenges) OR EXISTS(SELECT FROM mindtrace_auth.rate_limit_buckets) THEN
 RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='SESSION_ROLLBACK_NOT_AUTHORIZED'; END IF;
END;
$guard$;
DROP FUNCTION mindtrace_auth.read_bound_session(bytea,text,text) RESTRICT;
DROP FUNCTION mindtrace_auth.read_envelope(bytea,text,text) RESTRICT;
DROP FUNCTION mindtrace_auth.create_session_envelope(bytea,text,text,text,text,text,timestamptz,timestamptz,timestamptz,bytea,bytea,bytea,text,bytea,timestamptz) RESTRICT;
DROP FUNCTION mindtrace_auth.touch_bound_session(bytea,text,text) RESTRICT;
DROP FUNCTION mindtrace_auth.revoke_bound_session(bytea,text,text) RESTRICT;
DROP FUNCTION mindtrace_auth.revoke_sibling_sessions(bytea,text,text) RESTRICT;
DROP FUNCTION mindtrace_auth.claim_bound_refresh(bytea,text,text,uuid) RESTRICT;
DROP FUNCTION mindtrace_auth.complete_bound_refresh(bytea,text,text,uuid,bigint,bigint,bytea,bytea,bytea,text,bytea,timestamptz) RESTRICT;
DROP FUNCTION mindtrace_auth.rotate_envelope(bytea,text,text,bigint,bigint,bytea,bytea,bytea,text) RESTRICT;
DROP FUNCTION mindtrace_auth.session_projection(mindtrace_auth.sessions) RESTRICT;
DROP FUNCTION mindtrace_auth.bound_session(bytea,text,text,boolean) RESTRICT;
ALTER TABLE mindtrace_auth.session_credentials DROP COLUMN envelope_version,DROP COLUMN claimed_session_version,DROP COLUMN last_completed_operation;
DROP POLICY session_identity_read ON mindtrace.auth_identities;
REVOKE SELECT(identity_id,app_user_id,provider,issuer,subject) ON mindtrace.auth_identities FROM mindtrace_auth_executor;
-- Restore EXACTLY the 0002 grants, never grant raw table rights.
GRANT EXECUTE ON FUNCTION mindtrace_auth.create_session(bytea,mindtrace.app_user_id,uuid,text,text,text,timestamptz,timestamptz,timestamptz),
 mindtrace_auth.read_session(bytea),mindtrace_auth.touch_session(bytea),mindtrace_auth.revoke_session(bytea) TO mindtrace_auth_gateway;
GRANT EXECUTE ON FUNCTION mindtrace_auth.store_credentials(bytea,uuid,bigint,bytea,bytea,bytea,text,bytea,timestamptz),
 mindtrace_auth.claim_refresh(bytea,uuid),mindtrace_auth.mark_refresh_uncertain(bytea,uuid) TO mindtrace_auth_worker;
DELETE FROM mindtrace_meta.schema_migrations WHERE version=3;
COMMIT;
