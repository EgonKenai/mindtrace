# Pure local-test configuration helpers. No files, credentials, processes or SQL execution.
function Get-MindTraceRemainingResetSql([ValidateSet('mindtrace_local_identity_test','mindtrace_local_auth_gateway_test','mindtrace_local_auth_worker_test','mindtrace_local_public_test')][string]$Login) {
  $group=''
  switch ($Login) {
    'mindtrace_local_identity_test' { $group='mindtrace_identity' }
    'mindtrace_local_auth_gateway_test' { $group='mindtrace_auth_gateway' }
    'mindtrace_local_auth_worker_test' { $group='mindtrace_auth_worker' }
  }
  $expected="ARRAY[]::text[]"
  if ($group) { $expected="ARRAY['$group']::text[]" }
  $template=@'
DO $reset$
DECLARE role_oid oid; memberships text[];
BEGIN
 SELECT oid INTO role_oid FROM pg_roles WHERE rolname='__LOGIN__' AND rolcanlogin
  AND NOT (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication);
 IF role_oid IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='REMAINING_RESET_UNSAFE_ROLE'; END IF;
 SELECT coalesce(array_agg(r.rolname::text ORDER BY r.rolname),ARRAY[]::text[]) INTO memberships FROM pg_auth_members m
  JOIN pg_roles r ON r.oid=m.roleid WHERE m.member=role_oid;
 IF memberships IS DISTINCT FROM __EXPECTED__
 OR EXISTS(SELECT FROM pg_class WHERE relowner=role_oid)
 OR EXISTS(SELECT FROM pg_namespace WHERE nspowner=role_oid)
 OR EXISTS(SELECT FROM pg_proc WHERE proowner=role_oid)
 OR EXISTS(SELECT FROM pg_database WHERE datdba=role_oid)
 OR EXISTS(SELECT FROM pg_stat_activity WHERE usename='__LOGIN__' AND datname<>'mindtrace_schema_test')
 OR EXISTS(SELECT FROM pg_shdepend WHERE refclassid='pg_authid'::regclass AND refobjid=role_oid
   AND dbid<>0 AND dbid<>(SELECT oid FROM pg_database WHERE datname='mindtrace_schema_test'))
 OR EXISTS(SELECT FROM pg_hba_file_rules WHERE error IS NOT NULL OR (type LIKE 'host%' AND auth_method NOT IN ('scram-sha-256','reject'))) THEN
 RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='REMAINING_RESET_SCOPE_REJECTED'; END IF;
END;
$reset$;
'@
  return $template.Replace('__LOGIN__',$Login).Replace('__EXPECTED__',$expected)
}

function Get-MindTraceAuthRoleCheckSql {
  return @'
DO $roles$
DECLARE login_name text; group_name text; actual_memberships text[]; expected_memberships text[];
BEGIN
 FOR login_name,group_name IN SELECT * FROM (VALUES
  ('mindtrace_local_auth_gateway_test','mindtrace_auth_gateway'),
  ('mindtrace_local_auth_worker_test','mindtrace_auth_worker'),
  ('mindtrace_local_public_test',NULL::text)) AS role_values(login_name,group_name) LOOP
  IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname=login_name AND rolcanlogin AND NOT
    (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication)) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='RESUME_UNSAFE_ROLE'; END IF;
  SELECT coalesce(array_agg(r.rolname::text ORDER BY r.rolname),ARRAY[]::text[]) INTO actual_memberships
    FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.roleid
    WHERE m.member=(SELECT oid FROM pg_roles WHERE rolname=login_name);
  IF group_name IS NULL THEN
    expected_memberships:=ARRAY[]::text[];
  ELSE
    expected_memberships:=ARRAY[group_name];
  END IF;
  IF actual_memberships IS DISTINCT FROM expected_memberships THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='RESUME_UNEXPECTED_MEMBERSHIP'; END IF;
 END LOOP;
END;
$roles$;
'@
}

function Get-MindTraceAuthPasswordRoles {
  return [ordered]@{
    MINDTRACE_PG_TEST_ADMIN_PASSWORD='postgres'
    MINDTRACE_PG_APP_PASSWORD='mindtrace_local_app_test'
    MINDTRACE_PG_IDENTITY_PASSWORD='mindtrace_local_identity_test'
    MINDTRACE_PG_AUTH_GATEWAY_PASSWORD='mindtrace_local_auth_gateway_test'
    MINDTRACE_PG_AUTH_WORKER_PASSWORD='mindtrace_local_auth_worker_test'
    MINDTRACE_PG_PUBLIC_PASSWORD='mindtrace_local_public_test'
  }
}

function Get-MindTraceAuthPreflightSql([bool]$Resume) {
  # Only a fixed boolean literal is substituted; no request or shell input enters SQL.
  $requireAbsent='true'
  if ($Resume) { $requireAbsent='false' }
  $template=@'
DO $guard$
BEGIN
 IF current_database()<>'mindtrace_schema_test' OR inet_server_addr() IS DISTINCT FROM inet '127.0.0.1'
 OR inet_server_port()<>55432 OR current_setting('data_directory')<>'D:/MindTraceLocal/postgres16-test/data'
 OR current_setting('server_version_num')::int<>160016 OR NOT (SELECT rolsuper FROM pg_roles WHERE rolname=current_user)
 OR (SELECT count(*) FROM mindtrace_meta.schema_migrations)<>2
 OR NOT EXISTS(SELECT FROM mindtrace_meta.schema_migrations WHERE version=1 AND checksum='18a7457cc71f15e7969806ade3053be8ba091c6f8cabf031ccde5af87cd5d87d')
 OR NOT EXISTS(SELECT FROM mindtrace_meta.schema_migrations WHERE version=2 AND checksum='16b7e889d45c4217f6c12185b35bb10ac5681fc3201ec91ce691bc69e5293693')
 OR EXISTS(SELECT FROM mindtrace.accounts) OR EXISTS(SELECT FROM mindtrace.auth_identities)
 OR EXISTS(SELECT FROM mindtrace.product_consents) OR EXISTS(SELECT FROM mindtrace.ai_processing_consents)
 OR EXISTS(SELECT FROM mindtrace.journal_entries) OR EXISTS(SELECT FROM mindtrace_auth.sessions)
 OR EXISTS(SELECT FROM mindtrace_auth.session_credentials) OR EXISTS(SELECT FROM mindtrace_auth.verification_challenges)
 OR EXISTS(SELECT FROM mindtrace_auth.rate_limit_buckets)
 OR (__REQUIRE_ABSENT__ AND EXISTS(SELECT FROM pg_roles WHERE rolname IN ('mindtrace_local_auth_gateway_test','mindtrace_local_auth_worker_test','mindtrace_local_public_test'))) THEN
 RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='LOCAL_AUTH_EMPTY_STATE_OR_ROLE_CONFLICT'; END IF;
END;
$guard$;
'@
  return $template.Replace('__REQUIRE_ABSENT__',$requireAbsent)
}
