-- Catalog/privilege smoke test only. No claim of concurrent lock or CRUD coverage.
BEGIN;
SET LOCAL statement_timeout='15s';
DO $test$
DECLARE n text; r text;
BEGIN
  IF current_database()<>'mindtrace_schema_test' OR inet_server_addr() IS DISTINCT FROM inet '127.0.0.1'
    OR inet_server_port()<>55432 THEN RAISE EXCEPTION 'LOCAL_TEST_ONLY'; END IF;
  FOREACH n IN ARRAY ARRAY['sessions','session_credentials','verification_challenges','rate_limit_buckets'] LOOP
    IF NOT EXISTS (SELECT FROM pg_class c JOIN pg_namespace s ON s.oid=c.relnamespace
      WHERE s.nspname='mindtrace_auth' AND c.relname=n AND c.relrowsecurity AND c.relforcerowsecurity) THEN
      RAISE EXCEPTION 'AUTH_RLS_MISSING'; END IF;
    FOREACH r IN ARRAY ARRAY['mindtrace_app','mindtrace_identity','mindtrace_auth_gateway','mindtrace_auth_worker'] LOOP
      IF has_table_privilege(r,'mindtrace_auth.'||n,'SELECT,INSERT,UPDATE,DELETE') THEN
        RAISE EXCEPTION 'AUTH_TABLE_PRIVILEGE_LEAK'; END IF;
    END LOOP;
  END LOOP;
  IF has_function_privilege('mindtrace_auth_gateway','mindtrace_auth.claim_refresh(bytea,uuid)','EXECUTE')
    OR has_function_privilege('mindtrace_app','mindtrace_auth.create_session(bytea,mindtrace.app_user_id,uuid,text,text,text,timestamptz,timestamptz,timestamptz)','EXECUTE') THEN
    RAISE EXCEPTION 'AUTH_FUNCTION_PRIVILEGE_LEAK'; END IF;
  IF EXISTS (SELECT FROM pg_proc p JOIN pg_namespace s ON s.oid=p.pronamespace
    JOIN pg_roles r ON r.oid=p.proowner WHERE s.nspname='mindtrace_auth'
    AND (NOT p.prosecdef OR r.rolname<>'mindtrace_auth_executor' OR r.rolbypassrls OR r.rolsuper
      OR p.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog'])) THEN
    RAISE EXCEPTION 'AUTH_UNSAFE_FUNCTION'; END IF;
END;
$test$;
SELECT 'AUTH_CATALOG_TESTS_PASSED';
ROLLBACK;
