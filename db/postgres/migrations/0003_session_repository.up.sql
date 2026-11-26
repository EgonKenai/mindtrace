-- Administrator psql, explicit migration_sha256 of this file. Never application startup.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
SELECT pg_catalog.pg_advisory_xact_lock(682104001);
DO $guard$
BEGIN
 IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname=current_user)
 OR (SELECT max(version) FROM mindtrace_meta.schema_migrations) IS DISTINCT FROM 2::bigint
 OR NOT EXISTS(SELECT FROM mindtrace_meta.schema_migrations WHERE version=1 AND checksum='18a7457cc71f15e7969806ade3053be8ba091c6f8cabf031ccde5af87cd5d87d')
 OR NOT EXISTS(SELECT FROM mindtrace_meta.schema_migrations WHERE version=2 AND checksum='16b7e889d45c4217f6c12185b35bb10ac5681fc3201ec91ce691bc69e5293693')
 OR EXISTS(SELECT FROM pg_roles WHERE rolname IN ('mindtrace_auth_executor','mindtrace_auth_gateway','mindtrace_auth_worker')
   AND (rolcanlogin OR rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication))
 OR EXISTS(SELECT FROM pg_auth_members WHERE roleid=(SELECT oid FROM pg_roles WHERE rolname='mindtrace_auth_executor')
   OR member=(SELECT oid FROM pg_roles WHERE rolname='mindtrace_auth_executor'))
 OR EXISTS(SELECT FROM mindtrace_auth.sessions) OR EXISTS(SELECT FROM mindtrace_auth.session_credentials)
 OR EXISTS(SELECT FROM mindtrace_auth.verification_challenges) OR EXISTS(SELECT FROM mindtrace_auth.rate_limit_buckets) THEN
 RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='SESSION_MIGRATION_PRECONDITION_FAILED'; END IF;
END;
$guard$;
SET LOCAL ROLE mindtrace_owner;
ALTER TABLE mindtrace_auth.session_credentials
 ADD COLUMN envelope_version bigint NOT NULL DEFAULT 1 CHECK (envelope_version>0),
 ADD COLUMN claimed_session_version bigint CHECK (claimed_session_version>0),
 ADD COLUMN last_completed_operation uuid UNIQUE;
CREATE POLICY session_identity_read ON mindtrace.auth_identities FOR SELECT TO mindtrace_auth_executor USING(true);
GRANT SELECT(identity_id,app_user_id,provider,issuer,subject) ON mindtrace.auth_identities TO mindtrace_auth_executor;

CREATE FUNCTION mindtrace_auth.bound_session(h bytea,e text,c text,require_active boolean)
RETURNS mindtrace_auth.sessions LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $f$
DECLARE s mindtrace_auth.sessions;
BEGIN
 IF h IS NULL OR octet_length(h)<>32 OR e IS NULL OR c IS NULL THEN
  RAISE EXCEPTION USING ERRCODE='28000',MESSAGE='SESSION_REJECTED'; END IF;
 SELECT * INTO s FROM mindtrace_auth.sessions WHERE handle_hash=h AND environment_id=e AND client_id=c;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='28000',MESSAGE='SESSION_REJECTED'; END IF;
 -- The immutable FK scope lookup takes no lock; all mutations then lock account first.
 PERFORM 1 FROM mindtrace.accounts WHERE app_user_id=s.app_user_id FOR UPDATE;
 SELECT * INTO s FROM mindtrace_auth.sessions WHERE handle_hash=h AND environment_id=e AND client_id=c FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='28000',MESSAGE='SESSION_REJECTED'; END IF;
 IF require_active THEN
  s:=mindtrace_auth.lock_session(h);
 END IF;
 RETURN s;
END;
$f$;
CREATE FUNCTION mindtrace_auth.session_projection(s mindtrace_auth.sessions) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $f$
DECLARE subject_value text;
BEGIN
 SELECT subject INTO subject_value FROM mindtrace.auth_identities WHERE identity_id=s.identity_id AND app_user_id=s.app_user_id;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='28000',MESSAGE='SESSION_REJECTED'; END IF;
 RETURN jsonb_build_object('sessionId',s.session_id,'identityId',s.identity_id,'appUserId',s.app_user_id,'subject',subject_value,
  'issuer',s.issuer,'environmentId',s.environment_id,'clientId',s.client_id,'version',s.version::text,
  'authenticatedAt',s.authenticated_at::text,'absoluteExpiresAt',s.absolute_expires_at::text,'idleExpiresAt',s.idle_expires_at::text);
END;
$f$;
CREATE FUNCTION mindtrace_auth.read_bound_session(h bytea,e text,c text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $f$
BEGIN RETURN mindtrace_auth.session_projection(mindtrace_auth.bound_session(h,e,c,true)); END;
$f$;
CREATE FUNCTION mindtrace_auth.read_envelope(h bytea,e text,c text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $f$
DECLARE s mindtrace_auth.sessions; cred mindtrace_auth.session_credentials;
BEGIN
 s:=mindtrace_auth.bound_session(h,e,c,true);
 SELECT * INTO cred FROM mindtrace_auth.session_credentials WHERE session_id=s.session_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='28000',MESSAGE='SESSION_REJECTED'; END IF;
 RETURN mindtrace_auth.session_projection(s) || jsonb_build_object(
  'ciphertext',encode(cred.ciphertext,'hex'),'nonce',encode(cred.nonce,'hex'),'tag',encode(cred.auth_tag,'hex'),
  'keyVersion',cred.key_version,'tokenFingerprint',encode(cred.token_fingerprint,'hex'),
  'accessExpiresAt',cred.access_expires_at::text,'generation',cred.generation::text,'envelopeVersion',cred.envelope_version::text,
  'refreshState',cred.refresh_state,'operationId',cred.operation_id,'lastCompletedOperation',cred.last_completed_operation);
END;
$f$;
CREATE FUNCTION mindtrace_auth.create_session_envelope(h bytea,u text,subject_value text,e text,r text,c text,
 a timestamptz,ab timestamptz,idle timestamptz,ct bytea,n bytea,t bytea,k text,f bytea,ex timestamptz) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $f$
DECLARE identity_value uuid;
BEGIN
 SELECT identity_id INTO identity_value FROM mindtrace.auth_identities WHERE app_user_id=u AND provider='cloudbase'
  AND issuer='cloudbase:'||r||':'||e AND subject=subject_value;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='28000',MESSAGE='SESSION_REJECTED'; END IF;
 PERFORM mindtrace_auth.create_session(h,u::mindtrace.app_user_id,identity_value,e,r,c,a,ab,idle);
 PERFORM mindtrace_auth.store_credentials(h,NULL,0,ct,n,t,k,f,ex);
 RETURN mindtrace_auth.read_bound_session(h,e,c);
END;
$f$;
CREATE FUNCTION mindtrace_auth.touch_bound_session(h bytea,e text,c text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $f$
BEGIN
 PERFORM mindtrace_auth.bound_session(h,e,c,true);
 PERFORM mindtrace_auth.touch_session(h);
 RETURN mindtrace_auth.read_bound_session(h,e,c);
END;
$f$;
CREATE FUNCTION mindtrace_auth.revoke_bound_session(h bytea,e text,c text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $f$
BEGIN
 PERFORM mindtrace_auth.bound_session(h,e,c,false);
 PERFORM mindtrace_auth.revoke_session(h);
END;
$f$;
CREATE FUNCTION mindtrace_auth.revoke_sibling_sessions(h bytea,e text,c text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $f$
DECLARE s mindtrace_auth.sessions;
BEGIN
 s:=mindtrace_auth.bound_session(h,e,c,true);
 UPDATE mindtrace_auth.sessions SET revoked_at=coalesce(revoked_at,clock_timestamp()),version=version+1 WHERE app_user_id=s.app_user_id;
 DELETE FROM mindtrace_auth.session_credentials WHERE session_id IN (SELECT session_id FROM mindtrace_auth.sessions WHERE app_user_id=s.app_user_id);
END;
$f$;
CREATE FUNCTION mindtrace_auth.claim_bound_refresh(h bytea,e text,c text,op uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $f$
DECLARE s mindtrace_auth.sessions; cred mindtrace_auth.session_credentials;
BEGIN
 s:=mindtrace_auth.bound_session(h,e,c,true);
 SELECT * INTO cred FROM mindtrace_auth.session_credentials WHERE session_id=s.session_id FOR UPDATE;
 IF NOT FOUND OR cred.last_completed_operation=op THEN
  RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='REFRESH_CONFLICT'; END IF;
 PERFORM mindtrace_auth.claim_refresh(h,op);
 UPDATE mindtrace_auth.session_credentials SET claimed_session_version=s.version WHERE session_id=s.session_id;
 RETURN mindtrace_auth.read_envelope(h,e,c);
END;
$f$;
CREATE FUNCTION mindtrace_auth.complete_bound_refresh(h bytea,e text,c text,op uuid,g bigint,v bigint,
 ct bytea,n bytea,t bytea,k text,f bytea,ex timestamptz) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $f$
DECLARE s mindtrace_auth.sessions;
BEGIN
 s:=mindtrace_auth.bound_session(h,e,c,true);
 PERFORM 1 FROM mindtrace_auth.session_credentials WHERE session_id=s.session_id AND refresh_state='in_flight'
  AND operation_id=op AND generation=g AND envelope_version=v AND claimed_session_version=s.version FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='REFRESH_CONFLICT'; END IF;
 PERFORM mindtrace_auth.store_credentials(h,op,g,ct,n,t,k,f,ex);
 UPDATE mindtrace_auth.session_credentials SET envelope_version=envelope_version+1,claimed_session_version=NULL,
  last_completed_operation=op WHERE session_id=s.session_id;
 RETURN mindtrace_auth.read_envelope(h,e,c);
END;
$f$;
CREATE FUNCTION mindtrace_auth.rotate_envelope(h bytea,e text,c text,g bigint,v bigint,
 ct bytea,n bytea,t bytea,k text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $f$
DECLARE s mindtrace_auth.sessions;
BEGIN
 s:=mindtrace_auth.bound_session(h,e,c,true);
 UPDATE mindtrace_auth.session_credentials SET ciphertext=ct,nonce=n,auth_tag=t,key_version=k,envelope_version=envelope_version+1
  WHERE session_id=s.session_id AND generation=g AND envelope_version=v AND refresh_state='idle';
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='ENVELOPE_CONFLICT'; END IF;
END;
$f$;
REVOKE ALL ON FUNCTION mindtrace_auth.bound_session(bytea,text,text,boolean),mindtrace_auth.session_projection(mindtrace_auth.sessions),
 mindtrace_auth.read_bound_session(bytea,text,text),mindtrace_auth.read_envelope(bytea,text,text),
 mindtrace_auth.create_session_envelope(bytea,text,text,text,text,text,timestamptz,timestamptz,timestamptz,bytea,bytea,bytea,text,bytea,timestamptz),
 mindtrace_auth.touch_bound_session(bytea,text,text),mindtrace_auth.revoke_bound_session(bytea,text,text),
 mindtrace_auth.revoke_sibling_sessions(bytea,text,text),mindtrace_auth.claim_bound_refresh(bytea,text,text,uuid),
 mindtrace_auth.complete_bound_refresh(bytea,text,text,uuid,bigint,bigint,bytea,bytea,bytea,text,bytea,timestamptz),
 mindtrace_auth.rotate_envelope(bytea,text,text,bigint,bigint,bytea,bytea,bytea,text)
 FROM PUBLIC,mindtrace_app,mindtrace_identity,mindtrace_auth_gateway,mindtrace_auth_worker;
RESET ROLE;
GRANT CREATE ON SCHEMA mindtrace_auth TO mindtrace_auth_executor;
DO $owner$
DECLARE p record;
BEGIN
 FOR p IN SELECT oid::regprocedure AS signature FROM pg_proc WHERE pronamespace='mindtrace_auth'::regnamespace
 AND proname IN ('bound_session','session_projection','read_bound_session','read_envelope','create_session_envelope','touch_bound_session',
 'revoke_bound_session','revoke_sibling_sessions','claim_bound_refresh','complete_bound_refresh','rotate_envelope') LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO mindtrace_auth_executor',p.signature);
 END LOOP;
END;
$owner$;
REVOKE CREATE ON SCHEMA mindtrace_auth FROM mindtrace_auth_executor;
GRANT EXECUTE ON FUNCTION mindtrace_auth.read_bound_session(bytea,text,text),mindtrace_auth.touch_bound_session(bytea,text,text),
 mindtrace_auth.revoke_bound_session(bytea,text,text),mindtrace_auth.revoke_sibling_sessions(bytea,text,text) TO mindtrace_auth_gateway;
GRANT EXECUTE ON FUNCTION mindtrace_auth.create_session_envelope(bytea,text,text,text,text,text,timestamptz,timestamptz,timestamptz,bytea,bytea,bytea,text,bytea,timestamptz),
 mindtrace_auth.read_envelope(bytea,text,text),mindtrace_auth.claim_bound_refresh(bytea,text,text,uuid),
 mindtrace_auth.complete_bound_refresh(bytea,text,text,uuid,bigint,bigint,bytea,bytea,bytea,text,bytea,timestamptz),
 mindtrace_auth.rotate_envelope(bytea,text,text,bigint,bigint,bytea,bytea,bytea,text),
 mindtrace_auth.revoke_bound_session(bytea,text,text) TO mindtrace_auth_worker;
-- Disable older runtime entry points that would bypass the new atomic/version fences.
REVOKE EXECUTE ON FUNCTION mindtrace_auth.create_session(bytea,mindtrace.app_user_id,uuid,text,text,text,timestamptz,timestamptz,timestamptz),
 mindtrace_auth.read_session(bytea),mindtrace_auth.touch_session(bytea),mindtrace_auth.revoke_session(bytea) FROM mindtrace_auth_gateway;
REVOKE EXECUTE ON FUNCTION mindtrace_auth.store_credentials(bytea,uuid,bigint,bytea,bytea,bytea,text,bytea,timestamptz),
 mindtrace_auth.claim_refresh(bytea,uuid),mindtrace_auth.mark_refresh_uncertain(bytea,uuid) FROM mindtrace_auth_worker;
SET LOCAL ROLE mindtrace_owner;
INSERT INTO mindtrace_meta.schema_migrations(version,name,checksum) VALUES(3,'session_repository',:'migration_sha256');
COMMIT;
