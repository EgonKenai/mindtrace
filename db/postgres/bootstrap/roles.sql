-- Administrator-reviewed bootstrap only. No login, password or runtime membership.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
DO $roles$
DECLARE role_name text;
BEGIN
  IF current_setting('server_version_num')::integer < 160000
     OR current_setting('server_encoding') <> 'UTF8' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'UNSUPPORTED_DATABASE';
  END IF;
  FOREACH role_name IN ARRAY ARRAY['mindtrace_owner', 'mindtrace_app', 'mindtrace_identity'] LOOP
    IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS', role_name);
    END IF;
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = role_name
      AND (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit)) THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'UNSAFE_EXISTING_ROLE';
    END IF;
  END LOOP;
  IF EXISTS (SELECT FROM pg_catalog.pg_auth_members
    WHERE member IN (SELECT oid FROM pg_catalog.pg_roles
      WHERE rolname IN ('mindtrace_owner', 'mindtrace_app', 'mindtrace_identity'))) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'UNREVIEWED_ROLE_MEMBERSHIP';
  END IF;
  EXECUTE format('GRANT CREATE ON DATABASE %I TO mindtrace_owner', current_database());
END;
$roles$;
COMMIT;
