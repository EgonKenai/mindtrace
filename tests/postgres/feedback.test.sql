-- psql only; fixed local target, all fixtures are rolled back, no model calls.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='15s';
DO $guard$
BEGIN
 IF current_database()<>'mindtrace_schema_test' OR inet_server_addr() IS DISTINCT FROM inet '127.0.0.1'
 OR inet_server_port()<>55432 OR current_setting('data_directory')<>'D:/MindTraceLocal/postgres16-test/data'
 OR current_setting('server_version_num')::int<>160016
 OR NOT (SELECT rolsuper FROM pg_roles WHERE rolname=current_user)
 OR current_setting('mindtrace.allow_feedback_test',true) IS DISTINCT FROM 'yes'
 OR (SELECT count(*) FROM mindtrace_meta.schema_migrations)<>4
 OR NOT EXISTS(SELECT FROM mindtrace_meta.schema_migrations WHERE version=4 AND checksum=current_setting('mindtrace.feedback_test_checksum',true))
 OR EXISTS(SELECT FROM mindtrace.accounts) OR EXISTS(SELECT FROM mindtrace.auth_identities)
 OR EXISTS(SELECT FROM mindtrace.product_consents) OR EXISTS(SELECT FROM mindtrace.ai_processing_consents)
 OR EXISTS(SELECT FROM mindtrace.journal_entries) OR EXISTS(SELECT FROM mindtrace_feedback.entries)
 OR EXISTS(SELECT FROM mindtrace_auth.sessions) OR EXISTS(SELECT FROM mindtrace_auth.session_credentials)
 OR EXISTS(SELECT FROM mindtrace_auth.verification_challenges) OR EXISTS(SELECT FROM mindtrace_auth.rate_limit_buckets) THEN
 RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='FEEDBACK_TEST_GATES_REQUIRED'; END IF;
END;
$guard$;
INSERT INTO mindtrace.accounts(app_user_id,locale,time_zone,adult_confirmed_at_seconds,adult_confirmed_at_nanoseconds)
 VALUES('fictional-feedback-test','zh-CN','UTC',0,0);
INSERT INTO mindtrace.product_consents(app_user_id,consent_id,privacy_accepted,privacy_version,product_boundary_accepted,product_boundary_version,locale)
 VALUES('fictional-feedback-test','2026-06-22-v1',true,'2026-06-22-v1',true,'2026-06-22-v1','zh-CN');
INSERT INTO mindtrace.ai_processing_consents(app_user_id,consent_id,accepted,ai_processing_version,locale)
 VALUES('fictional-feedback-test','ai-processing-2026-06-25-v2',true,'2026-06-25-v2','zh-CN');
INSERT INTO mindtrace.journal_entries(app_user_id,entry_id,mood,stress,energy,sleep_hours,sleep_quality,event_tags,note,occurred_at_seconds,occurred_at_nanoseconds,local_date,time_zone)
 VALUES('fictional-feedback-test','entry',5,4,5,7,5,ARRAY['study'],'Fictional test.',0,0,'1970-01-01','UTC');
SET LOCAL SESSION AUTHORIZATION mindtrace_local_app_test;
SELECT mindtrace.set_local_user('fictional-feedback-test');
DO $test$
DECLARE first jsonb; second jsonb;
BEGIN
 IF has_table_privilege(current_user,'mindtrace_feedback.entries','UPDATE')
 OR has_table_privilege(current_user,'mindtrace_feedback.entries','SELECT')
 OR pg_has_role(current_user,'mindtrace_feedback_owner','MEMBER') THEN
 RAISE EXCEPTION 'FEEDBACK_PRIVILEGE_FAILURE'; END IF;
 first:=mindtrace_feedback.operation('claim','entry',1,'00000000-0000-4000-8000-000000000001',NULL,NULL);
 second:=mindtrace_feedback.operation('claim','entry',1,'00000000-0000-4000-8000-000000000002',NULL,NULL);
 IF first->>'owned'<>'true' OR second->>'owned'<>'false' THEN RAISE EXCEPTION 'FEEDBACK_CLAIM_FAILURE'; END IF;
 PERFORM mindtrace_feedback.operation('dispatch','entry',1,'00000000-0000-4000-8000-000000000001',NULL,NULL);
 UPDATE mindtrace.ai_processing_consents SET accepted=false WHERE app_user_id='fictional-feedback-test';
 BEGIN
 PERFORM mindtrace_feedback.operation('complete','entry',1,'00000000-0000-4000-8000-000000000001','{}','{}');
 RAISE EXCEPTION 'FEEDBACK_WITHDRAWAL_NOT_DENIED';
 EXCEPTION WHEN insufficient_privilege THEN NULL;
 END;
 UPDATE mindtrace.ai_processing_consents SET accepted=true WHERE app_user_id='fictional-feedback-test';
 first:=mindtrace_feedback.operation('read','entry',1,'00000000-0000-4000-8000-000000000001',NULL,NULL);
 IF first->>'state'<>'uncertain' THEN RAISE EXCEPTION 'FEEDBACK_ABA_FAILURE'; END IF;
 DELETE FROM mindtrace.journal_entries WHERE app_user_id='fictional-feedback-test' AND entry_id='entry';
END;
$test$;
RESET SESSION AUTHORIZATION;
DO $cleanup$
BEGIN
 IF EXISTS(SELECT FROM mindtrace_feedback.entries) THEN RAISE EXCEPTION 'FEEDBACK_CASCADE_FAILURE'; END IF;
END;
$cleanup$;
ROLLBACK;
\echo FEEDBACK_SQL_SMOKE_PASSED
