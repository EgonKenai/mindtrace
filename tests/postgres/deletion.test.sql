-- psql only; isolated local deletion test database only. Never run against production or V2.
\set ON_ERROR_STOP on
SET lock_timeout = '5s';
SET statement_timeout = '15s';

DO $guard$
BEGIN
  IF current_database() <> 'mindtrace_deletion_test'
    OR inet_server_addr() IS DISTINCT FROM inet '127.0.0.1'
    OR inet_server_port() <> 55434
    OR current_setting('server_version_num')::int < 160000
    OR current_setting('server_encoding') <> 'UTF8'
    OR NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user)
    OR current_setting('mindtrace.allow_deletion_sql_test', true) IS DISTINCT FROM 'yes'
    OR (SELECT max(version) FROM mindtrace_meta.schema_migrations) IS DISTINCT FROM 5::bigint
    OR NOT EXISTS (
      SELECT FROM mindtrace_meta.schema_migrations
      WHERE version = 5 AND checksum = current_setting('mindtrace.deletion_test_checksum', true)
    )
    OR EXISTS (SELECT FROM mindtrace.accounts)
    OR EXISTS (SELECT FROM mindtrace.auth_identities)
    OR EXISTS (SELECT FROM mindtrace.product_consents)
    OR EXISTS (SELECT FROM mindtrace.ai_processing_consents)
    OR EXISTS (SELECT FROM mindtrace.journal_entries)
    OR EXISTS (SELECT FROM mindtrace_feedback.entries)
    OR EXISTS (SELECT FROM mindtrace_auth.sessions)
    OR EXISTS (SELECT FROM mindtrace_auth.session_credentials)
    OR EXISTS (SELECT FROM mindtrace_deletion.tasks) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'DELETION_TEST_GATES_REQUIRED';
  END IF;
END;
$guard$;

CREATE FUNCTION pg_temp.assert_true(value boolean, label text) RETURNS void LANGUAGE plpgsql AS $assert$
BEGIN
  IF value IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'DELETION_ASSERTION_FAILED:%', label;
  END IF;
END;
$assert$;

CREATE FUNCTION pg_temp.expect_error(command text, expected_state text, label text) RETURNS void LANGUAGE plpgsql AS $error$
BEGIN
  BEGIN
    EXECUTE command;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE = expected_state THEN
      RETURN;
    END IF;
    RAISE EXCEPTION 'DELETION_UNEXPECTED_SQLSTATE:%:%', label, SQLSTATE;
  END;
  RAISE EXCEPTION 'DELETION_EXPECTED_ERROR_NOT_OBSERVED:%', label;
END;
$error$;

DO $pgtemp$
BEGIN
  EXECUTE format(
    'GRANT USAGE ON SCHEMA %I TO mindtrace_app, mindtrace_auth_gateway, mindtrace_deletion_worker, mindtrace_deletion_operator',
    (SELECT nspname FROM pg_namespace WHERE oid = pg_my_temp_schema())
  );
END;
$pgtemp$;

-- 1. Catalog, roles, FORCE RLS, and least-privilege permission matrix
SELECT pg_temp.assert_true(
  (SELECT count(*) = 3 FROM pg_roles
   WHERE rolname IN ('mindtrace_deletion_owner', 'mindtrace_deletion_worker', 'mindtrace_deletion_operator')
     AND NOT rolcanlogin AND NOT rolsuper AND NOT rolbypassrls
     AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication AND NOT rolinherit),
  'deletion_roles_least_privilege'
);
SELECT pg_temp.assert_true(
  (SELECT c.relrowsecurity AND c.relforcerowsecurity
     AND c.relowner = (SELECT oid FROM pg_roles WHERE rolname = 'mindtrace_deletion_owner')
   FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'mindtrace_deletion' AND c.relname = 'tasks'),
  'deletion_tasks_force_rls'
);
SELECT pg_temp.assert_true(
  NOT EXISTS (
    SELECT FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    JOIN pg_roles r ON r.oid = p.proowner
    WHERE n.nspname = 'mindtrace_deletion'
      AND (
        NOT p.prosecdef
        OR r.rolname <> 'mindtrace_deletion_owner'
        OR p.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog']
        OR EXISTS (
          SELECT FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
          WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'
        )
      )
  ),
  'deletion_functions_security_definer_and_no_public_exec'
);
SELECT pg_temp.assert_true(
  NOT has_column_privilege('mindtrace_app', 'mindtrace.accounts', 'status', 'UPDATE')
  AND has_column_privilege('mindtrace_app', 'mindtrace.accounts', 'locale', 'UPDATE')
  AND NOT has_schema_privilege('mindtrace_app', 'mindtrace_deletion', 'USAGE')
  AND NOT has_schema_privilege('mindtrace_identity', 'mindtrace_deletion', 'USAGE')
  AND NOT has_schema_privilege('mindtrace_auth_worker', 'mindtrace_deletion', 'USAGE')
  AND NOT has_schema_privilege('mindtrace_auth_executor', 'mindtrace_deletion', 'USAGE')
  AND NOT has_schema_privilege('mindtrace_feedback_owner', 'mindtrace_deletion', 'USAGE')
  AND NOT has_table_privilege('mindtrace_auth_gateway', 'mindtrace_deletion.tasks', 'SELECT')
  AND NOT has_table_privilege('mindtrace_deletion_worker', 'mindtrace_deletion.tasks', 'SELECT')
  AND NOT has_table_privilege('mindtrace_deletion_operator', 'mindtrace_deletion.tasks', 'SELECT')
  AND NOT has_column_privilege('mindtrace_deletion_owner', 'mindtrace_auth.session_credentials', 'ciphertext', 'SELECT')
  AND NOT has_column_privilege('mindtrace_deletion_owner', 'mindtrace.journal_entries', 'note', 'SELECT')
  AND NOT has_column_privilege('mindtrace_deletion_owner', 'mindtrace_feedback.entries', 'result', 'SELECT'),
  'deletion_privilege_matrix'
);

-- Verify role-scoped function EXECUTE boundaries
SELECT pg_temp.assert_true(
  has_function_privilege('mindtrace_auth_gateway', 'mindtrace_deletion.request_deletion(mindtrace.app_user_id)', 'EXECUTE')
  AND has_function_privilege('mindtrace_auth_gateway', 'mindtrace_deletion.cancel_deletion(mindtrace.app_user_id,uuid)', 'EXECUTE')
  AND has_function_privilege('mindtrace_auth_gateway', 'mindtrace_deletion.get_account_deletion_status(mindtrace.app_user_id)', 'EXECUTE')
  AND NOT has_function_privilege('mindtrace_auth_gateway', 'mindtrace_deletion.claim_task(uuid,uuid,integer)', 'EXECUTE')
  AND NOT has_function_privilege('mindtrace_auth_gateway', 'mindtrace_deletion.finalize_local_deletion(uuid,bigint,bigint,uuid)', 'EXECUTE')
  AND has_function_privilege('mindtrace_deletion_worker', 'mindtrace_deletion.list_due_candidates(integer)', 'EXECUTE')
  AND has_function_privilege('mindtrace_deletion_worker', 'mindtrace_deletion.claim_task(uuid,uuid,integer)', 'EXECUTE')
  AND has_function_privilege('mindtrace_deletion_worker', 'mindtrace_deletion.finalize_local_deletion(uuid,bigint,bigint,uuid)', 'EXECUTE')
  AND NOT has_function_privilege('mindtrace_deletion_worker', 'mindtrace_deletion.request_deletion(mindtrace.app_user_id)', 'EXECUTE')
  AND NOT has_function_privilege('mindtrace_deletion_worker', 'mindtrace_deletion.requeue_for_audited_retry(uuid,bigint,text,boolean)', 'EXECUTE')
  AND has_function_privilege('mindtrace_deletion_operator', 'mindtrace_deletion.inspect_task_audit(uuid)', 'EXECUTE')
  AND has_function_privilege('mindtrace_deletion_operator', 'mindtrace_deletion.requeue_for_audited_retry(uuid,bigint,text,boolean)', 'EXECUTE')
  AND NOT has_function_privilege('mindtrace_deletion_operator', 'mindtrace_deletion.finalize_local_deletion(uuid,bigint,bigint,uuid)', 'EXECUTE'),
  'deletion_function_execute_boundaries'
);

-- 2. Populate all 8 cascaded business tables for two fictional users (A will be deleted, B must stay intact)
DO $seed$
DECLARE
  id_a uuid;
  id_b uuid;
  sess_a uuid;
  sess_b uuid;
  now_ts timestamptz(6) := clock_timestamp();
BEGIN
  INSERT INTO mindtrace.accounts(app_user_id, locale, time_zone, adult_confirmed_at_seconds, adult_confirmed_at_nanoseconds)
  VALUES
    ('fictional-del-a', 'zh-CN', 'Asia/Shanghai', 1782259200, 0),
    ('fictional-del-b', 'zh-CN', 'Asia/Shanghai', 1782259200, 0);

  INSERT INTO mindtrace.auth_identities(app_user_id, provider, issuer, subject)
  VALUES ('fictional-del-a', 'cloudbase', 'cloudbase:ap-shanghai:fictional-del', 'sub-del-a')
  RETURNING identity_id INTO id_a;

  INSERT INTO mindtrace.auth_identities(app_user_id, provider, issuer, subject)
  VALUES ('fictional-del-b', 'cloudbase', 'cloudbase:ap-shanghai:fictional-del', 'sub-del-b')
  RETURNING identity_id INTO id_b;

  INSERT INTO mindtrace.product_consents(app_user_id, consent_id, privacy_accepted, privacy_version, product_boundary_accepted, product_boundary_version, locale)
  VALUES
    ('fictional-del-a', '2026-06-22-v1', true, '2026-06-22-v1', true, '2026-06-22-v1', 'zh-CN'),
    ('fictional-del-b', '2026-06-22-v1', true, '2026-06-22-v1', true, '2026-06-22-v1', 'zh-CN');

  INSERT INTO mindtrace.ai_processing_consents(app_user_id, consent_id, accepted, ai_processing_version, locale)
  VALUES
    ('fictional-del-a', 'ai-processing-2026-06-25-v2', true, 'ai-processing-2026-06-25-v2', 'zh-CN'),
    ('fictional-del-b', 'ai-processing-2026-06-25-v2', true, 'ai-processing-2026-06-25-v2', 'zh-CN');

  INSERT INTO mindtrace.journal_entries(app_user_id, entry_id, mood, stress, energy, sleep_hours, sleep_quality, event_tags, note, occurred_at_seconds, occurred_at_nanoseconds, local_date, time_zone)
  VALUES
    ('fictional-del-a', 'entry-a', 6, 4, 5, 7.0, 6, ARRAY['study'], 'Synthetic deletion fixture A.', 1782259200, 1, '2026-06-24', 'Asia/Shanghai'),
    ('fictional-del-b', 'entry-b', 7, 3, 6, 7.5, 7, ARRAY['work'], 'Synthetic deletion fixture B.', 1782259200, 1, '2026-06-24', 'Asia/Shanghai');

  INSERT INTO mindtrace_feedback.entries(app_user_id, entry_id, revision, state, operation_id)
  VALUES
    ('fictional-del-a', 'entry-a', 1, 'claimed', '00000000-0000-4000-8000-0000000000a1'),
    ('fictional-del-b', 'entry-b', 1, 'claimed', '00000000-0000-4000-8000-0000000000b1');

  INSERT INTO mindtrace_auth.sessions(handle_hash, app_user_id, identity_id, provider, issuer, environment_id, region, client_id, created_at, authenticated_at, absolute_expires_at, idle_expires_at, last_seen_at)
  VALUES (decode(repeat('aa', 32), 'hex'), 'fictional-del-a', id_a, 'cloudbase', 'cloudbase:ap-shanghai:fictional-del', 'fictional-del', 'ap-shanghai', 'client-a', now_ts, now_ts, now_ts + interval '7 days', now_ts + interval '24 hours', now_ts)
  RETURNING session_id INTO sess_a;

  INSERT INTO mindtrace_auth.sessions(handle_hash, app_user_id, identity_id, provider, issuer, environment_id, region, client_id, created_at, authenticated_at, absolute_expires_at, idle_expires_at, last_seen_at)
  VALUES (decode(repeat('bb', 32), 'hex'), 'fictional-del-b', id_b, 'cloudbase', 'cloudbase:ap-shanghai:fictional-del', 'fictional-del', 'ap-shanghai', 'client-b', now_ts, now_ts, now_ts + interval '7 days', now_ts + interval '24 hours', now_ts)
  RETURNING session_id INTO sess_b;

  INSERT INTO mindtrace_auth.session_credentials(session_id, ciphertext, nonce, auth_tag, key_version, token_fingerprint, access_expires_at)
  VALUES
    (sess_a, decode('010203', 'hex'), decode(repeat('11', 12), 'hex'), decode(repeat('22', 16), 'hex'), 'v1', decode(repeat('33', 32), 'hex'), now_ts + interval '1 hour'),
    (sess_b, decode('040506', 'hex'), decode(repeat('44', 12), 'hex'), decode(repeat('55', 16), 'hex'), 'v1', decode(repeat('66', 32), 'hex'), now_ts + interval '1 hour');
END;
$seed$;

-- 3. Verify mindtrace_app cannot update accounts.status directly
BEGIN;
SET LOCAL ROLE mindtrace_app;
SELECT mindtrace.set_local_user('fictional-del-a');
SELECT pg_temp.expect_error($sql$UPDATE mindtrace.accounts SET status = 'deletion_requested'$sql$, '42501', 'app_status_update_denied');
COMMIT;

-- 4. Full lifecycle: request -> freeze/revoke/invalidate -> cancel -> guard_account_write checks -> re-request new deletion_id
DO $lifecycle$
DECLARE
  req1 jsonb;
  status1 jsonb;
  cancel1 jsonb;
  req2 jsonb;
  del1 uuid;
  del2 uuid;
  claim1 jsonb;
  disp1 jsonb;
  retry1 jsonb;
  claim2 jsonb;
  recon1 jsonb;
  req_audit jsonb;
  requeue1 jsonb;
  claim3 jsonb;
  fail1 jsonb;
  requeue2 jsonb;
  claim4 jsonb;
  fin1 jsonb;
  audit_done jsonb;
  op1 uuid := '00000000-0000-4000-8000-000000000101';
  op2 uuid := '00000000-0000-4000-8000-000000000102';
  op3 uuid := '00000000-0000-4000-8000-000000000103';
  op4 uuid := '00000000-0000-4000-8000-000000000104';
  now_ts timestamptz(6);
BEGIN
  -- Request deletion via gateway role
  SET LOCAL ROLE mindtrace_auth_gateway;
  req1 := mindtrace_deletion.request_deletion('fictional-del-a');
  del1 := (req1->>'deletionId')::uuid;
  PERFORM pg_temp.assert_true(req1->>'state' = 'requested' AND req1->>'taskVersion' = '1', 'req1_state');

  -- Duplicate request must be rejected
  PERFORM pg_temp.expect_error($sql$SELECT mindtrace_deletion.request_deletion('fictional-del-a')$sql$, '42501', 'duplicate_request_denied');

  status1 := mindtrace_deletion.get_account_deletion_status('fictional-del-a');
  PERFORM pg_temp.assert_true((status1->>'hasActiveRequest')::boolean AND (status1->>'canCancel')::boolean, 'status1_can_cancel');
  RESET ROLE;

  -- Verify freeze effects on A without touching B
  PERFORM pg_temp.assert_true((SELECT status = 'deletion_requested' FROM mindtrace.accounts WHERE app_user_id = 'fictional-del-a'), 'a_frozen');
  PERFORM pg_temp.assert_true((SELECT status = 'active' FROM mindtrace.accounts WHERE app_user_id = 'fictional-del-b'), 'b_active');
  PERFORM pg_temp.assert_true((SELECT bool_and(revoked_at IS NOT NULL) FROM mindtrace_auth.sessions WHERE app_user_id = 'fictional-del-a'), 'a_sessions_revoked');
  PERFORM pg_temp.assert_true(NOT EXISTS (SELECT FROM mindtrace_auth.session_credentials c JOIN mindtrace_auth.sessions s ON s.session_id = c.session_id WHERE s.app_user_id = 'fictional-del-a'), 'a_credentials_deleted');
  PERFORM pg_temp.assert_true((SELECT state = 'uncertain' FROM mindtrace_feedback.entries WHERE app_user_id = 'fictional-del-a'), 'a_feedback_invalidated');
  PERFORM pg_temp.assert_true((SELECT state = 'claimed' FROM mindtrace_feedback.entries WHERE app_user_id = 'fictional-del-b'), 'b_feedback_untouched');

  -- Direct reactivation must be blocked by guard_account_write() even for superuser/owner without cancel context
  PERFORM pg_temp.expect_error($sql$UPDATE mindtrace.accounts SET status = 'active' WHERE app_user_id = 'fictional-del-a'$sql$, '23514', 'direct_reactivation_blocked');

  -- Forged GUC without mindtrace_deletion_owner must still be blocked
  PERFORM set_config('mindtrace.deletion_cancel_txid', pg_current_xact_id()::text, true);
  PERFORM set_config('mindtrace.deletion_cancel_user', 'fictional-del-a', true);
  PERFORM pg_temp.expect_error($sql$UPDATE mindtrace.accounts SET status = 'active' WHERE app_user_id = 'fictional-del-a'$sql$, '23514', 'forged_guc_reactivation_blocked');
  PERFORM set_config('mindtrace.deletion_cancel_txid', '', true);
  PERFORM set_config('mindtrace.deletion_cancel_user', '', true);

  -- Worker cannot claim before cooling-off period ends
  SET LOCAL ROLE mindtrace_deletion_worker;
  PERFORM pg_temp.assert_true(NOT EXISTS (SELECT FROM mindtrace_deletion.list_due_candidates(10)), 'not_due_during_cooling_off');
  PERFORM pg_temp.expect_error(format('SELECT mindtrace_deletion.claim_task(%L, %L, 120)', del1, op1), '40001', 'early_claim_rejected');
  RESET ROLE;

  -- Cancel deletion during cooling-off period
  SET LOCAL ROLE mindtrace_auth_gateway;
  cancel1 := mindtrace_deletion.cancel_deletion('fictional-del-a', del1);
  PERFORM pg_temp.assert_true(cancel1->>'state' = 'cancelled' AND cancel1->>'taskVersion' = '2', 'cancel1_ok');
  PERFORM pg_temp.assert_true(NOT (mindtrace_deletion.get_account_deletion_status('fictional-del-a')->>'hasActiveRequest')::boolean, 'status_after_cancel');

  -- Re-request must create a brand-new deletion_id (old del1 stays cancelled)
  req2 := mindtrace_deletion.request_deletion('fictional-del-a');
  del2 := (req2->>'deletionId')::uuid;
  PERFORM pg_temp.assert_true(del2 <> del1 AND req2->>'state' = 'requested', 'rerequest_new_id');
  RESET ROLE;

  -- Advance task timestamps past 30-day cooling-off period (test-only superuser clock shift)
  now_ts := clock_timestamp();
  UPDATE mindtrace_deletion.tasks
    SET requested_at = now_ts - interval '31 days',
        scheduled_at = now_ts - interval '1 day',
        retry_deadline = now_ts + interval '13 days',
        next_attempt_at = now_ts - interval '1 day'
    WHERE deletion_id = del2;

  -- Cancel after scheduled_at must be rejected
  SET LOCAL ROLE mindtrace_auth_gateway;
  PERFORM pg_temp.expect_error(format('SELECT mindtrace_deletion.cancel_deletion(%L, %L)', 'fictional-del-a', del2), '40001', 'cancel_after_scheduled_rejected');
  RESET ROLE;

  -- Worker claims due task
  SET LOCAL ROLE mindtrace_deletion_worker;
  PERFORM pg_temp.assert_true(EXISTS (SELECT FROM mindtrace_deletion.list_due_candidates(10) WHERE deletion_id = del2), 'due_candidate_listed');
  claim1 := mindtrace_deletion.claim_task(del2, op1, 120);
  PERFORM pg_temp.assert_true(
    claim1->>'state' = 'processing'
    AND claim1->>'taskVersion' = '2'
    AND claim1->>'leaseEpoch' = '1'
    AND (claim1->>'attemptCount')::int = 1
    AND jsonb_array_length(claim1->'identities') = 1
    AND claim1->'identities'->0->>'subject' = 'sub-del-a',
    'claim1_ok'
  );

  -- Cannot finalize before upstream_status is delete_dispatched or verified_deleted
  PERFORM pg_temp.expect_error(format('SELECT mindtrace_deletion.finalize_local_deletion(%L, 2, 1, %L)', del2, op1), '40001', 'finalize_before_dispatch_rejected');

  -- Stale version/epoch/op_id CAS fencing checks
  PERFORM pg_temp.expect_error(format('SELECT mindtrace_deletion.mark_upstream_dispatched(%L, 1, 1, %L)', del2, op1), '40001', 'fencing_wrong_version');
  PERFORM pg_temp.expect_error(format('SELECT mindtrace_deletion.mark_upstream_dispatched(%L, 2, 99, %L)', del2, op1), '40001', 'fencing_wrong_epoch');
  PERFORM pg_temp.expect_error(format('SELECT mindtrace_deletion.mark_upstream_dispatched(%L, 2, 1, %L)', del2, op2), '40001', 'fencing_wrong_op');

  -- Dispatch upstream and schedule retry
  disp1 := mindtrace_deletion.mark_upstream_dispatched(del2, 2, 1, op1);
  PERFORM pg_temp.assert_true(disp1->>'upstreamStatus' = 'delete_dispatched' AND disp1->>'taskVersion' = '3', 'disp1_ok');
  retry1 := mindtrace_deletion.schedule_retry(del2, 3, 1, op1, clock_timestamp() + interval '1 minute', 'upstream_rate_limited');
  PERFORM pg_temp.assert_true(retry1->>'state' = 'retry_wait' AND retry1->>'taskVersion' = '4', 'retry1_ok');
  RESET ROLE;

  -- Make retry due, claim again, enter reconciliation_required
  UPDATE mindtrace_deletion.tasks SET next_attempt_at = clock_timestamp() - interval '1 second' WHERE deletion_id = del2;
  SET LOCAL ROLE mindtrace_deletion_worker;
  claim2 := mindtrace_deletion.claim_task(del2, op2, 120);
  PERFORM pg_temp.assert_true(claim2->>'taskVersion' = '5' AND claim2->>'leaseEpoch' = '2', 'claim2_ok');
  recon1 := mindtrace_deletion.mark_reconciliation_required(del2, 5, 2, op2, 'upstream_timeout');
  PERFORM pg_temp.assert_true(recon1->>'state' = 'reconciliation_required' AND recon1->>'upstreamStatus' = 'reconciliation_required' AND recon1->>'taskVersion' = '6', 'recon1_ok');
  RESET ROLE;

  -- Operator inspects sanitized audit and requeues without unfreezing account
  SET LOCAL ROLE mindtrace_deletion_operator;
  req_audit := mindtrace_deletion.inspect_task_audit(del2);
  PERFORM pg_temp.assert_true(
    req_audit->>'state' = 'reconciliation_required'
    AND (req_audit->>'accountExists')::boolean
    AND NOT (req_audit ? 'appUserId')
    AND NOT (req_audit ? 'subject'),
    'operator_audit_sanitized'
  );
  requeue1 := mindtrace_deletion.requeue_for_audited_retry(del2, 6, 'reconciliation_required', false);
  PERFORM pg_temp.assert_true(requeue1->>'state' = 'retry_wait' AND requeue1->>'upstreamStatus' = 'pending' AND requeue1->>'taskVersion' = '7', 'requeue1_ok');
  RESET ROLE;

  -- Account must remain frozen after operator requeue
  PERFORM pg_temp.assert_true((SELECT status = 'deletion_requested' FROM mindtrace.accounts WHERE app_user_id = 'fictional-del-a'), 'account_stays_frozen_after_requeue');

  -- Claim -> mark_failed -> operator requeue with verified_upstream_deleted=true -> claim -> finalize_local_deletion
  SET LOCAL ROLE mindtrace_deletion_worker;
  claim3 := mindtrace_deletion.claim_task(del2, op3, 120);
  PERFORM pg_temp.assert_true(claim3->>'taskVersion' = '8' AND claim3->>'leaseEpoch' = '3', 'claim3_ok');
  fail1 := mindtrace_deletion.mark_failed(del2, 8, 3, op3, 'upstream_auth_error');
  PERFORM pg_temp.assert_true(fail1->>'state' = 'failed' AND fail1->>'taskVersion' = '9', 'fail1_ok');
  RESET ROLE;

  SET LOCAL ROLE mindtrace_deletion_operator;
  requeue2 := mindtrace_deletion.requeue_for_audited_retry(del2, 9, 'failed', true);
  PERFORM pg_temp.assert_true(requeue2->>'state' = 'retry_wait' AND requeue2->>'upstreamStatus' = 'verified_deleted' AND requeue2->>'taskVersion' = '10', 'requeue2_ok');
  RESET ROLE;

  SET LOCAL ROLE mindtrace_deletion_worker;
  claim4 := mindtrace_deletion.claim_task(del2, op4, 120);
  PERFORM pg_temp.assert_true(claim4->>'taskVersion' = '11' AND claim4->>'leaseEpoch' = '4' AND claim4->>'upstreamStatus' = 'verified_deleted', 'claim4_ok');
  fin1 := mindtrace_deletion.finalize_local_deletion(del2, 11, 4, op4);
  PERFORM pg_temp.assert_true(fin1->>'state' = 'completed' AND fin1->>'upstreamStatus' = 'verified_deleted' AND fin1->>'taskVersion' = '12', 'fin1_ok');
  RESET ROLE;

  -- Operator post-completion audit confirms accountExists=false
  SET LOCAL ROLE mindtrace_deletion_operator;
  audit_done := mindtrace_deletion.inspect_task_audit(del2);
  PERFORM pg_temp.assert_true(audit_done->>'state' = 'completed' AND NOT (audit_done->>'accountExists')::boolean, 'audit_completed_no_account');
  RESET ROLE;

  -- Verify FORCE RLS 8-table cascade physical deletion for A, and zero collateral damage to B
  PERFORM pg_temp.assert_true(NOT EXISTS (SELECT FROM mindtrace.accounts WHERE app_user_id = 'fictional-del-a'), 'cascade_1_accounts_a_gone');
  PERFORM pg_temp.assert_true(NOT EXISTS (SELECT FROM mindtrace.auth_identities WHERE app_user_id = 'fictional-del-a'), 'cascade_2_identities_a_gone');
  PERFORM pg_temp.assert_true(NOT EXISTS (SELECT FROM mindtrace.product_consents WHERE app_user_id = 'fictional-del-a'), 'cascade_3_product_consents_a_gone');
  PERFORM pg_temp.assert_true(NOT EXISTS (SELECT FROM mindtrace.ai_processing_consents WHERE app_user_id = 'fictional-del-a'), 'cascade_4_ai_consents_a_gone');
  PERFORM pg_temp.assert_true(NOT EXISTS (SELECT FROM mindtrace.journal_entries WHERE app_user_id = 'fictional-del-a'), 'cascade_5_journals_a_gone');
  PERFORM pg_temp.assert_true(NOT EXISTS (SELECT FROM mindtrace_feedback.entries WHERE app_user_id = 'fictional-del-a'), 'cascade_6_feedback_a_gone');
  PERFORM pg_temp.assert_true(NOT EXISTS (SELECT FROM mindtrace_auth.sessions WHERE app_user_id = 'fictional-del-a'), 'cascade_7_sessions_a_gone');
  PERFORM pg_temp.assert_true((SELECT count(*) = 1 FROM mindtrace_auth.session_credentials), 'cascade_8_credentials_only_b_left');
  PERFORM pg_temp.assert_true((SELECT app_user_id IS NULL AND state = 'completed' FROM mindtrace_deletion.tasks WHERE deletion_id = del2), 'task_on_delete_set_null');

  PERFORM pg_temp.assert_true(EXISTS (SELECT FROM mindtrace.accounts WHERE app_user_id = 'fictional-del-b'), 'b_accounts_intact');
  PERFORM pg_temp.assert_true(EXISTS (SELECT FROM mindtrace.auth_identities WHERE app_user_id = 'fictional-del-b'), 'b_identities_intact');
  PERFORM pg_temp.assert_true(EXISTS (SELECT FROM mindtrace.product_consents WHERE app_user_id = 'fictional-del-b'), 'b_product_consents_intact');
  PERFORM pg_temp.assert_true(EXISTS (SELECT FROM mindtrace.ai_processing_consents WHERE app_user_id = 'fictional-del-b'), 'b_ai_consents_intact');
  PERFORM pg_temp.assert_true(EXISTS (SELECT FROM mindtrace.journal_entries WHERE app_user_id = 'fictional-del-b'), 'b_journals_intact');
  PERFORM pg_temp.assert_true(EXISTS (SELECT FROM mindtrace_feedback.entries WHERE app_user_id = 'fictional-del-b'), 'b_feedback_intact');
  PERFORM pg_temp.assert_true(EXISTS (SELECT FROM mindtrace_auth.sessions WHERE app_user_id = 'fictional-del-b'), 'b_sessions_intact');
END;
$lifecycle$;

-- Cleanup fictional test rows so subsequent concurrency tests start from empty tables
DELETE FROM mindtrace_deletion.tasks;
DELETE FROM mindtrace.accounts WHERE app_user_id = 'fictional-del-b';
SELECT pg_temp.assert_true(
  NOT EXISTS (SELECT FROM mindtrace.accounts)
  AND NOT EXISTS (SELECT FROM mindtrace_deletion.tasks),
  'sql_test_cleanup_complete'
);

\echo DELETION_SQL_TESTS_PASSED
