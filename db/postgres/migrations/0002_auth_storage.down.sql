-- Explicit local-development rollback only; no automatic production rollback.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
SELECT pg_catalog.pg_advisory_xact_lock(682104001);
DO $guard$
BEGIN
  IF current_database()<>'mindtrace_schema_test' OR inet_server_addr() IS NULL
    OR inet_server_addr() NOT IN (inet '127.0.0.1',inet '::1')
    OR current_setting('mindtrace.allow_auth_rollback',true) IS DISTINCT FROM 'yes'
    OR NOT (SELECT rolsuper FROM pg_roles WHERE rolname=current_user)
    OR (SELECT max(version) FROM mindtrace_meta.schema_migrations) IS DISTINCT FROM 2::bigint THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='AUTH_ROLLBACK_NOT_AUTHORIZED';
  END IF;
  IF EXISTS (SELECT FROM mindtrace_auth.sessions) OR EXISTS (SELECT FROM mindtrace_auth.session_credentials)
    OR EXISTS (SELECT FROM mindtrace_auth.verification_challenges) OR EXISTS (SELECT FROM mindtrace_auth.rate_limit_buckets) THEN
    RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='AUTH_ROLLBACK_REQUIRES_EMPTY_TABLES';
  END IF;
END;
$guard$;
DROP TRIGGER auth_account_revocation ON mindtrace.accounts;
DROP FUNCTION mindtrace_auth.lock_session(bytea) RESTRICT;
DROP FUNCTION mindtrace_auth.create_session(bytea,mindtrace.app_user_id,uuid,text,text,text,timestamptz,timestamptz,timestamptz) RESTRICT;
DROP FUNCTION mindtrace_auth.read_session(bytea) RESTRICT;
DROP FUNCTION mindtrace_auth.touch_session(bytea) RESTRICT;
DROP FUNCTION mindtrace_auth.revoke_session(bytea) RESTRICT;
DROP FUNCTION mindtrace_auth.account_revocation() RESTRICT;
DROP FUNCTION mindtrace_auth.store_credentials(bytea,uuid,bigint,bytea,bytea,bytea,text,bytea,timestamptz) RESTRICT;
DROP FUNCTION mindtrace_auth.claim_refresh(bytea,uuid) RESTRICT;
DROP FUNCTION mindtrace_auth.mark_refresh_uncertain(bytea,uuid) RESTRICT;
DROP FUNCTION mindtrace_auth.create_challenge(bytea,bytea,bytea,text,text,text,bytea,bytea,bytea,text,timestamptz) RESTRICT;
DROP FUNCTION mindtrace_auth.advance_challenge(bytea,bytea,bigint,text,text,uuid) RESTRICT;
DROP FUNCTION mindtrace_auth.consume_limit(bytea,text,integer,integer) RESTRICT;
DROP FUNCTION mindtrace_auth.challenge_payload(bytea,bytea,bigint,uuid,bytea,bytea,bytea,text) RESTRICT;
DROP FUNCTION mindtrace_auth.read_challenge(bytea,bytea) RESTRICT;
DROP FUNCTION mindtrace_auth.cleanup_expired() RESTRICT;
DROP TABLE mindtrace_auth.session_credentials;
DROP TABLE mindtrace_auth.sessions;
DROP TABLE mindtrace_auth.verification_challenges;
DROP TABLE mindtrace_auth.rate_limit_buckets;
DROP SCHEMA mindtrace_auth RESTRICT;
DROP POLICY auth_account_read ON mindtrace.accounts;
DROP POLICY auth_account_lock ON mindtrace.accounts;
REVOKE SELECT (app_user_id,status),UPDATE (status) ON mindtrace.accounts FROM mindtrace_auth_executor;
REVOKE USAGE ON SCHEMA mindtrace FROM mindtrace_auth_executor;
REVOKE USAGE ON TYPE mindtrace.app_user_id FROM mindtrace_auth_executor;
REVOKE USAGE ON SCHEMA mindtrace FROM mindtrace_auth_gateway;
REVOKE USAGE ON TYPE mindtrace.app_user_id FROM mindtrace_auth_gateway;
ALTER TABLE mindtrace.auth_identities DROP CONSTRAINT auth_identity_session_binding;
DELETE FROM mindtrace_meta.schema_migrations WHERE version=2;
-- NOLOGIN roles intentionally retained; reviewed external grants must not be dropped.
COMMIT;
