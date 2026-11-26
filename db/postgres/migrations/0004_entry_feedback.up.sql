-- Explicit administrator psql only; migration_sha256 must name this exact file.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
SELECT pg_catalog.pg_advisory_xact_lock(682104001);
DO $guard$
BEGIN
 IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname=current_user)
 OR (SELECT max(version) FROM mindtrace_meta.schema_migrations) IS DISTINCT FROM 3::bigint
 OR NOT EXISTS(SELECT FROM mindtrace_meta.schema_migrations WHERE version=3 AND checksum='05a606421de6463e2ff6fa6c763a18bb0d1ed2e621ba9a687610c071b2d41efa')
 OR EXISTS(SELECT FROM pg_roles WHERE rolname='mindtrace_feedback_owner') THEN
 RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='FEEDBACK_MIGRATION_REJECTED'; END IF;
END;
$guard$;
CREATE ROLE mindtrace_feedback_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE SCHEMA mindtrace_feedback AUTHORIZATION mindtrace_feedback_owner;
REVOKE ALL ON SCHEMA mindtrace_feedback FROM PUBLIC;
SET LOCAL ROLE mindtrace_owner;
GRANT USAGE ON SCHEMA mindtrace TO mindtrace_feedback_owner;
GRANT USAGE ON TYPE mindtrace.app_user_id TO mindtrace_feedback_owner;
GRANT EXECUTE ON FUNCTION mindtrace.current_app_user_id() TO mindtrace_feedback_owner;
-- UPDATE privilege is required for row locking, not exposed to any login role.
GRANT SELECT ON mindtrace.accounts,mindtrace.journal_entries,mindtrace.ai_processing_consents,mindtrace.product_consents TO mindtrace_feedback_owner;
GRANT UPDATE(status) ON mindtrace.accounts TO mindtrace_feedback_owner;
GRANT UPDATE(revision) ON mindtrace.journal_entries TO mindtrace_feedback_owner;
GRANT REFERENCES(app_user_id,entry_id) ON mindtrace.journal_entries TO mindtrace_feedback_owner;
CREATE POLICY feedback_accounts ON mindtrace.accounts TO mindtrace_feedback_owner USING(app_user_id=mindtrace.current_app_user_id()) WITH CHECK(app_user_id=mindtrace.current_app_user_id());
CREATE POLICY feedback_journals ON mindtrace.journal_entries TO mindtrace_feedback_owner USING(app_user_id=mindtrace.current_app_user_id()) WITH CHECK(app_user_id=mindtrace.current_app_user_id());
CREATE POLICY feedback_ai_consent ON mindtrace.ai_processing_consents FOR SELECT TO mindtrace_feedback_owner USING(app_user_id=mindtrace.current_app_user_id());
CREATE POLICY feedback_product_consent ON mindtrace.product_consents FOR SELECT TO mindtrace_feedback_owner USING(app_user_id=mindtrace.current_app_user_id());
RESET ROLE;
SET LOCAL ROLE mindtrace_feedback_owner;
CREATE TABLE mindtrace_feedback.entries (
 app_user_id mindtrace.app_user_id NOT NULL,
 entry_id text NOT NULL,
 revision bigint NOT NULL CHECK(revision>0 AND revision<=9007199254740991),
 operation_id uuid NOT NULL UNIQUE,
 state text NOT NULL CHECK(state IN ('claimed','dispatched','succeeded','failed','uncertain')),
 result jsonb,
 metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK(jsonb_typeof(metadata)='object'),
 created_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 updated_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(app_user_id,entry_id,revision),
 FOREIGN KEY(app_user_id,entry_id) REFERENCES mindtrace.journal_entries(app_user_id,entry_id) ON DELETE CASCADE,
 CHECK((state='succeeded')=(result IS NOT NULL)),
 CHECK(result IS NULL OR (jsonb_typeof(result)='object' AND octet_length(result::text)<=16000))
);
ALTER TABLE mindtrace_feedback.entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE mindtrace_feedback.entries FORCE ROW LEVEL SECURITY;
CREATE POLICY feedback_owner ON mindtrace_feedback.entries TO mindtrace_feedback_owner
 USING(app_user_id=mindtrace.current_app_user_id()) WITH CHECK(app_user_id=mindtrace.current_app_user_id());
CREATE FUNCTION mindtrace_feedback.access_entry(e text,r bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $f$
DECLARE u text:=mindtrace.current_app_user_id();
BEGIN
 IF u IS NULL OR e IS NULL OR char_length(e) NOT BETWEEN 1 AND 128 OR r IS NULL OR r<=0 THEN
 RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='FEEDBACK_REJECTED'; END IF;
 PERFORM 1 FROM mindtrace.accounts WHERE app_user_id=u AND status='active' AND adult_confirmed_at_seconds IS NOT NULL FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='FEEDBACK_REJECTED'; END IF;
 PERFORM 1 FROM mindtrace.journal_entries WHERE app_user_id=u AND entry_id=e AND revision=r FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='FEEDBACK_REJECTED'; END IF;
 IF NOT EXISTS(SELECT FROM mindtrace.product_consents WHERE app_user_id=u AND consent_id='2026-06-22-v1' AND privacy_accepted AND product_boundary_accepted)
 OR NOT EXISTS(SELECT FROM mindtrace.ai_processing_consents WHERE app_user_id=u AND consent_id='ai-processing-2026-06-25-v2' AND accepted AND ai_processing_version='2026-06-25-v2') THEN
 RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='FEEDBACK_REJECTED'; END IF;
END;
$f$;
CREATE FUNCTION mindtrace_feedback.operation(a text,e text,r bigint,o uuid,p jsonb,m jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $f$
DECLARE u text:=mindtrace.current_app_user_id(); f mindtrace_feedback.entries;
BEGIN
 IF a IS NULL OR a NOT IN ('read','claim','dispatch','complete','fail','uncertain') OR o IS NULL THEN
 RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='FEEDBACK_INVALID'; END IF;
 PERFORM mindtrace_feedback.access_entry(e,r);
 IF a='claim' THEN
 INSERT INTO mindtrace_feedback.entries(app_user_id,entry_id,revision,operation_id,state)
 VALUES(u,e,r,o,'claimed') ON CONFLICT(app_user_id,entry_id,revision) DO NOTHING;
 END IF;
 SELECT * INTO f FROM mindtrace_feedback.entries WHERE app_user_id=u AND entry_id=e AND revision=r FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('state','absent'); END IF;
 IF a<>'read' AND a<>'claim' AND f.operation_id=o THEN
 IF a='dispatch' AND f.state='claimed' THEN f.state:='dispatched';
 ELSIF a='complete' AND f.state='dispatched' THEN
 IF p IS NULL OR jsonb_typeof(p)<>'object' OR m IS NULL OR jsonb_typeof(m)<>'object' THEN
 RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='FEEDBACK_INVALID'; END IF;
 f.state:='succeeded'; f.result:=p; f.metadata:=m;
 ELSIF a='fail' AND f.state IN ('claimed','dispatched') THEN f.state:='failed';
 ELSIF a='uncertain' AND f.state IN ('claimed','dispatched') THEN f.state:='uncertain';
 END IF;
 UPDATE mindtrace_feedback.entries SET state=f.state,result=f.result,metadata=f.metadata,updated_at=clock_timestamp()
 WHERE app_user_id=u AND entry_id=e AND revision=r;
 END IF;
 RETURN jsonb_build_object('state',f.state,'owned',f.operation_id=o,'result',f.result);
END;
$f$;
REVOKE ALL ON ALL TABLES IN SCHEMA mindtrace_feedback FROM PUBLIC,mindtrace_app,mindtrace_identity;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA mindtrace_feedback FROM PUBLIC;
GRANT USAGE ON SCHEMA mindtrace_feedback TO mindtrace_app;
GRANT EXECUTE ON FUNCTION mindtrace_feedback.operation(text,text,bigint,uuid,jsonb,jsonb) TO mindtrace_app;
-- A consent decision has already acquired the account lock in existing repositories.
-- Invalidate all in-flight generations, including revoke/regrant ABA transitions.
-- These objects belong to mindtrace_feedback_owner, which alone grants access.
GRANT USAGE ON SCHEMA mindtrace_feedback TO mindtrace_owner;
GRANT UPDATE(state),SELECT(app_user_id,state) ON mindtrace_feedback.entries TO mindtrace_owner;
CREATE POLICY consent_invalidation ON mindtrace_feedback.entries TO mindtrace_owner
 USING(app_user_id=mindtrace.current_app_user_id()) WITH CHECK(app_user_id=mindtrace.current_app_user_id());
RESET ROLE;
SET LOCAL ROLE mindtrace_owner;
CREATE FUNCTION mindtrace.invalidate_feedback_consent() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $f$
BEGIN
 UPDATE mindtrace_feedback.entries SET state='uncertain'
 WHERE app_user_id=NEW.app_user_id AND state IN ('claimed','dispatched');
 RETURN NEW;
END;
$f$;
REVOKE ALL ON FUNCTION mindtrace.invalidate_feedback_consent() FROM PUBLIC;
CREATE TRIGGER feedback_consent_invalidation AFTER INSERT OR UPDATE ON mindtrace.ai_processing_consents
 FOR EACH ROW EXECUTE FUNCTION mindtrace.invalidate_feedback_consent();
INSERT INTO mindtrace_meta.schema_migrations(version,name,checksum) VALUES(4,'0004_entry_feedback',:'migration_sha256');
COMMIT;
