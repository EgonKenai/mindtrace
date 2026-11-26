-- psql only, existing disposable local database; never run against a production URL.
\set ON_ERROR_STOP on
DO $local$
BEGIN
  IF current_database() <> 'mindtrace_schema_test' OR inet_server_addr() IS NULL
     OR inet_server_addr() NOT IN (inet '127.0.0.1', inet '::1') THEN
    RAISE EXCEPTION 'LOCAL_TEST_DATABASE_REQUIRED';
  END IF;
END;
$local$;
CREATE FUNCTION pg_temp.assert_true(value boolean) RETURNS void LANGUAGE plpgsql AS $assert$
BEGIN IF value IS DISTINCT FROM true THEN RAISE EXCEPTION 'SCHEMA_ASSERTION_FAILED'; END IF; END;
$assert$;
CREATE FUNCTION pg_temp.expect_error(command text, expected_state text) RETURNS void LANGUAGE plpgsql AS $error$
BEGIN
  BEGIN
    EXECUTE command;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE = expected_state THEN RETURN; END IF;
    RAISE EXCEPTION 'UNEXPECTED_SQLSTATE';
  END;
  RAISE EXCEPTION 'EXPECTED_ERROR_NOT_OBSERVED';
END;
$error$;

-- case: catalog ownership, roles, RLS, grants and migration version
SELECT pg_temp.assert_true((SELECT count(*) = 5 FROM pg_class c JOIN pg_namespace n ON c.relnamespace = n.oid
  WHERE n.nspname = 'mindtrace' AND c.relkind = 'r' AND c.relrowsecurity AND c.relforcerowsecurity
    AND c.relowner = (SELECT oid FROM pg_roles WHERE rolname = 'mindtrace_owner')));
SELECT pg_temp.assert_true((SELECT count(*) = 3 FROM pg_roles
  WHERE rolname IN ('mindtrace_owner','mindtrace_app','mindtrace_identity') AND NOT rolcanlogin
    AND NOT rolsuper AND NOT rolbypassrls AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication));
SELECT pg_temp.assert_true(NOT pg_has_role('mindtrace_app', 'mindtrace_owner', 'MEMBER'));
SELECT pg_temp.assert_true(NOT pg_has_role('mindtrace_app', 'mindtrace_identity', 'MEMBER'));
SELECT pg_temp.assert_true(NOT has_schema_privilege('mindtrace_app', 'mindtrace', 'CREATE'));
SELECT pg_temp.assert_true(NOT has_table_privilege('mindtrace_app', 'mindtrace.journal_entries', 'TRUNCATE'));
SELECT pg_temp.assert_true(NOT has_column_privilege('mindtrace_app', 'mindtrace.journal_entries', 'revision', 'UPDATE'));
SELECT pg_temp.assert_true(NOT has_table_privilege('mindtrace_app', 'mindtrace.auth_identities', 'INSERT'));
SELECT pg_temp.assert_true(NOT has_table_privilege('mindtrace_identity', 'mindtrace.journal_entries', 'SELECT'));
SELECT pg_temp.assert_true((SELECT count(*) = 1 FROM mindtrace_meta.schema_migrations WHERE version = 1));

-- case: trusted provisioning, no email linking, namespace uniqueness and atomic rollback
BEGIN;
SET LOCAL ROLE mindtrace_identity;
INSERT INTO mindtrace.accounts(app_user_id, locale, time_zone) VALUES
  ('fictional-schema-a','zh-CN','Asia/Shanghai'), ('fictional-schema-b','en','UTC');
INSERT INTO mindtrace.auth_identities(app_user_id, provider, issuer, subject) VALUES
  ('fictional-schema-a','firebase','fictional-project','same-subject'),
  ('fictional-schema-b','cloudbase','fictional-environment','same-subject');
SELECT pg_temp.expect_error($sql$INSERT INTO mindtrace.auth_identities(app_user_id,provider,issuer,subject)
  VALUES ('fictional-schema-b','firebase','fictional-project','same-subject')$sql$, '23505');
COMMIT;
BEGIN;
SET LOCAL ROLE mindtrace_identity;
INSERT INTO mindtrace.accounts(app_user_id,locale,time_zone) VALUES ('fictional-rolled-back','en','UTC');
ROLLBACK;
SELECT pg_temp.assert_true(NOT EXISTS (SELECT FROM mindtrace.accounts WHERE app_user_id = 'fictional-rolled-back'));

-- case: default deny without context, cross-user reads/writes and composite primary keys
BEGIN;
SET LOCAL ROLE mindtrace_app;
SELECT pg_temp.assert_true(mindtrace.current_app_user_id() IS NULL);
SELECT pg_temp.assert_true((SELECT count(*) = 0 FROM mindtrace.accounts));
SELECT mindtrace.set_local_user('fictional-schema-a');
SELECT pg_temp.assert_true((SELECT count(*) = 1 FROM mindtrace.accounts));
SELECT pg_temp.expect_error($sql$INSERT INTO mindtrace.accounts(app_user_id,locale,time_zone)
  VALUES ('fictional-owner-forgery','en','UTC')$sql$, '42501');
SELECT pg_temp.expect_error($sql$UPDATE mindtrace.accounts SET app_user_id='fictional-schema-b'$sql$, '42501');
INSERT INTO mindtrace.journal_entries(app_user_id,entry_id,mood,stress,energy,sleep_hours,sleep_quality,
  event_tags,note,occurred_at_seconds,occurred_at_nanoseconds,local_date,time_zone)
  VALUES ('fictional-schema-a','same-entry',1,10,5,6.123456,7,ARRAY['study','sleep'],repeat(chr(128512),5000),
    1782259200,123456789,'2026-06-24','Asia/Shanghai');
SELECT pg_temp.assert_true((SELECT revision=1 AND char_length(note)=5000
  AND occurred_at_nanoseconds=123456789 AND sleep_hours=6.123456 FROM mindtrace.journal_entries));
SELECT pg_temp.assert_true((SELECT extract(microseconds FROM occurred_at)::integer % 1000000 = 123456 FROM mindtrace.journal_entries));
SELECT pg_temp.assert_true((SELECT mood=1 AND stress=10 FROM mindtrace.journal_entries));
UPDATE mindtrace.journal_entries SET mood=6 WHERE entry_id='same-entry';
SELECT pg_temp.assert_true((SELECT revision=2 FROM mindtrace.journal_entries));
SELECT pg_temp.expect_error($sql$UPDATE mindtrace.journal_entries SET revision=100$sql$, '42501');
SELECT pg_temp.expect_error($sql$UPDATE mindtrace.journal_entries SET created_at_seconds=0$sql$, '42501');
SELECT pg_temp.expect_error($sql$UPDATE mindtrace.journal_entries SET app_user_id='fictional-schema-b'$sql$, '42501');
WITH x AS (UPDATE mindtrace.journal_entries SET note='fictional'
  WHERE app_user_id='fictional-schema-b' RETURNING 1) SELECT pg_temp.assert_true(count(*)=0) FROM x;
COMMIT;
BEGIN;
SET LOCAL ROLE mindtrace_app;
SELECT mindtrace.set_local_user('fictional-schema-b');
SELECT pg_temp.assert_true((SELECT count(*)=0 FROM mindtrace.journal_entries));
INSERT INTO mindtrace.journal_entries(app_user_id,entry_id,mood,stress,energy,sleep_hours,sleep_quality,
  event_tags,note,occurred_at_seconds,occurred_at_nanoseconds,local_date,time_zone)
  VALUES ('fictional-schema-b','same-entry',5,5,5,0,5,ARRAY['other'],'fictional',1782259200,0,'2026-06-24','UTC');
SELECT pg_temp.assert_true((SELECT count(*)=1 FROM mindtrace.journal_entries));
WITH x AS (DELETE FROM mindtrace.journal_entries
  WHERE app_user_id='fictional-schema-a' RETURNING 1) SELECT pg_temp.assert_true(count(*)=0) FROM x;
COMMIT;

-- case: numeric boundaries, fractional scores, non-finite values, tags and Unicode
BEGIN;
SET LOCAL ROLE mindtrace_app;
SELECT mindtrace.set_local_user('fictional-schema-a');
SELECT pg_temp.expect_error('UPDATE mindtrace.journal_entries SET mood=0', '23514');
SELECT pg_temp.expect_error('UPDATE mindtrace.journal_entries SET stress=11', '23514');
SELECT pg_temp.expect_error('UPDATE mindtrace.journal_entries SET energy=5.5', '23514');
SELECT pg_temp.expect_error('UPDATE mindtrace.journal_entries SET sleep_quality=5.5', '23514');
SELECT pg_temp.expect_error('UPDATE mindtrace.journal_entries SET sleep_hours=-0.1', '23514');
SELECT pg_temp.expect_error('UPDATE mindtrace.journal_entries SET sleep_hours=24.1', '23514');
SELECT pg_temp.expect_error($sql$UPDATE mindtrace.journal_entries SET sleep_hours='NaN'::numeric$sql$, '23514');
SELECT pg_temp.expect_error($sql$UPDATE mindtrace.journal_entries SET sleep_hours='Infinity'::numeric$sql$, '23514');
UPDATE mindtrace.journal_entries SET sleep_hours=24;
SELECT pg_temp.expect_error('UPDATE mindtrace.journal_entries SET event_tags=ARRAY[]::text[]', '23514');
SELECT pg_temp.expect_error($sql$UPDATE mindtrace.journal_entries SET event_tags=ARRAY['sleep','sleep']$sql$, '23514');
SELECT pg_temp.expect_error($sql$UPDATE mindtrace.journal_entries SET event_tags=ARRAY['unknown']$sql$, '23514');
SELECT pg_temp.expect_error($sql$UPDATE mindtrace.journal_entries SET event_tags=ARRAY['work','study','sleep','family','finance','travel']$sql$, '23514');
SELECT pg_temp.expect_error($sql$UPDATE mindtrace.journal_entries SET event_tags=ARRAY['work',NULL]$sql$, '23514');
SELECT pg_temp.expect_error($sql$UPDATE mindtrace.journal_entries SET event_tags=ARRAY[['work','study']]$sql$, '23514');
SELECT pg_temp.expect_error('UPDATE mindtrace.journal_entries SET note=repeat(chr(128512),5001)', '23514');
SELECT pg_temp.expect_error('UPDATE mindtrace.journal_entries SET occurred_at_nanoseconds=1000000000', '23514');
SELECT pg_temp.expect_error($sql$UPDATE mindtrace.journal_entries SET time_zone='Invalid/Zone'$sql$, '23514');
SELECT pg_temp.expect_error($sql$UPDATE mindtrace.journal_entries SET local_date='2026-02-29'$sql$, '22008');
SELECT pg_temp.expect_error($sql$UPDATE mindtrace.journal_entries SET local_date='2026-06-25'$sql$, '23514');
COMMIT;

-- case: multiple records per day and precise keyset ordering
BEGIN;
SET LOCAL ROLE mindtrace_app;
SELECT mindtrace.set_local_user('fictional-schema-a');
INSERT INTO mindtrace.journal_entries(app_user_id,entry_id,mood,stress,energy,sleep_hours,sleep_quality,
  event_tags,note,occurred_at_seconds,occurred_at_nanoseconds,local_date,time_zone) VALUES
  ('fictional-schema-a','nano-later',5,5,5,6.5,5,ARRAY['sleep'],'fictional',1782259200,123456790,'2026-06-24','Asia/Shanghai');
SELECT pg_temp.assert_true((SELECT count(*)=2 FROM mindtrace.journal_entries WHERE local_date='2026-06-24'));
SELECT pg_temp.assert_true((SELECT entry_id='nano-later' FROM mindtrace.journal_entries ORDER BY
  occurred_at_seconds DESC,occurred_at_nanoseconds DESC,created_at_seconds DESC,created_at_nanoseconds DESC,entry_id DESC LIMIT 1));
SELECT pg_temp.assert_true((SELECT count(*)=1 FROM mindtrace.journal_entries WHERE
  (occurred_at_seconds,occurred_at_nanoseconds,created_at_seconds,created_at_nanoseconds,entry_id) <
  (SELECT occurred_at_seconds,occurred_at_nanoseconds,created_at_seconds,created_at_nanoseconds,entry_id
   FROM mindtrace.journal_entries WHERE entry_id='nano-later')));
COMMIT;

-- case: independent AI refusal and no account reactivation
BEGIN;
SET LOCAL ROLE mindtrace_app;
SELECT mindtrace.set_local_user('fictional-schema-a');
UPDATE mindtrace.accounts SET adult_confirmed_at_seconds=0,adult_confirmed_at_nanoseconds=0;
INSERT INTO mindtrace.product_consents(app_user_id,consent_id,privacy_accepted,privacy_version,
  product_boundary_accepted,product_boundary_version,locale)
  VALUES ('fictional-schema-a','fictional-current-product',true,'fictional-privacy',true,'fictional-boundary','zh-CN');
INSERT INTO mindtrace.ai_processing_consents(app_user_id,consent_id,accepted,ai_processing_version,locale)
  VALUES ('fictional-schema-a','fictional-ai',false,'fictional-ai-version','zh-CN');
SELECT pg_temp.assert_true((SELECT accepted=false FROM mindtrace.ai_processing_consents));
SELECT pg_temp.assert_true((SELECT count(*)=2 FROM mindtrace.journal_entries));
UPDATE mindtrace.accounts SET status='deletion_requested';
SELECT pg_temp.expect_error($sql$UPDATE mindtrace.accounts SET status='active'$sql$, '23514');
COMMIT;

-- case: same physical connection reuse, commit/rollback reset and stale session GUC rejection
BEGIN;
SET LOCAL ROLE mindtrace_app;
SELECT pg_temp.assert_true(mindtrace.current_app_user_id() IS NULL);
SELECT mindtrace.set_local_user('fictional-schema-b');
ROLLBACK;
BEGIN;
SET LOCAL ROLE mindtrace_app;
SELECT pg_temp.assert_true((SELECT count(*)=0 FROM mindtrace.journal_entries));
-- Deliberately simulate a buggy session-level setter. The next transaction must reject it.
SELECT set_config('mindtrace.app_user_id','fictional-schema-a',false);
SELECT set_config('mindtrace.context_txid',pg_current_xact_id()::text,false);
COMMIT;
BEGIN;
SET LOCAL ROLE mindtrace_app;
SELECT pg_temp.assert_true(mindtrace.current_app_user_id() IS NULL);
SELECT pg_temp.assert_true((SELECT count(*)=0 FROM mindtrace.journal_entries));
SELECT mindtrace.set_local_user('fictional-schema-b');
SELECT pg_temp.assert_true((SELECT count(*)=1 FROM mindtrace.journal_entries));
COMMIT;
RESET mindtrace.app_user_id;
RESET mindtrace.context_txid;

-- case: future dependent tables must use composite owner+entry foreign keys
-- PostgreSQL does not allow a TEMP table to reference a permanent table.
-- This isolated test schema is dropped below and is not a production business table.
CREATE SCHEMA mindtrace_test;
CREATE TABLE mindtrace_test.journal_dependents_fixture (
  app_user_id mindtrace.app_user_id NOT NULL,
  entry_id text COLLATE "C" NOT NULL,
  FOREIGN KEY (app_user_id,entry_id) REFERENCES mindtrace.journal_entries(app_user_id,entry_id) ON DELETE CASCADE
);
INSERT INTO mindtrace_test.journal_dependents_fixture VALUES ('fictional-schema-a','same-entry');
SELECT pg_temp.expect_error($sql$INSERT INTO mindtrace_test.journal_dependents_fixture VALUES ('fictional-schema-b','nano-later')$sql$, '23503');
DELETE FROM mindtrace.accounts WHERE app_user_id IN ('fictional-schema-a','fictional-schema-b');
SELECT pg_temp.assert_true((SELECT count(*)=0 FROM mindtrace_test.journal_dependents_fixture));
SELECT pg_temp.assert_true((SELECT count(*)=0 FROM mindtrace.auth_identities));
SELECT pg_temp.assert_true((SELECT count(*)=0 FROM mindtrace.product_consents));
SELECT pg_temp.assert_true((SELECT count(*)=0 FROM mindtrace.ai_processing_consents));
SELECT pg_temp.assert_true((SELECT count(*)=0 FROM mindtrace.journal_entries));
DROP TABLE mindtrace_test.journal_dependents_fixture;
DROP SCHEMA mindtrace_test;
\echo SCHEMA_TESTS_PASSED
