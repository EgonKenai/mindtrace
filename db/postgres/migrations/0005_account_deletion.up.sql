-- Explicit administrator psql only; migration_sha256 must name this exact file.
-- Draft P1-C account deletion migration: double state machine, RLS, 0001 forward compatibility.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SELECT pg_catalog.pg_advisory_xact_lock(682104001);

DO $guard$
BEGIN
  IF current_setting('server_version_num')::integer < 160000
    OR current_setting('server_encoding') <> 'UTF8'
    OR NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user)
    OR (SELECT max(version) FROM mindtrace_meta.schema_migrations) IS DISTINCT FROM 4::bigint
    OR NOT EXISTS (SELECT FROM mindtrace_meta.schema_migrations WHERE version = 1
      AND checksum = '18a7457cc71f15e7969806ade3053be8ba091c6f8cabf031ccde5af87cd5d87d')
    OR NOT EXISTS (SELECT FROM mindtrace_meta.schema_migrations WHERE version = 2
      AND checksum = '16b7e889d45c4217f6c12185b35bb10ac5681fc3201ec91ce691bc69e5293693')
    OR NOT EXISTS (SELECT FROM mindtrace_meta.schema_migrations WHERE version = 3
      AND checksum = '05a606421de6463e2ff6fa6c763a18bb0d1ed2e621ba9a687610c071b2d41efa')
    OR NOT EXISTS (SELECT FROM mindtrace_meta.schema_migrations WHERE version = 4
      AND checksum = 'f7c24deba075a1051554493f59e75c967e01da9cf60d33173d281329b58f2300')
    OR EXISTS (SELECT FROM pg_roles WHERE rolname IN (
      'mindtrace_deletion_owner',
      'mindtrace_deletion_worker',
      'mindtrace_deletion_operator'
    )) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'DELETION_MIGRATION_REJECTED';
  END IF;
END;
$guard$;

-- Dedicated non-login roles: owner (definer only), worker group, and operator audit group.
CREATE ROLE mindtrace_deletion_owner
  NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE mindtrace_deletion_worker
  NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE mindtrace_deletion_operator
  NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;

CREATE SCHEMA mindtrace_deletion AUTHORIZATION mindtrace_deletion_owner;
REVOKE ALL ON SCHEMA mindtrace_deletion
  FROM PUBLIC, mindtrace_app, mindtrace_identity, mindtrace_auth_gateway,
    mindtrace_auth_worker, mindtrace_auth_executor, mindtrace_feedback_owner,
    mindtrace_deletion_worker, mindtrace_deletion_operator;

-- Core & auth schema cross-table minimal privileges and FORCE RLS policies (tables 1-5, 7-8).
SET LOCAL ROLE mindtrace_owner;

-- Forward compatibility with 0001: revoke direct accounts.status updates from mindtrace_app.
REVOKE UPDATE ON mindtrace.accounts FROM mindtrace_app;
GRANT UPDATE (locale, time_zone, display_name, safety_region, adult_confirmed_at_seconds, adult_confirmed_at_nanoseconds)
  ON mindtrace.accounts TO mindtrace_app;

GRANT USAGE ON SCHEMA mindtrace TO mindtrace_deletion_owner;
GRANT USAGE ON TYPE mindtrace.app_user_id TO mindtrace_deletion_owner;
GRANT EXECUTE ON FUNCTION mindtrace.instant_to_timestamp(bigint, integer), mindtrace.valid_time_zone(text) TO mindtrace_deletion_owner;
GRANT REFERENCES (app_user_id) ON mindtrace.accounts TO mindtrace_deletion_owner;
GRANT SELECT (app_user_id, status), UPDATE (status), DELETE ON mindtrace.accounts TO mindtrace_deletion_owner;
GRANT SELECT (identity_id, app_user_id, provider, issuer, subject), DELETE ON mindtrace.auth_identities TO mindtrace_deletion_owner;
GRANT SELECT (app_user_id), DELETE ON mindtrace.product_consents TO mindtrace_deletion_owner;
GRANT SELECT (app_user_id), DELETE ON mindtrace.ai_processing_consents TO mindtrace_deletion_owner;
GRANT SELECT (app_user_id, entry_id), DELETE ON mindtrace.journal_entries TO mindtrace_deletion_owner;

CREATE POLICY deletion_accounts_select ON mindtrace.accounts FOR SELECT TO mindtrace_deletion_owner USING (true);
CREATE POLICY deletion_accounts_update ON mindtrace.accounts FOR UPDATE TO mindtrace_deletion_owner USING (true) WITH CHECK (true);
CREATE POLICY deletion_accounts_delete ON mindtrace.accounts FOR DELETE TO mindtrace_deletion_owner USING (true);
CREATE POLICY deletion_identities_select ON mindtrace.auth_identities FOR SELECT TO mindtrace_deletion_owner USING (true);
CREATE POLICY deletion_identities_delete ON mindtrace.auth_identities FOR DELETE TO mindtrace_deletion_owner USING (true);
CREATE POLICY deletion_product_consents_select ON mindtrace.product_consents FOR SELECT TO mindtrace_deletion_owner USING (true);
CREATE POLICY deletion_product_consents_delete ON mindtrace.product_consents FOR DELETE TO mindtrace_deletion_owner USING (true);
CREATE POLICY deletion_ai_consents_select ON mindtrace.ai_processing_consents FOR SELECT TO mindtrace_deletion_owner USING (true);
CREATE POLICY deletion_ai_consents_delete ON mindtrace.ai_processing_consents FOR DELETE TO mindtrace_deletion_owner USING (true);
CREATE POLICY deletion_journals_select ON mindtrace.journal_entries FOR SELECT TO mindtrace_deletion_owner USING (true);
CREATE POLICY deletion_journals_delete ON mindtrace.journal_entries FOR DELETE TO mindtrace_deletion_owner USING (true);

GRANT USAGE ON SCHEMA mindtrace_auth TO mindtrace_deletion_owner;
GRANT SELECT (session_id, app_user_id, revoked_at, version), UPDATE (revoked_at, version), DELETE
  ON mindtrace_auth.sessions TO mindtrace_deletion_owner;
-- Deliberately omits ciphertext/nonce/auth_tag/token_fingerprint: deletion never reads auth secrets.
GRANT SELECT (session_id), DELETE ON mindtrace_auth.session_credentials TO mindtrace_deletion_owner;

CREATE POLICY deletion_sessions_select ON mindtrace_auth.sessions FOR SELECT TO mindtrace_deletion_owner USING (true);
CREATE POLICY deletion_sessions_update ON mindtrace_auth.sessions FOR UPDATE TO mindtrace_deletion_owner USING (true) WITH CHECK (true);
CREATE POLICY deletion_sessions_delete ON mindtrace_auth.sessions FOR DELETE TO mindtrace_deletion_owner USING (true);
CREATE POLICY deletion_credentials_select ON mindtrace_auth.session_credentials FOR SELECT TO mindtrace_deletion_owner USING (true);
CREATE POLICY deletion_credentials_delete ON mindtrace_auth.session_credentials FOR DELETE TO mindtrace_deletion_owner USING (true);

RESET ROLE;

-- Feedback schema cross-table minimal privileges and FORCE RLS policies (table 6).
SET LOCAL ROLE mindtrace_feedback_owner;
GRANT USAGE ON SCHEMA mindtrace_feedback TO mindtrace_deletion_owner;
-- Deliberately omits result/metadata: deletion only invalidates in-flight states and deletes rows.
GRANT SELECT (app_user_id, entry_id, revision, state), UPDATE (state, updated_at), DELETE
  ON mindtrace_feedback.entries TO mindtrace_deletion_owner;

CREATE POLICY deletion_feedback_select ON mindtrace_feedback.entries FOR SELECT TO mindtrace_deletion_owner USING (true);
CREATE POLICY deletion_feedback_update ON mindtrace_feedback.entries FOR UPDATE TO mindtrace_deletion_owner USING (true) WITH CHECK (true);
CREATE POLICY deletion_feedback_delete ON mindtrace_feedback.entries FOR DELETE TO mindtrace_deletion_owner USING (true);
RESET ROLE;

-- Deletion schema objects owned exclusively by mindtrace_deletion_owner.
SET LOCAL ROLE mindtrace_deletion_owner;

ALTER DEFAULT PRIVILEGES IN SCHEMA mindtrace_deletion REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA mindtrace_deletion REVOKE ALL ON TABLES FROM PUBLIC;

-- Zero PII: never stores email, subject, journal note, token, ciphertext, or raw upstream error text.
CREATE TABLE mindtrace_deletion.tasks (
  deletion_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  app_user_id mindtrace.app_user_id REFERENCES mindtrace.accounts(app_user_id) ON DELETE SET NULL,
  state text NOT NULL CHECK (state IN (
    'requested', 'processing', 'retry_wait', 'reconciliation_required', 'failed', 'completed', 'cancelled'
  )),
  requested_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  scheduled_at timestamptz(6) NOT NULL,
  retry_deadline timestamptz(6) NOT NULL,
  next_attempt_at timestamptz(6),
  task_version bigint NOT NULL DEFAULT 1 CHECK (task_version > 0),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  lease_epoch bigint NOT NULL DEFAULT 0 CHECK (lease_epoch >= 0),
  lease_until timestamptz(6),
  active_operation_id uuid,
  upstream_status text NOT NULL DEFAULT 'pending' CHECK (upstream_status IN (
    'pending', 'delete_dispatched', 'verified_deleted', 'reconciliation_required'
  )),
  last_error_category text CHECK (last_error_category IS NULL OR last_error_category IN (
    'upstream_rate_limited',
    'upstream_transient_network',
    'upstream_timeout',
    'upstream_server_error',
    'upstream_response_interrupted',
    'upstream_auth_error',
    'upstream_invalid_config',
    'upstream_invalid_parameter',
    'upstream_reconciliation_mismatch',
    'local_commit_uncertain',
    'retry_budget_exhausted',
    'retry_deadline_exceeded'
  )),
  completed_at timestamptz(6),
  cancelled_at timestamptz(6),
  updated_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  CHECK (isfinite(requested_at) AND isfinite(scheduled_at) AND isfinite(retry_deadline) AND isfinite(updated_at)),
  CHECK (scheduled_at = requested_at + interval '30 days'),
  CHECK (retry_deadline >= scheduled_at + interval '14 days'),
  CHECK (next_attempt_at IS NULL OR isfinite(next_attempt_at)),
  CHECK (lease_until IS NULL OR isfinite(lease_until)),
  CHECK (completed_at IS NULL OR (isfinite(completed_at) AND completed_at >= requested_at)),
  CHECK (cancelled_at IS NULL OR (isfinite(cancelled_at) AND cancelled_at >= requested_at AND cancelled_at < scheduled_at)),
  CHECK (state <> 'completed' OR (
    app_user_id IS NULL
    AND completed_at IS NOT NULL
    AND cancelled_at IS NULL
    AND upstream_status = 'verified_deleted'
    AND lease_until IS NULL
    AND active_operation_id IS NULL
    AND next_attempt_at IS NULL
  )),
  CHECK (state <> 'cancelled' OR (
    cancelled_at IS NOT NULL
    AND completed_at IS NULL
    AND attempt_count = 0
    AND lease_epoch = 0
    AND upstream_status = 'pending'
    AND lease_until IS NULL
    AND active_operation_id IS NULL
    AND next_attempt_at IS NULL
  )),
  CHECK (state <> 'processing' OR (
    app_user_id IS NOT NULL
    AND completed_at IS NULL
    AND cancelled_at IS NULL
    AND lease_until IS NOT NULL
    AND active_operation_id IS NOT NULL
    AND attempt_count > 0
    AND lease_epoch > 0
  )),
  CHECK (state NOT IN ('requested', 'retry_wait', 'reconciliation_required', 'failed') OR (
    app_user_id IS NOT NULL
    AND completed_at IS NULL
    AND cancelled_at IS NULL
    AND lease_until IS NULL
    AND active_operation_id IS NULL
  )),
  CHECK (state NOT IN ('requested', 'retry_wait') OR next_attempt_at IS NOT NULL),
  CHECK (state <> 'requested' OR (
    attempt_count = 0
    AND lease_epoch = 0
    AND upstream_status = 'pending'
    AND next_attempt_at = scheduled_at
  ))
);

CREATE UNIQUE INDEX deletion_tasks_one_unresolved_per_account_idx
  ON mindtrace_deletion.tasks (app_user_id)
  WHERE state IN ('requested', 'processing', 'retry_wait', 'reconciliation_required', 'failed');

CREATE INDEX deletion_tasks_due_idx
  ON mindtrace_deletion.tasks (next_attempt_at, deletion_id)
  WHERE state IN ('requested', 'retry_wait');

CREATE INDEX deletion_tasks_expired_lease_idx
  ON mindtrace_deletion.tasks (lease_until, deletion_id)
  WHERE state = 'processing';

ALTER TABLE mindtrace_deletion.tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE mindtrace_deletion.tasks FORCE ROW LEVEL SECURITY;
CREATE POLICY deletion_tasks_owner ON mindtrace_deletion.tasks
  TO mindtrace_deletion_owner USING (true) WITH CHECK (true);

-- 1. User-facing: request deletion (global lock order: accounts -> sessions -> credentials -> feedback -> tasks).
CREATE FUNCTION mindtrace_deletion.request_deletion(target_user_id mindtrace.app_user_id)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $fn$
DECLARE
  account_status text;
  now_ts timestamptz(6);
  sched_ts timestamptz(6);
  task_row mindtrace_deletion.tasks;
BEGIN
  IF target_user_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'DELETION_INVALID_ARGUMENT';
  END IF;
  SELECT status INTO account_status FROM mindtrace.accounts WHERE app_user_id = target_user_id FOR UPDATE;
  IF NOT FOUND OR account_status <> 'active' THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'DELETION_REQUEST_REJECTED';
  END IF;
  IF EXISTS (
    SELECT 1 FROM mindtrace_deletion.tasks
    WHERE app_user_id = target_user_id
      AND state IN ('requested', 'processing', 'retry_wait', 'reconciliation_required', 'failed')
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'DELETION_TASK_ALREADY_ACTIVE';
  END IF;

  now_ts := clock_timestamp();
  sched_ts := now_ts + interval '30 days';

  UPDATE mindtrace.accounts SET status = 'deletion_requested' WHERE app_user_id = target_user_id;

  UPDATE mindtrace_auth.sessions
    SET revoked_at = coalesce(revoked_at, now_ts), version = version + 1
    WHERE app_user_id = target_user_id;
  DELETE FROM mindtrace_auth.session_credentials
    WHERE session_id IN (SELECT session_id FROM mindtrace_auth.sessions WHERE app_user_id = target_user_id);

  UPDATE mindtrace_feedback.entries
    SET state = 'uncertain', updated_at = now_ts
    WHERE app_user_id = target_user_id AND state IN ('claimed', 'dispatched');

  INSERT INTO mindtrace_deletion.tasks (
    app_user_id, state, requested_at, scheduled_at, retry_deadline, next_attempt_at, updated_at
  ) VALUES (
    target_user_id, 'requested', now_ts, sched_ts, sched_ts + interval '14 days', sched_ts, now_ts
  ) RETURNING * INTO task_row;

  RETURN jsonb_build_object(
    'deletionId', task_row.deletion_id,
    'state', task_row.state,
    'requestedAt', task_row.requested_at::text,
    'scheduledAt', task_row.scheduled_at::text,
    'taskVersion', task_row.task_version::text
  );
END;
$fn$;

-- 2. User-facing: cancel deletion during cooling-off period before any claim (requires re-auth at gateway).
CREATE FUNCTION mindtrace_deletion.cancel_deletion(
  target_user_id mindtrace.app_user_id,
  target_deletion_id uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $fn$
DECLARE
  account_status text;
  task_row mindtrace_deletion.tasks;
  now_ts timestamptz(6);
BEGIN
  IF target_user_id IS NULL OR target_deletion_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'DELETION_INVALID_ARGUMENT';
  END IF;
  SELECT status INTO account_status FROM mindtrace.accounts WHERE app_user_id = target_user_id FOR UPDATE;
  IF NOT FOUND OR account_status <> 'deletion_requested' THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'DELETION_CANCEL_REJECTED';
  END IF;

  SELECT * INTO task_row
    FROM mindtrace_deletion.tasks
    WHERE deletion_id = target_deletion_id AND app_user_id = target_user_id
    FOR UPDATE;
  now_ts := clock_timestamp();
  IF NOT FOUND OR task_row.state <> 'requested' OR task_row.attempt_count <> 0
    OR task_row.lease_epoch <> 0 OR now_ts >= task_row.scheduled_at THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'DELETION_CANCEL_CONFLICT';
  END IF;

  PERFORM pg_catalog.set_config('mindtrace.deletion_cancel_txid', pg_catalog.pg_current_xact_id()::text, true);
  PERFORM pg_catalog.set_config('mindtrace.deletion_cancel_user', target_user_id::text, true);
  UPDATE mindtrace.accounts SET status = 'active' WHERE app_user_id = target_user_id;
  PERFORM pg_catalog.set_config('mindtrace.deletion_cancel_txid', '', true);
  PERFORM pg_catalog.set_config('mindtrace.deletion_cancel_user', '', true);

  UPDATE mindtrace_deletion.tasks
    SET state = 'cancelled',
      cancelled_at = now_ts,
      next_attempt_at = NULL,
      task_version = task_version + 1,
      updated_at = now_ts
    WHERE deletion_id = task_row.deletion_id
    RETURNING * INTO task_row;

  RETURN jsonb_build_object(
    'deletionId', task_row.deletion_id,
    'state', task_row.state,
    'cancelledAt', task_row.cancelled_at::text,
    'taskVersion', task_row.task_version::text
  );
END;
$fn$;

-- 3. User-facing: read-only status query for current account's unresolved deletion task.
CREATE FUNCTION mindtrace_deletion.get_account_deletion_status(target_user_id mindtrace.app_user_id)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $fn$
DECLARE
  task_row mindtrace_deletion.tasks;
  now_ts timestamptz(6);
BEGIN
  IF target_user_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'DELETION_INVALID_ARGUMENT';
  END IF;
  SELECT * INTO task_row
    FROM mindtrace_deletion.tasks
    WHERE app_user_id = target_user_id
      AND state IN ('requested', 'processing', 'retry_wait', 'reconciliation_required', 'failed')
    ORDER BY requested_at DESC
    LIMIT 1;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('hasActiveRequest', false);
  END IF;
  now_ts := clock_timestamp();
  RETURN jsonb_build_object(
    'hasActiveRequest', true,
    'deletionId', task_row.deletion_id,
    'state', task_row.state,
    'requestedAt', task_row.requested_at::text,
    'scheduledAt', task_row.scheduled_at::text,
    'taskVersion', task_row.task_version::text,
    'canCancel', (
      task_row.state = 'requested'
      AND task_row.attempt_count = 0
      AND task_row.lease_epoch = 0
      AND now_ts < task_row.scheduled_at
    )
  );
END;
$fn$;

-- 4. Worker-facing: lock-free, PII-free due candidate listing.
CREATE FUNCTION mindtrace_deletion.list_due_candidates(limit_count integer)
RETURNS TABLE (deletion_id uuid) LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $fn$
DECLARE
  now_ts timestamptz(6) := clock_timestamp();
BEGIN
  IF limit_count IS NULL OR limit_count NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'DELETION_INVALID_ARGUMENT';
  END IF;
  RETURN QUERY
    SELECT t.deletion_id
    FROM mindtrace_deletion.tasks t
    WHERE (t.state IN ('requested', 'retry_wait') AND t.next_attempt_at <= now_ts)
      OR (t.state = 'processing' AND t.lease_until <= now_ts)
    ORDER BY coalesce(t.next_attempt_at, t.lease_until) ASC, t.deletion_id ASC
    LIMIT limit_count;
END;
$fn$;

-- 5. Worker-facing: atomic claim (locks accounts first, then tasks; fences via task_version & lease_epoch).
CREATE FUNCTION mindtrace_deletion.claim_task(
  target_deletion_id uuid,
  op_id uuid,
  lease_seconds integer
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $fn$
DECLARE
  target_user_id mindtrace.app_user_id;
  account_status text;
  task_row mindtrace_deletion.tasks;
  identities_json jsonb;
  now_ts timestamptz(6);
BEGIN
  IF target_deletion_id IS NULL OR op_id IS NULL OR lease_seconds IS NULL
    OR lease_seconds NOT BETWEEN 30 AND 900 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'DELETION_INVALID_ARGUMENT';
  END IF;

  -- Lock-free scope lookup of FK target before acquiring global lock order (accounts -> tasks).
  SELECT app_user_id INTO target_user_id FROM mindtrace_deletion.tasks WHERE deletion_id = target_deletion_id;
  IF NOT FOUND OR target_user_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'DELETION_CLAIM_CONFLICT';
  END IF;

  SELECT status INTO account_status FROM mindtrace.accounts WHERE app_user_id = target_user_id FOR UPDATE;
  IF NOT FOUND OR account_status <> 'deletion_requested' THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'DELETION_CLAIM_CONFLICT';
  END IF;

  SELECT * INTO task_row
    FROM mindtrace_deletion.tasks
    WHERE deletion_id = target_deletion_id AND app_user_id = target_user_id
    FOR UPDATE;
  now_ts := clock_timestamp();
  IF NOT FOUND
    OR now_ts < task_row.scheduled_at
    OR now_ts > task_row.retry_deadline
    OR task_row.attempt_count >= 9
    OR NOT (
      (task_row.state IN ('requested', 'retry_wait') AND task_row.next_attempt_at <= now_ts)
      OR (task_row.state = 'processing' AND task_row.lease_until <= now_ts)
    ) THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'DELETION_CLAIM_CONFLICT';
  END IF;

  UPDATE mindtrace_deletion.tasks
    SET state = 'processing',
      attempt_count = task_row.attempt_count + 1,
      lease_epoch = task_row.lease_epoch + 1,
      task_version = task_row.task_version + 1,
      lease_until = now_ts + (lease_seconds * interval '1 second'),
      active_operation_id = op_id,
      next_attempt_at = NULL,
      updated_at = now_ts
    WHERE deletion_id = task_row.deletion_id
    RETURNING * INTO task_row;

  SELECT coalesce(
    jsonb_agg(jsonb_build_object('provider', i.provider, 'issuer', i.issuer, 'subject', i.subject) ORDER BY i.identity_id),
    '[]'::jsonb
  ) INTO identities_json
  FROM mindtrace.auth_identities i
  WHERE i.app_user_id = target_user_id;

  RETURN jsonb_build_object(
    'deletionId', task_row.deletion_id,
    'state', task_row.state,
    'taskVersion', task_row.task_version::text,
    'leaseEpoch', task_row.lease_epoch::text,
    'attemptCount', task_row.attempt_count,
    'upstreamStatus', task_row.upstream_status,
    'leaseUntil', task_row.lease_until::text,
    'identities', identities_json
  );
END;
$fn$;

-- 6. Worker-facing: record upstream DeleteUsers dispatch before/during external call.
CREATE FUNCTION mindtrace_deletion.mark_upstream_dispatched(
  target_deletion_id uuid,
  expected_version bigint,
  expected_lease_epoch bigint,
  op_id uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $fn$
DECLARE
  target_user_id mindtrace.app_user_id;
  task_row mindtrace_deletion.tasks;
  now_ts timestamptz(6);
BEGIN
  IF target_deletion_id IS NULL OR expected_version IS NULL OR expected_lease_epoch IS NULL OR op_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'DELETION_INVALID_ARGUMENT';
  END IF;

  SELECT app_user_id INTO target_user_id FROM mindtrace_deletion.tasks WHERE deletion_id = target_deletion_id;
  IF NOT FOUND OR target_user_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'DELETION_FENCING_CONFLICT';
  END IF;
  PERFORM 1 FROM mindtrace.accounts WHERE app_user_id = target_user_id AND status = 'deletion_requested' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'DELETION_FENCING_CONFLICT';
  END IF;

  now_ts := clock_timestamp();
  UPDATE mindtrace_deletion.tasks
    SET upstream_status = 'delete_dispatched',
      task_version = task_version + 1,
      updated_at = now_ts
    WHERE deletion_id = target_deletion_id
      AND app_user_id = target_user_id
      AND state = 'processing'
      AND task_version = expected_version
      AND lease_epoch = expected_lease_epoch
      AND active_operation_id = op_id
      AND lease_until > now_ts
    RETURNING * INTO task_row;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'DELETION_FENCING_CONFLICT';
  END IF;

  RETURN jsonb_build_object(
    'deletionId', task_row.deletion_id,
    'state', task_row.state,
    'upstreamStatus', task_row.upstream_status,
    'taskVersion', task_row.task_version::text
  );
END;
$fn$;

-- 7. Worker-facing: halt automatic DeleteUsers retries when upstream/local outcome is unknown.
CREATE FUNCTION mindtrace_deletion.mark_reconciliation_required(
  target_deletion_id uuid,
  expected_version bigint,
  expected_lease_epoch bigint,
  op_id uuid,
  error_category text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $fn$
DECLARE
  target_user_id mindtrace.app_user_id;
  task_row mindtrace_deletion.tasks;
  now_ts timestamptz(6);
BEGIN
  IF target_deletion_id IS NULL OR expected_version IS NULL OR expected_lease_epoch IS NULL
    OR op_id IS NULL OR error_category IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'DELETION_INVALID_ARGUMENT';
  END IF;

  SELECT app_user_id INTO target_user_id FROM mindtrace_deletion.tasks WHERE deletion_id = target_deletion_id;
  IF NOT FOUND OR target_user_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'DELETION_FENCING_CONFLICT';
  END IF;
  PERFORM 1 FROM mindtrace.accounts WHERE app_user_id = target_user_id AND status = 'deletion_requested' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'DELETION_FENCING_CONFLICT';
  END IF;

  now_ts := clock_timestamp();
  UPDATE mindtrace_deletion.tasks
    SET state = 'reconciliation_required',
      upstream_status = 'reconciliation_required',
      last_error_category = error_category,
      lease_until = NULL,
      active_operation_id = NULL,
      next_attempt_at = NULL,
      task_version = task_version + 1,
      updated_at = now_ts
    WHERE deletion_id = target_deletion_id
      AND app_user_id = target_user_id
      AND state = 'processing'
      AND task_version = expected_version
      AND lease_epoch = expected_lease_epoch
      AND active_operation_id = op_id
    RETURNING * INTO task_row;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'DELETION_FENCING_CONFLICT';
  END IF;

  RETURN jsonb_build_object(
    'deletionId', task_row.deletion_id,
    'state', task_row.state,
    'upstreamStatus', task_row.upstream_status,
    'lastErrorCategory', task_row.last_error_category,
    'taskVersion', task_row.task_version::text
  );
END;
$fn$;

-- 8. Worker-facing: schedule retry for safe transient errors, or fail when budget/deadline exhausted.
CREATE FUNCTION mindtrace_deletion.schedule_retry(
  target_deletion_id uuid,
  expected_version bigint,
  expected_lease_epoch bigint,
  op_id uuid,
  next_retry_at timestamptz,
  error_category text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $fn$
DECLARE
  target_user_id mindtrace.app_user_id;
  task_row mindtrace_deletion.tasks;
  now_ts timestamptz(6);
BEGIN
  IF target_deletion_id IS NULL OR expected_version IS NULL OR expected_lease_epoch IS NULL
    OR op_id IS NULL OR next_retry_at IS NULL OR NOT isfinite(next_retry_at) OR error_category IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'DELETION_INVALID_ARGUMENT';
  END IF;

  SELECT app_user_id INTO target_user_id FROM mindtrace_deletion.tasks WHERE deletion_id = target_deletion_id;
  IF NOT FOUND OR target_user_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'DELETION_FENCING_CONFLICT';
  END IF;
  PERFORM 1 FROM mindtrace.accounts WHERE app_user_id = target_user_id AND status = 'deletion_requested' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'DELETION_FENCING_CONFLICT';
  END IF;

  SELECT * INTO task_row
    FROM mindtrace_deletion.tasks
    WHERE deletion_id = target_deletion_id
      AND app_user_id = target_user_id
      AND state = 'processing'
      AND task_version = expected_version
      AND lease_epoch = expected_lease_epoch
      AND active_operation_id = op_id
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'DELETION_FENCING_CONFLICT';
  END IF;

  now_ts := clock_timestamp();
  IF next_retry_at <= now_ts THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'DELETION_INVALID_RETRY_TIME';
  END IF;

  IF task_row.attempt_count >= 9 OR next_retry_at > task_row.retry_deadline THEN
    UPDATE mindtrace_deletion.tasks
      SET state = 'failed',
        last_error_category = CASE
          WHEN task_row.attempt_count >= 9 THEN 'retry_budget_exhausted'
          ELSE 'retry_deadline_exceeded'
        END,
        lease_until = NULL,
        active_operation_id = NULL,
        next_attempt_at = NULL,
        task_version = task_version + 1,
        updated_at = now_ts
      WHERE deletion_id = task_row.deletion_id
      RETURNING * INTO task_row;
  ELSE
    UPDATE mindtrace_deletion.tasks
      SET state = 'retry_wait',
        last_error_category = error_category,
        lease_until = NULL,
        active_operation_id = NULL,
        next_attempt_at = next_retry_at,
        task_version = task_version + 1,
        updated_at = now_ts
      WHERE deletion_id = task_row.deletion_id
      RETURNING * INTO task_row;
  END IF;

  RETURN jsonb_build_object(
    'deletionId', task_row.deletion_id,
    'state', task_row.state,
    'nextAttemptAt', task_row.next_attempt_at::text,
    'lastErrorCategory', task_row.last_error_category,
    'taskVersion', task_row.task_version::text
  );
END;
$fn$;

-- 9. Worker-facing: mark permanent error (account stays frozen as deletion_requested).
CREATE FUNCTION mindtrace_deletion.mark_failed(
  target_deletion_id uuid,
  expected_version bigint,
  expected_lease_epoch bigint,
  op_id uuid,
  error_category text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $fn$
DECLARE
  target_user_id mindtrace.app_user_id;
  task_row mindtrace_deletion.tasks;
  now_ts timestamptz(6);
BEGIN
  IF target_deletion_id IS NULL OR expected_version IS NULL OR expected_lease_epoch IS NULL
    OR op_id IS NULL OR error_category IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'DELETION_INVALID_ARGUMENT';
  END IF;

  SELECT app_user_id INTO target_user_id FROM mindtrace_deletion.tasks WHERE deletion_id = target_deletion_id;
  IF NOT FOUND OR target_user_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'DELETION_FENCING_CONFLICT';
  END IF;
  PERFORM 1 FROM mindtrace.accounts WHERE app_user_id = target_user_id AND status = 'deletion_requested' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'DELETION_FENCING_CONFLICT';
  END IF;

  now_ts := clock_timestamp();
  UPDATE mindtrace_deletion.tasks
    SET state = 'failed',
      last_error_category = error_category,
      lease_until = NULL,
      active_operation_id = NULL,
      next_attempt_at = NULL,
      task_version = task_version + 1,
      updated_at = now_ts
    WHERE deletion_id = target_deletion_id
      AND app_user_id = target_user_id
      AND state = 'processing'
      AND task_version = expected_version
      AND lease_epoch = expected_lease_epoch
      AND active_operation_id = op_id
    RETURNING * INTO task_row;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'DELETION_FENCING_CONFLICT';
  END IF;

  RETURN jsonb_build_object(
    'deletionId', task_row.deletion_id,
    'state', task_row.state,
    'lastErrorCategory', task_row.last_error_category,
    'taskVersion', task_row.task_version::text
  );
END;
$fn$;

-- 10. Worker-facing: finalize local physical deletion after upstream deletion is verified.
CREATE FUNCTION mindtrace_deletion.finalize_local_deletion(
  target_deletion_id uuid,
  expected_version bigint,
  expected_lease_epoch bigint,
  op_id uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $fn$
DECLARE
  target_user_id mindtrace.app_user_id;
  task_row mindtrace_deletion.tasks;
  now_ts timestamptz(6);
BEGIN
  IF target_deletion_id IS NULL OR expected_version IS NULL OR expected_lease_epoch IS NULL OR op_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'DELETION_INVALID_ARGUMENT';
  END IF;

  SELECT app_user_id INTO target_user_id FROM mindtrace_deletion.tasks WHERE deletion_id = target_deletion_id;
  IF NOT FOUND OR target_user_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'DELETION_FENCING_CONFLICT';
  END IF;

  PERFORM 1 FROM mindtrace.accounts WHERE app_user_id = target_user_id AND status = 'deletion_requested' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'DELETION_FENCING_CONFLICT';
  END IF;

  now_ts := clock_timestamp();
  SELECT * INTO task_row
    FROM mindtrace_deletion.tasks
    WHERE deletion_id = target_deletion_id
      AND app_user_id = target_user_id
      AND state = 'processing'
      AND task_version = expected_version
      AND lease_epoch = expected_lease_epoch
      AND active_operation_id = op_id
      AND lease_until > now_ts
      AND upstream_status IN ('delete_dispatched', 'verified_deleted')
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'DELETION_FENCING_CONFLICT';
  END IF;

  -- Transition task to completed and detach app_user_id before physical account cascade
  -- so processing CHECK (app_user_id IS NOT NULL) is preserved while atomic rollback still covers both.
  UPDATE mindtrace_deletion.tasks
    SET state = 'completed',
      app_user_id = NULL,
      upstream_status = 'verified_deleted',
      completed_at = now_ts,
      lease_until = NULL,
      active_operation_id = NULL,
      next_attempt_at = NULL,
      task_version = task_version + 1,
      updated_at = now_ts
    WHERE deletion_id = target_deletion_id
      AND app_user_id = target_user_id
    RETURNING * INTO task_row;
  IF NOT FOUND OR task_row.app_user_id IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'DELETION_FINALIZE_INVARIANT_FAILED';
  END IF;

  -- Physical deletion of account cascades to tables 2-8 and sets any prior cancelled tasks.app_user_id = NULL.
  DELETE FROM mindtrace.accounts WHERE app_user_id = target_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'DELETION_FINALIZE_INVARIANT_FAILED';
  END IF;

  PERFORM 1 FROM mindtrace_deletion.tasks WHERE deletion_id = target_deletion_id AND app_user_id IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'DELETION_FINALIZE_INVARIANT_FAILED';
  END IF;

  RETURN jsonb_build_object(
    'deletionId', task_row.deletion_id,
    'state', task_row.state,
    'upstreamStatus', task_row.upstream_status,
    'completedAt', task_row.completed_at::text,
    'taskVersion', task_row.task_version::text
  );
END;
$fn$;

-- 11. Operator-facing: read-only sanitized audit & unknown-commit verification by deletion_id.
CREATE FUNCTION mindtrace_deletion.inspect_task_audit(target_deletion_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $fn$
DECLARE
  task_row mindtrace_deletion.tasks;
  account_exists boolean := false;
BEGIN
  IF target_deletion_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'DELETION_INVALID_ARGUMENT';
  END IF;
  SELECT * INTO task_row FROM mindtrace_deletion.tasks WHERE deletion_id = target_deletion_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'DELETION_TASK_NOT_FOUND';
  END IF;
  IF task_row.app_user_id IS NOT NULL THEN
    SELECT EXISTS (SELECT 1 FROM mindtrace.accounts WHERE app_user_id = task_row.app_user_id)
      INTO account_exists;
  END IF;
  RETURN jsonb_build_object(
    'deletionId', task_row.deletion_id,
    'state', task_row.state,
    'upstreamStatus', task_row.upstream_status,
    'taskVersion', task_row.task_version::text,
    'attemptCount', task_row.attempt_count,
    'leaseEpoch', task_row.lease_epoch::text,
    'lastErrorCategory', task_row.last_error_category,
    'requestedAt', task_row.requested_at::text,
    'scheduledAt', task_row.scheduled_at::text,
    'retryDeadline', task_row.retry_deadline::text,
    'completedAt', task_row.completed_at::text,
    'cancelledAt', task_row.cancelled_at::text,
    'accountExists', account_exists
  );
END;
$fn$;

-- 12. Operator-facing: audited retry cycle restart from failed/reconciliation_required (never unfreezes account).
CREATE FUNCTION mindtrace_deletion.requeue_for_audited_retry(
  target_deletion_id uuid,
  expected_version bigint,
  expected_state text,
  verified_upstream_deleted boolean DEFAULT false
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $fn$
DECLARE
  target_user_id mindtrace.app_user_id;
  task_row mindtrace_deletion.tasks;
  now_ts timestamptz(6);
BEGIN
  IF target_deletion_id IS NULL OR expected_version IS NULL
    OR expected_state NOT IN ('failed', 'reconciliation_required')
    OR verified_upstream_deleted IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'DELETION_INVALID_ARGUMENT';
  END IF;

  SELECT app_user_id INTO target_user_id FROM mindtrace_deletion.tasks WHERE deletion_id = target_deletion_id;
  IF NOT FOUND OR target_user_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'DELETION_REQUEUE_CONFLICT';
  END IF;
  PERFORM 1 FROM mindtrace.accounts WHERE app_user_id = target_user_id AND status = 'deletion_requested' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'DELETION_REQUEUE_CONFLICT';
  END IF;

  now_ts := clock_timestamp();
  UPDATE mindtrace_deletion.tasks
    SET state = 'retry_wait',
      attempt_count = 0,
      retry_deadline = greatest(retry_deadline, now_ts + interval '7 days'),
      next_attempt_at = now_ts,
      upstream_status = CASE
        WHEN verified_upstream_deleted THEN 'verified_deleted'
        WHEN expected_state = 'reconciliation_required' THEN 'pending'
        ELSE upstream_status
      END,
      lease_until = NULL,
      active_operation_id = NULL,
      task_version = task_version + 1,
      updated_at = now_ts
    WHERE deletion_id = target_deletion_id
      AND app_user_id = target_user_id
      AND state = expected_state
      AND task_version = expected_version
    RETURNING * INTO task_row;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'DELETION_REQUEUE_CONFLICT';
  END IF;

  RETURN jsonb_build_object(
    'deletionId', task_row.deletion_id,
    'state', task_row.state,
    'upstreamStatus', task_row.upstream_status,
    'retryDeadline', task_row.retry_deadline::text,
    'taskVersion', task_row.task_version::text
  );
END;
$fn$;

-- Explicit ACL lock-down on all deletion schema objects.
REVOKE ALL ON ALL TABLES IN SCHEMA mindtrace_deletion
  FROM PUBLIC, mindtrace_app, mindtrace_identity, mindtrace_auth_gateway,
    mindtrace_auth_worker, mindtrace_auth_executor, mindtrace_feedback_owner,
    mindtrace_deletion_worker, mindtrace_deletion_operator;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA mindtrace_deletion
  FROM PUBLIC, mindtrace_app, mindtrace_identity, mindtrace_auth_gateway,
    mindtrace_auth_worker, mindtrace_auth_executor, mindtrace_feedback_owner,
    mindtrace_deletion_worker, mindtrace_deletion_operator;

GRANT USAGE ON SCHEMA mindtrace_deletion
  TO mindtrace_auth_gateway, mindtrace_deletion_worker, mindtrace_deletion_operator;

GRANT EXECUTE ON FUNCTION
  mindtrace_deletion.request_deletion(mindtrace.app_user_id),
  mindtrace_deletion.cancel_deletion(mindtrace.app_user_id, uuid),
  mindtrace_deletion.get_account_deletion_status(mindtrace.app_user_id)
  TO mindtrace_auth_gateway;

GRANT EXECUTE ON FUNCTION
  mindtrace_deletion.list_due_candidates(integer),
  mindtrace_deletion.claim_task(uuid, uuid, integer),
  mindtrace_deletion.mark_upstream_dispatched(uuid, bigint, bigint, uuid),
  mindtrace_deletion.mark_reconciliation_required(uuid, bigint, bigint, uuid, text),
  mindtrace_deletion.schedule_retry(uuid, bigint, bigint, uuid, timestamptz, text),
  mindtrace_deletion.mark_failed(uuid, bigint, bigint, uuid, text),
  mindtrace_deletion.finalize_local_deletion(uuid, bigint, bigint, uuid)
  TO mindtrace_deletion_worker;

GRANT EXECUTE ON FUNCTION
  mindtrace_deletion.inspect_task_audit(uuid),
  mindtrace_deletion.requeue_for_audited_retry(uuid, bigint, text, boolean)
  TO mindtrace_deletion_operator;

RESET ROLE;

-- Forward compatibility with 0001: upgrade guard_account_write() so only controlled cancel_deletion can reactivate.
SET LOCAL ROLE mindtrace_owner;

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
      IF NEW.status <> 'active'
        OR current_user <> 'mindtrace_deletion_owner'
        OR current_setting('mindtrace.deletion_cancel_txid', true) IS DISTINCT FROM pg_current_xact_id_if_assigned()::text
        OR current_setting('mindtrace.deletion_cancel_user', true) IS DISTINCT FROM OLD.app_user_id::text THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'ACCOUNT_REACTIVATION_FORBIDDEN';
      END IF;
      IF NOT EXISTS (
        SELECT 1
        FROM mindtrace_deletion.tasks t
        WHERE t.app_user_id = OLD.app_user_id
          AND t.state = 'requested'
          AND t.attempt_count = 0
          AND t.lease_epoch = 0
          AND clock_timestamp() < t.scheduled_at
      ) THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'ACCOUNT_REACTIVATION_FORBIDDEN';
      END IF;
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

INSERT INTO mindtrace_meta.schema_migrations(version, name, checksum)
VALUES (5, '0005_account_deletion', :'migration_sha256');
COMMIT;
