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
    OR current_setting('mindtrace.allow_deletion_rollback', true) IS DISTINCT FROM 'yes'
    OR NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user)
    OR (SELECT max(version) FROM mindtrace_meta.schema_migrations) IS DISTINCT FROM 5::bigint
    OR NOT EXISTS (SELECT FROM mindtrace_meta.schema_migrations WHERE version = 5
      AND checksum = current_setting('mindtrace.deletion_rollback_checksum', true))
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
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'DELETION_ROLLBACK_REJECTED';
  END IF;
END;
$guard$;

SET LOCAL ROLE mindtrace_owner;
-- Restore 0001 guard_account_write() and accounts.status update privilege.
CREATE OR REPLACE FUNCTION mindtrace.guard_account_write()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog
AS $account$
DECLARE epoch numeric := extract(epoch FROM clock_timestamp());
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.app_user_id IS DISTINCT FROM OLD.app_user_id
       OR NEW.created_at_seconds IS DISTINCT FROM OLD.created_at_seconds
       OR NEW.created_at_nanoseconds IS DISTINCT FROM OLD.created_at_nanoseconds THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'IMMUTABLE_ACCOUNT_FIELD';
    END IF;
    IF OLD.status = 'deletion_requested' AND NEW.status <> OLD.status THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'ACCOUNT_REACTIVATION_FORBIDDEN';
    END IF;
  ELSE
    NEW.created_at_seconds := floor(epoch)::bigint;
    NEW.created_at_nanoseconds := ((epoch - floor(epoch)) * 1000000000)::integer;
  END IF;
  IF NEW.adult_confirmed_at_seconds IS NOT NULL THEN
    IF TG_OP = 'INSERT' OR NEW.adult_confirmed_at_seconds IS DISTINCT FROM OLD.adult_confirmed_at_seconds
      OR NEW.adult_confirmed_at_nanoseconds IS DISTINCT FROM OLD.adult_confirmed_at_nanoseconds THEN
      NEW.adult_confirmed_at_seconds := floor(epoch)::bigint;
      NEW.adult_confirmed_at_nanoseconds := ((epoch - floor(epoch)) * 1000000000)::integer;
    END IF;
  END IF;
  NEW.updated_at_seconds := floor(epoch)::bigint;
  NEW.updated_at_nanoseconds := ((epoch - floor(epoch)) * 1000000000)::integer;
  RETURN NEW;
END;
$account$;

GRANT UPDATE (status) ON mindtrace.accounts TO mindtrace_app;
RESET ROLE;

DROP FUNCTION mindtrace_deletion.requeue_for_audited_retry(uuid, bigint, text, boolean) RESTRICT;
DROP FUNCTION mindtrace_deletion.inspect_task_audit(uuid) RESTRICT;
DROP FUNCTION mindtrace_deletion.finalize_local_deletion(uuid, bigint, bigint, uuid) RESTRICT;
DROP FUNCTION mindtrace_deletion.mark_failed(uuid, bigint, bigint, uuid, text) RESTRICT;
DROP FUNCTION mindtrace_deletion.schedule_retry(uuid, bigint, bigint, uuid, timestamptz, text) RESTRICT;
DROP FUNCTION mindtrace_deletion.mark_reconciliation_required(uuid, bigint, bigint, uuid, text) RESTRICT;
DROP FUNCTION mindtrace_deletion.mark_upstream_dispatched(uuid, bigint, bigint, uuid) RESTRICT;
DROP FUNCTION mindtrace_deletion.claim_task(uuid, uuid, integer) RESTRICT;
DROP FUNCTION mindtrace_deletion.list_due_candidates(integer) RESTRICT;
DROP FUNCTION mindtrace_deletion.get_account_deletion_status(mindtrace.app_user_id) RESTRICT;
DROP FUNCTION mindtrace_deletion.cancel_deletion(mindtrace.app_user_id, uuid) RESTRICT;
DROP FUNCTION mindtrace_deletion.request_deletion(mindtrace.app_user_id) RESTRICT;
DROP TABLE mindtrace_deletion.tasks RESTRICT;
DROP SCHEMA mindtrace_deletion RESTRICT;

DROP POLICY deletion_feedback_select ON mindtrace_feedback.entries;
DROP POLICY deletion_feedback_update ON mindtrace_feedback.entries;
DROP POLICY deletion_feedback_delete ON mindtrace_feedback.entries;
REVOKE ALL ON mindtrace_feedback.entries FROM mindtrace_deletion_owner;
REVOKE ALL ON SCHEMA mindtrace_feedback FROM mindtrace_deletion_owner;

DROP POLICY deletion_credentials_select ON mindtrace_auth.session_credentials;
DROP POLICY deletion_credentials_delete ON mindtrace_auth.session_credentials;
DROP POLICY deletion_sessions_select ON mindtrace_auth.sessions;
DROP POLICY deletion_sessions_update ON mindtrace_auth.sessions;
DROP POLICY deletion_sessions_delete ON mindtrace_auth.sessions;
REVOKE ALL ON mindtrace_auth.sessions, mindtrace_auth.session_credentials FROM mindtrace_deletion_owner;
REVOKE ALL ON SCHEMA mindtrace_auth FROM mindtrace_deletion_owner;

DROP POLICY deletion_journals_select ON mindtrace.journal_entries;
DROP POLICY deletion_journals_delete ON mindtrace.journal_entries;
DROP POLICY deletion_ai_consents_select ON mindtrace.ai_processing_consents;
DROP POLICY deletion_ai_consents_delete ON mindtrace.ai_processing_consents;
DROP POLICY deletion_product_consents_select ON mindtrace.product_consents;
DROP POLICY deletion_product_consents_delete ON mindtrace.product_consents;
DROP POLICY deletion_identities_select ON mindtrace.auth_identities;
DROP POLICY deletion_identities_delete ON mindtrace.auth_identities;
DROP POLICY deletion_accounts_select ON mindtrace.accounts;
DROP POLICY deletion_accounts_update ON mindtrace.accounts;
DROP POLICY deletion_accounts_delete ON mindtrace.accounts;
REVOKE ALL ON mindtrace.accounts, mindtrace.auth_identities, mindtrace.product_consents,
  mindtrace.ai_processing_consents, mindtrace.journal_entries FROM mindtrace_deletion_owner;
REVOKE ALL ON FUNCTION mindtrace.instant_to_timestamp(bigint, integer), mindtrace.valid_time_zone(text) FROM mindtrace_deletion_owner;
REVOKE ALL ON TYPE mindtrace.app_user_id FROM mindtrace_deletion_owner;
REVOKE ALL ON SCHEMA mindtrace FROM mindtrace_deletion_owner;

DROP ROLE mindtrace_deletion_operator;
DROP ROLE mindtrace_deletion_worker;
DROP ROLE mindtrace_deletion_owner;

DELETE FROM mindtrace_meta.schema_migrations WHERE version = 5;
COMMIT;
