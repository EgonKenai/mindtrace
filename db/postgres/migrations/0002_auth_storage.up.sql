-- Administrator-only psql: -v migration_sha256=<this file hash> -v core_sha256=<0001 up hash>
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SELECT pg_catalog.pg_advisory_xact_lock(682104001);
SELECT set_config('mindtrace.expected_core_checksum', :'core_sha256', true);
DO $guard$
DECLARE n text;
BEGIN
  IF current_setting('server_version_num')::integer < 160000
    OR current_setting('server_encoding') <> 'UTF8'
    OR NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user)
    OR (SELECT max(version) FROM mindtrace_meta.schema_migrations) IS DISTINCT FROM 1::bigint
    OR NOT EXISTS (SELECT FROM mindtrace_meta.schema_migrations WHERE version=1
      AND checksum=current_setting('mindtrace.expected_core_checksum')) THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='AUTH_MIGRATION_PRECONDITION_FAILED';
  END IF;
  FOREACH n IN ARRAY ARRAY['mindtrace_auth_executor','mindtrace_auth_gateway','mindtrace_auth_worker'] LOOP
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname=n) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS',n);
    END IF;
    IF EXISTS (SELECT FROM pg_roles WHERE rolname=n AND
      (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolinherit OR rolreplication OR rolbypassrls))
      OR EXISTS (SELECT FROM pg_auth_members WHERE roleid=(SELECT oid FROM pg_roles WHERE rolname=n)
        OR member=(SELECT oid FROM pg_roles WHERE rolname=n)) THEN
      RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='UNSAFE_AUTH_ROLE';
    END IF;
  END LOOP;
END;
$guard$;
SET LOCAL ROLE mindtrace_owner;
CREATE SCHEMA mindtrace_auth AUTHORIZATION mindtrace_owner;
REVOKE ALL ON SCHEMA mindtrace_auth FROM PUBLIC, mindtrace_app, mindtrace_identity;
ALTER DEFAULT PRIVILEGES IN SCHEMA mindtrace_auth REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA mindtrace_auth REVOKE ALL ON TABLES FROM PUBLIC;
ALTER TABLE mindtrace.auth_identities ADD CONSTRAINT auth_identity_session_binding
  UNIQUE (identity_id, app_user_id, provider, issuer);

CREATE TABLE mindtrace_auth.sessions (
  session_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  handle_hash bytea NOT NULL UNIQUE CHECK (octet_length(handle_hash)=32),
  app_user_id mindtrace.app_user_id NOT NULL REFERENCES mindtrace.accounts(app_user_id) ON DELETE CASCADE,
  identity_id uuid NOT NULL,
  provider text COLLATE "C" NOT NULL DEFAULT 'cloudbase' CHECK (provider='cloudbase'),
  issuer text COLLATE "C" NOT NULL,
  environment_id text NOT NULL CHECK (environment_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$'),
  region text NOT NULL CHECK (region ~ '^ap-[a-z]+(-[a-z]+)*$' AND length(region)<=40),
  client_id text NOT NULL CHECK (client_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  created_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  authenticated_at timestamptz(6) NOT NULL,
  absolute_expires_at timestamptz(6) NOT NULL,
  idle_expires_at timestamptz(6) NOT NULL,
  last_seen_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  revoked_at timestamptz(6),
  version bigint NOT NULL DEFAULT 1 CHECK (version>0),
  FOREIGN KEY (identity_id,app_user_id,provider,issuer)
    REFERENCES mindtrace.auth_identities(identity_id,app_user_id,provider,issuer) ON DELETE CASCADE,
  CHECK (issuer='cloudbase:' || region || ':' || environment_id),
  CHECK (isfinite(created_at) AND isfinite(authenticated_at) AND isfinite(absolute_expires_at)
    AND isfinite(idle_expires_at) AND isfinite(last_seen_at)),
  CHECK (authenticated_at<=created_at AND created_at<absolute_expires_at
    AND idle_expires_at>created_at AND idle_expires_at<=absolute_expires_at
    AND absolute_expires_at<=created_at+interval '7 days'
    AND idle_expires_at<=last_seen_at+interval '24 hours'
    AND last_seen_at>=created_at AND last_seen_at<=absolute_expires_at),
  CHECK (revoked_at IS NULL OR (isfinite(revoked_at) AND revoked_at>=created_at))
);
CREATE INDEX sessions_account ON mindtrace_auth.sessions(app_user_id,session_id);
CREATE INDEX sessions_expiry ON mindtrace_auth.sessions(absolute_expires_at);
CREATE INDEX sessions_idle ON mindtrace_auth.sessions(idle_expires_at) WHERE revoked_at IS NULL;
CREATE TABLE mindtrace_auth.session_credentials (
  session_id uuid PRIMARY KEY REFERENCES mindtrace_auth.sessions(session_id) ON DELETE CASCADE,
  -- One AEAD envelope contains both upstream tokens; encryption is NOT implemented here.
  ciphertext bytea NOT NULL CHECK (octet_length(ciphertext) BETWEEN 1 AND 32768),
  nonce bytea NOT NULL CHECK (octet_length(nonce)=12),
  auth_tag bytea NOT NULL CHECK (octet_length(auth_tag)=16),
  key_version text NOT NULL CHECK (key_version ~ '^[A-Za-z0-9_-]{1,64}$'),
  token_fingerprint bytea NOT NULL UNIQUE CHECK (octet_length(token_fingerprint)=32),
  access_expires_at timestamptz(6) NOT NULL CHECK (isfinite(access_expires_at)),
  generation bigint NOT NULL DEFAULT 0 CHECK (generation>=0),
  refresh_state text NOT NULL DEFAULT 'idle' CHECK (refresh_state IN ('idle','in_flight','uncertain')),
  operation_id uuid,
  lease_until timestamptz(6),
  UNIQUE (key_version,nonce),
  CHECK ((refresh_state='idle' AND operation_id IS NULL AND lease_until IS NULL)
    OR (refresh_state IN ('in_flight','uncertain') AND operation_id IS NOT NULL
      AND lease_until IS NOT NULL AND isfinite(lease_until)))
);
CREATE TABLE mindtrace_auth.verification_challenges (
  challenge_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  handle_hash bytea NOT NULL UNIQUE CHECK (octet_length(handle_hash)=32),
  prelogin_hash bytea NOT NULL CHECK (octet_length(prelogin_hash)=32),
  address_hmac bytea NOT NULL CHECK (octet_length(address_hmac)=32),
  environment_id text NOT NULL CHECK (environment_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$'),
  client_id text NOT NULL CHECK (client_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  purpose text NOT NULL CHECK (purpose IN ('signin','signup')),
  ciphertext bytea NOT NULL CHECK (octet_length(ciphertext) BETWEEN 1 AND 32768),
  nonce bytea NOT NULL CHECK (octet_length(nonce)=12),
  auth_tag bytea NOT NULL CHECK (octet_length(auth_tag)=16),
  key_version text NOT NULL CHECK (key_version ~ '^[A-Za-z0-9_-]{1,64}$'),
  created_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz(6) NOT NULL,
  state text NOT NULL DEFAULT 'created' CHECK (state IN
    ('created','sending','sent','verifying','authenticating','consumed','failed','expired','uncertain')),
  failed_attempts integer NOT NULL DEFAULT 0 CHECK (failed_attempts BETWEEN 0 AND 5),
  operation_id uuid,
  version bigint NOT NULL DEFAULT 1 CHECK (version>0),
  UNIQUE (key_version,nonce),
  CHECK (isfinite(created_at) AND isfinite(expires_at) AND expires_at>created_at
    AND expires_at<=created_at+interval '10 minutes'),
  CHECK (state NOT IN ('sending','verifying','authenticating','uncertain') OR operation_id IS NOT NULL)
);
CREATE INDEX challenges_expiry ON mindtrace_auth.verification_challenges(expires_at);
CREATE TABLE mindtrace_auth.rate_limit_buckets (
  bucket_hmac bytea NOT NULL CHECK (octet_length(bucket_hmac)=32),
  purpose text NOT NULL CHECK (purpose IN ('email_send','email_verify','email_login','network','client','global')),
  window_seconds integer NOT NULL CHECK (window_seconds BETWEEN 60 AND 86400),
  window_start timestamptz(6) NOT NULL CHECK (isfinite(window_start)),
  max_count integer NOT NULL CHECK (max_count BETWEEN 1 AND 100000),
  count integer NOT NULL CHECK (count BETWEEN 1 AND max_count+1),
  expires_at timestamptz(6) NOT NULL,
  PRIMARY KEY (bucket_hmac,purpose,window_seconds,window_start),
  CHECK (isfinite(expires_at) AND expires_at=window_start+window_seconds*interval '1 second')
);
CREATE INDEX buckets_expiry ON mindtrace_auth.rate_limit_buckets(expires_at);

-- Executor is NOT a table owner and cannot log in. Only definer functions run as it.
ALTER TABLE mindtrace_auth.sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE mindtrace_auth.sessions FORCE ROW LEVEL SECURITY;
ALTER TABLE mindtrace_auth.session_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE mindtrace_auth.session_credentials FORCE ROW LEVEL SECURITY;
ALTER TABLE mindtrace_auth.verification_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE mindtrace_auth.verification_challenges FORCE ROW LEVEL SECURITY;
ALTER TABLE mindtrace_auth.rate_limit_buckets ENABLE ROW LEVEL SECURITY;
ALTER TABLE mindtrace_auth.rate_limit_buckets FORCE ROW LEVEL SECURITY;
CREATE POLICY auth_executor ON mindtrace_auth.sessions TO mindtrace_auth_executor USING (true) WITH CHECK (true);
CREATE POLICY auth_executor ON mindtrace_auth.session_credentials TO mindtrace_auth_executor USING (true) WITH CHECK (true);
CREATE POLICY auth_executor ON mindtrace_auth.verification_challenges TO mindtrace_auth_executor USING (true) WITH CHECK (true);
CREATE POLICY auth_executor ON mindtrace_auth.rate_limit_buckets TO mindtrace_auth_executor USING (true) WITH CHECK (true);
CREATE POLICY auth_account_read ON mindtrace.accounts FOR SELECT TO mindtrace_auth_executor USING (true);
CREATE POLICY auth_account_lock ON mindtrace.accounts FOR UPDATE TO mindtrace_auth_executor USING (true) WITH CHECK (false);
-- Row locking needs UPDATE privilege, but this role receives no account UPDATE RLS policy.
GRANT SELECT (app_user_id,status), UPDATE (status) ON mindtrace.accounts TO mindtrace_auth_executor;
GRANT USAGE ON SCHEMA mindtrace TO mindtrace_auth_executor;
GRANT USAGE ON TYPE mindtrace.app_user_id TO mindtrace_auth_executor;
-- Gateway names this domain in create_session's signature; no core table grants.
GRANT USAGE ON SCHEMA mindtrace TO mindtrace_auth_gateway;
GRANT USAGE ON TYPE mindtrace.app_user_id TO mindtrace_auth_gateway;
GRANT USAGE ON SCHEMA mindtrace_auth TO mindtrace_auth_executor,mindtrace_auth_gateway,mindtrace_auth_worker;
GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA mindtrace_auth TO mindtrace_auth_executor;

-- Internal helper: read scope first without locking, then account -> session locks.
CREATE FUNCTION mindtrace_auth.lock_session(h bytea) RETURNS mindtrace_auth.sessions
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE s mindtrace_auth.sessions; a text;
BEGIN
  SELECT * INTO s FROM mindtrace_auth.sessions WHERE handle_hash=h;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='28000',MESSAGE='AUTH_SESSION_REJECTED'; END IF;
  SELECT status INTO a FROM mindtrace.accounts WHERE app_user_id=s.app_user_id FOR UPDATE;
  IF a IS DISTINCT FROM 'active' THEN RAISE EXCEPTION USING ERRCODE='28000',MESSAGE='AUTH_SESSION_REJECTED'; END IF;
  SELECT * INTO s FROM mindtrace_auth.sessions WHERE handle_hash=h FOR UPDATE;
  IF NOT FOUND OR s.revoked_at IS NOT NULL OR s.absolute_expires_at<=clock_timestamp()
    OR s.idle_expires_at<=clock_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE='28000',MESSAGE='AUTH_SESSION_REJECTED';
  END IF;
  IF EXISTS (SELECT FROM mindtrace_auth.session_credentials WHERE session_id=s.session_id
    AND (refresh_state='uncertain' OR (refresh_state='in_flight' AND lease_until<=clock_timestamp()))) THEN
    RAISE EXCEPTION USING ERRCODE='28000',MESSAGE='AUTH_SESSION_REJECTED';
  END IF;
  RETURN s;
END;
$fn$;
CREATE FUNCTION mindtrace_auth.create_session(h bytea,u mindtrace.app_user_id,i uuid,e text,r text,c text,
  auth_time timestamptz,absolute_end timestamptz,idle_end timestamptz) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE a text; result uuid; at_time timestamptz;
BEGIN
  SELECT status INTO a FROM mindtrace.accounts WHERE app_user_id=u FOR UPDATE;
  IF a IS DISTINCT FROM 'active' THEN RAISE EXCEPTION USING ERRCODE='28000',MESSAGE='AUTH_ACCOUNT_REJECTED'; END IF;
  at_time:=clock_timestamp();
  IF idle_end IS NULL OR idle_end<=at_time OR idle_end>at_time+interval '24 hours' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='AUTH_INITIAL_IDLE_INVALID';
  END IF;
  INSERT INTO mindtrace_auth.sessions(handle_hash,app_user_id,identity_id,issuer,environment_id,region,client_id,
    authenticated_at,absolute_expires_at,idle_expires_at,created_at,last_seen_at)
  VALUES(h,u,i,'cloudbase:'||r||':'||e,e,r,c,auth_time,absolute_end,idle_end,at_time,at_time) RETURNING session_id INTO result;
  RETURN result;
END;
$fn$;
CREATE FUNCTION mindtrace_auth.read_session(h bytea) RETURNS TABLE(app_user_id text,session_id uuid,version bigint,
  identity_id uuid,issuer text,environment_id text,client_id text,authenticated_at timestamptz,
  absolute_expires_at timestamptz,idle_expires_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE s mindtrace_auth.sessions;
BEGIN
  s:=mindtrace_auth.lock_session(h);
  RETURN QUERY SELECT s.app_user_id::text,s.session_id,s.version,s.identity_id,s.issuer,s.environment_id,
    s.client_id,s.authenticated_at,s.absolute_expires_at,s.idle_expires_at;
END;
$fn$;
CREATE FUNCTION mindtrace_auth.touch_session(h bytea) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE s mindtrace_auth.sessions; at_time timestamptz;
BEGIN
  s:=mindtrace_auth.lock_session(h);
  at_time:=clock_timestamp();
  IF at_time>=s.absolute_expires_at OR at_time>=s.idle_expires_at OR at_time<s.last_seen_at THEN
    RAISE EXCEPTION USING ERRCODE='28000',MESSAGE='AUTH_SESSION_REJECTED';
  END IF;
  UPDATE mindtrace_auth.sessions SET last_seen_at=at_time,
    idle_expires_at=least(absolute_expires_at,at_time+interval '24 hours'),version=version+1
    WHERE session_id=s.session_id;
END;
$fn$;
CREATE FUNCTION mindtrace_auth.revoke_session(h bytea) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE s mindtrace_auth.sessions;
BEGIN
  SELECT * INTO s FROM mindtrace_auth.sessions WHERE handle_hash=h;
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM 1 FROM mindtrace.accounts WHERE app_user_id=s.app_user_id FOR UPDATE;
  UPDATE mindtrace_auth.sessions SET revoked_at=coalesce(revoked_at,clock_timestamp()),version=version+1 WHERE session_id=s.session_id;
  DELETE FROM mindtrace_auth.session_credentials WHERE session_id=s.session_id;
END;
$fn$;
CREATE FUNCTION mindtrace_auth.account_revocation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
BEGIN
  IF NEW.status='deletion_requested' AND OLD.status IS DISTINCT FROM NEW.status THEN
    UPDATE mindtrace_auth.sessions SET revoked_at=coalesce(revoked_at,clock_timestamp()),version=version+1 WHERE app_user_id=NEW.app_user_id;
    DELETE FROM mindtrace_auth.session_credentials WHERE session_id IN
      (SELECT session_id FROM mindtrace_auth.sessions WHERE app_user_id=NEW.app_user_id);
  END IF;
  RETURN NEW;
END;
$fn$;
CREATE TRIGGER auth_account_revocation AFTER UPDATE OF status ON mindtrace.accounts
  FOR EACH ROW EXECUTE FUNCTION mindtrace_auth.account_revocation();

-- initial install or completion of one specifically claimed refresh. No upsert.
CREATE FUNCTION mindtrace_auth.store_credentials(h bytea,op uuid,g bigint,ct bytea,n bytea,t bytea,k text,f bytea,ex timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE s mindtrace_auth.sessions;
BEGIN
  s:=mindtrace_auth.lock_session(h);
  IF ex IS NULL OR NOT isfinite(ex) OR ex<=clock_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='AUTH_TOKEN_EXPIRY_INVALID';
  END IF;
  IF op IS NULL AND g=0 THEN
    INSERT INTO mindtrace_auth.session_credentials(session_id,ciphertext,nonce,auth_tag,key_version,token_fingerprint,access_expires_at)
      VALUES(s.session_id,ct,n,t,k,f,ex);
  ELSE
    UPDATE mindtrace_auth.session_credentials SET ciphertext=ct,nonce=n,auth_tag=t,key_version=k,
      token_fingerprint=f,access_expires_at=ex,generation=generation+1,refresh_state='idle',operation_id=NULL,lease_until=NULL
      WHERE session_id=s.session_id AND refresh_state='in_flight' AND operation_id=op AND generation=g
        AND lease_until>clock_timestamp();
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='AUTH_REFRESH_CONFLICT'; END IF;
  END IF;
END;
$fn$;
CREATE FUNCTION mindtrace_auth.claim_refresh(h bytea,op uuid) RETURNS mindtrace_auth.session_credentials
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE s mindtrace_auth.sessions; result mindtrace_auth.session_credentials;
BEGIN
  s:=mindtrace_auth.lock_session(h);
  IF op IS NULL THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='INVALID_OPERATION'; END IF;
  UPDATE mindtrace_auth.session_credentials SET refresh_state='in_flight',operation_id=op,
    lease_until=clock_timestamp()+interval '30 seconds'
    WHERE session_id=s.session_id AND refresh_state='idle' RETURNING * INTO result;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='AUTH_REFRESH_CONFLICT'; END IF;
  RETURN result;
END;
$fn$;
CREATE FUNCTION mindtrace_auth.mark_refresh_uncertain(h bytea,op uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE s mindtrace_auth.sessions;
BEGIN
  s:=mindtrace_auth.lock_session(h);
  UPDATE mindtrace_auth.session_credentials SET refresh_state='uncertain'
    WHERE session_id=s.session_id AND refresh_state='in_flight' AND operation_id=op;
END;
$fn$;

CREATE FUNCTION mindtrace_auth.create_challenge(h bytea,p bytea,a bytea,e text,c text,purpose text,
  ct bytea,n bytea,t bytea,k text,expiry timestamptz) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE result uuid;
BEGIN
  INSERT INTO mindtrace_auth.verification_challenges(handle_hash,prelogin_hash,address_hmac,environment_id,client_id,purpose,
    ciphertext,nonce,auth_tag,key_version,expires_at)
    VALUES(h,p,a,e,c,purpose,ct,n,t,k,expiry) RETURNING challenge_id INTO result;
  RETURN result;
END;
$fn$;
CREATE FUNCTION mindtrace_auth.advance_challenge(h bytea,p bytea,v bigint,old_state text,new_state text,op uuid)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE result bigint;
BEGIN
  IF NOT ((old_state='created' AND new_state='sending') OR (old_state='sending' AND new_state='sent')
    OR (old_state='sent' AND new_state='verifying') OR (old_state='verifying' AND new_state IN ('sent','authenticating','failed'))
    OR (old_state='authenticating' AND new_state='consumed')
    OR (old_state IN ('created','sent') AND new_state IN ('failed','expired'))
    OR (old_state IN ('sending','verifying','authenticating') AND new_state='uncertain')) THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='AUTH_CHALLENGE_TRANSITION_REJECTED';
  END IF;
  UPDATE mindtrace_auth.verification_challenges SET state=new_state,version=version+1,
    failed_attempts=failed_attempts+CASE WHEN old_state='verifying' AND new_state='sent' THEN 1 ELSE 0 END,
    operation_id=CASE WHEN new_state IN ('sending','verifying') THEN op ELSE operation_id END
    WHERE handle_hash=h AND prelogin_hash=p AND version=v AND state=old_state AND expires_at>clock_timestamp()
      AND failed_attempts<5 AND op IS NOT NULL
      AND (old_state IN ('created','sent') OR operation_id=op)
    RETURNING version INTO result;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='AUTH_CHALLENGE_CONFLICT'; END IF;
  RETURN result;
END;
$fn$;
CREATE FUNCTION mindtrace_auth.consume_limit(h bytea,p text,w integer,cap integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE start_at timestamptz; result integer;
BEGIN
  IF w IS NULL OR w NOT BETWEEN 60 AND 86400 OR cap IS NULL OR cap NOT BETWEEN 1 AND 100000 THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='AUTH_LIMIT_POLICY_INVALID';
  END IF;
  start_at:=to_timestamp(floor(extract(epoch FROM clock_timestamp())/w)*w);
  INSERT INTO mindtrace_auth.rate_limit_buckets AS b(bucket_hmac,purpose,window_seconds,window_start,max_count,count,expires_at)
    VALUES(h,p,w,start_at,cap,1,start_at+w*interval '1 second')
    ON CONFLICT (bucket_hmac,purpose,window_seconds,window_start) DO UPDATE
      SET count=least(b.count+1,b.max_count+1) WHERE b.max_count=EXCLUDED.max_count RETURNING count INTO result;
  IF result IS NULL THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='AUTH_LIMIT_POLICY_CONFLICT'; END IF;
  RETURN result<=cap;
END;
$fn$;

CREATE FUNCTION mindtrace_auth.challenge_payload(h bytea,p bytea,v bigint,op uuid,ct bytea,n bytea,t bytea,k text)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE result bigint;
BEGIN
  UPDATE mindtrace_auth.verification_challenges SET ciphertext=ct,nonce=n,auth_tag=t,key_version=k,version=version+1
    WHERE handle_hash=h AND prelogin_hash=p AND version=v AND operation_id=op
      AND state IN ('sending','verifying','authenticating') AND expires_at>clock_timestamp() RETURNING version INTO result;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='AUTH_CHALLENGE_CONFLICT'; END IF;
  RETURN result;
END;
$fn$;
CREATE FUNCTION mindtrace_auth.read_challenge(h bytea,p bytea) RETURNS mindtrace_auth.verification_challenges
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE result mindtrace_auth.verification_challenges;
BEGIN
  SELECT * INTO result FROM mindtrace_auth.verification_challenges WHERE handle_hash=h AND prelogin_hash=p
    AND expires_at>clock_timestamp() AND state NOT IN ('consumed','failed','expired','uncertain');
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='28000',MESSAGE='AUTH_CHALLENGE_REJECTED'; END IF;
  RETURN result;
END;
$fn$;
CREATE FUNCTION mindtrace_auth.cleanup_expired() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
BEGIN
  DELETE FROM mindtrace_auth.session_credentials WHERE session_id IN
    (SELECT session_id FROM mindtrace_auth.sessions WHERE absolute_expires_at<=clock_timestamp()
      OR idle_expires_at<=clock_timestamp() OR revoked_at IS NOT NULL LIMIT 100);
  DELETE FROM mindtrace_auth.sessions WHERE session_id IN
    (SELECT session_id FROM mindtrace_auth.sessions WHERE greatest(absolute_expires_at,
      coalesce(revoked_at,absolute_expires_at))+interval '7 days'<clock_timestamp() LIMIT 100);
  DELETE FROM mindtrace_auth.verification_challenges WHERE challenge_id IN
    (SELECT challenge_id FROM mindtrace_auth.verification_challenges WHERE expires_at+interval '24 hours'<clock_timestamp() LIMIT 100);
  DELETE FROM mindtrace_auth.rate_limit_buckets WHERE ctid IN
    (SELECT ctid FROM mindtrace_auth.rate_limit_buckets WHERE expires_at<clock_timestamp() LIMIT 100);
END;
$fn$;

REVOKE ALL ON ALL TABLES IN SCHEMA mindtrace_auth FROM PUBLIC,mindtrace_app,mindtrace_identity,mindtrace_auth_gateway,mindtrace_auth_worker;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA mindtrace_auth FROM PUBLIC,mindtrace_app,mindtrace_identity,mindtrace_auth_gateway,mindtrace_auth_worker;
-- Transfer only function ownership; executor remains subject to explicit RLS policies.
RESET ROLE;
GRANT CREATE ON SCHEMA mindtrace_auth TO mindtrace_auth_executor;
DO $owners$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='mindtrace_auth' LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO mindtrace_auth_executor',f.signature);
  END LOOP;
END;
$owners$;
REVOKE CREATE ON SCHEMA mindtrace_auth FROM mindtrace_auth_executor;
GRANT EXECUTE ON FUNCTION mindtrace_auth.create_session(bytea,mindtrace.app_user_id,uuid,text,text,text,timestamptz,timestamptz,timestamptz),
  mindtrace_auth.read_session(bytea),mindtrace_auth.touch_session(bytea),mindtrace_auth.revoke_session(bytea),
  mindtrace_auth.create_challenge(bytea,bytea,bytea,text,text,text,bytea,bytea,bytea,text,timestamptz),
  mindtrace_auth.advance_challenge(bytea,bytea,bigint,text,text,uuid),mindtrace_auth.consume_limit(bytea,text,integer,integer)
  TO mindtrace_auth_gateway;
GRANT EXECUTE ON FUNCTION mindtrace_auth.store_credentials(bytea,uuid,bigint,bytea,bytea,bytea,text,bytea,timestamptz),
  mindtrace_auth.claim_refresh(bytea,uuid),mindtrace_auth.mark_refresh_uncertain(bytea,uuid) TO mindtrace_auth_worker;
GRANT EXECUTE ON FUNCTION mindtrace_auth.challenge_payload(bytea,bytea,bigint,uuid,bytea,bytea,bytea,text),
  mindtrace_auth.read_challenge(bytea,bytea),mindtrace_auth.cleanup_expired() TO mindtrace_auth_worker;
SET LOCAL ROLE mindtrace_owner;
INSERT INTO mindtrace_meta.schema_migrations(version,name,checksum) VALUES(2,'auth_storage',:'migration_sha256');
COMMIT;
