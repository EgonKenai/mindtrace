-- Explicit administrator psql only; migration_sha256 must name this exact file.
-- P2-A migration: suggestion_outcomes + minimal zero-PII safety_events with FORCE RLS,
-- least-privilege RPC/export grants, and ON DELETE CASCADE coverage.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SELECT pg_catalog.pg_advisory_xact_lock(682104001);

DO $guard$
BEGIN
  IF current_setting('server_version_num')::integer < 160000
    OR current_setting('server_encoding') <> 'UTF8'
    OR NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user)
    OR (SELECT max(version) FROM mindtrace_meta.schema_migrations) IS DISTINCT FROM 6::bigint
    OR NOT EXISTS (SELECT FROM mindtrace_meta.schema_migrations WHERE version = 1
      AND checksum = '18a7457cc71f15e7969806ade3053be8ba091c6f8cabf031ccde5af87cd5d87d')
    OR NOT EXISTS (SELECT FROM mindtrace_meta.schema_migrations WHERE version = 2
      AND checksum = '16b7e889d45c4217f6c12185b35bb10ac5681fc3201ec91ce691bc69e5293693')
    OR NOT EXISTS (SELECT FROM mindtrace_meta.schema_migrations WHERE version = 3
      AND checksum = '05a606421de6463e2ff6fa6c763a18bb0d1ed2e621ba9a687610c071b2d41efa')
    OR NOT EXISTS (SELECT FROM mindtrace_meta.schema_migrations WHERE version = 4
      AND checksum = 'f7c24deba075a1051554493f59e75c967e01da9cf60d33173d281329b58f2300')
    OR NOT EXISTS (SELECT FROM mindtrace_meta.schema_migrations WHERE version = 5
      AND checksum = 'bb04b456bb2cd7bd921fd190dbdc38f67346c02496e2d85d4c4fa271c2e8eef0')
    OR NOT EXISTS (SELECT FROM mindtrace_meta.schema_migrations WHERE version = 6
      AND checksum = 'a3cb3d7abd2f0375bd7f5ae5668a092cdd11a2a8befe90ef88f60edc55293bd9')
    OR to_regclass('mindtrace_feedback.suggestion_outcomes') IS NOT NULL
    OR to_regclass('mindtrace_feedback.safety_events') IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'P2A_FEEDBACK_SAFETY_MIGRATION_REJECTED';
  END IF;
END;
$guard$;

SET LOCAL ROLE mindtrace_feedback_owner;

-- 1. User feedback on AI suggestions (at most 1 suggestion per normal entry feedback, index 0).
CREATE TABLE mindtrace_feedback.suggestion_outcomes (
  app_user_id mindtrace.app_user_id NOT NULL,
  entry_id text NOT NULL CHECK (char_length(entry_id) BETWEEN 1 AND 128),
  revision bigint NOT NULL CHECK (revision > 0 AND revision <= 9007199254740991),
  suggestion_index smallint NOT NULL DEFAULT 0 CHECK (suggestion_index = 0),
  attempted boolean NOT NULL,
  helpfulness_rating smallint CHECK (helpfulness_rating IS NULL OR helpfulness_rating BETWEEN 1 AND 5),
  created_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (app_user_id, entry_id, revision, suggestion_index),
  FOREIGN KEY (app_user_id, entry_id, revision)
    REFERENCES mindtrace_feedback.entries (app_user_id, entry_id, revision)
    ON DELETE CASCADE,
  CHECK (attempted OR helpfulness_rating IS NULL),
  CHECK (isfinite(created_at) AND isfinite(updated_at))
);

ALTER TABLE mindtrace_feedback.suggestion_outcomes ENABLE ROW LEVEL SECURITY;
ALTER TABLE mindtrace_feedback.suggestion_outcomes FORCE ROW LEVEL SECURITY;

CREATE POLICY suggestion_outcomes_owner ON mindtrace_feedback.suggestion_outcomes
  TO mindtrace_feedback_owner
  USING (app_user_id = mindtrace.current_app_user_id())
  WITH CHECK (app_user_id = mindtrace.current_app_user_id());

CREATE POLICY suggestion_outcomes_app_select ON mindtrace_feedback.suggestion_outcomes
  FOR SELECT TO mindtrace_app
  USING (app_user_id = mindtrace.current_app_user_id());

CREATE POLICY deletion_suggestion_outcomes_select ON mindtrace_feedback.suggestion_outcomes
  FOR SELECT TO mindtrace_deletion_owner USING (true);
CREATE POLICY deletion_suggestion_outcomes_delete ON mindtrace_feedback.suggestion_outcomes
  FOR DELETE TO mindtrace_deletion_owner USING (true);

-- 2. Minimal zero-PII safety audit events (never stores journal text, prompts, or raw model outputs).
CREATE TABLE mindtrace_feedback.safety_events (
  event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  app_user_id mindtrace.app_user_id NOT NULL,
  entry_id text NOT NULL CHECK (char_length(entry_id) BETWEEN 1 AND 128),
  revision bigint NOT NULL CHECK (revision > 0 AND revision <= 9007199254740991),
  rule_decision text NOT NULL CHECK (rule_decision IN (
    'allow_generation', 'supportive_redirect', 'crisis_redirect', 'safe_fallback'
  )),
  classifier_status text NOT NULL CHECK (classifier_status IN (
    'skipped', 'succeeded', 'timeout', 'invalid', 'unavailable', 'not_configured'
  )),
  classifier_risk_level text CHECK (classifier_risk_level IS NULL OR classifier_risk_level IN (
    'low', 'medium', 'high', 'imminent'
  )),
  final_risk_level text NOT NULL CHECK (final_risk_level IN (
    'low', 'medium', 'high', 'imminent'
  )),
  final_decision text NOT NULL CHECK (final_decision IN (
    'allow_generation', 'supportive_redirect', 'crisis_redirect', 'safe_fallback'
  )),
  signal_codes text[] NOT NULL DEFAULT '{}'::text[] CHECK (cardinality(signal_codes) <= 16),
  reason_codes text[] NOT NULL CHECK (cardinality(reason_codes) BETWEEN 1 AND 16),
  policy_version text NOT NULL CHECK (char_length(policy_version) BETWEEN 1 AND 64),
  classifier_model_version text CHECK (classifier_model_version IS NULL OR char_length(classifier_model_version) BETWEEN 1 AND 128),
  action_taken text NOT NULL CHECK (action_taken IN (
    'generated', 'crisis_template', 'supportive_template', 'safe_fallback_template', 'provider_failed'
  )),
  created_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (app_user_id, entry_id)
    REFERENCES mindtrace.journal_entries (app_user_id, entry_id)
    ON DELETE CASCADE,
  CHECK (isfinite(created_at))
);

CREATE INDEX safety_events_user_entry_idx
  ON mindtrace_feedback.safety_events (app_user_id, entry_id, revision, created_at DESC);

ALTER TABLE mindtrace_feedback.safety_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE mindtrace_feedback.safety_events FORCE ROW LEVEL SECURITY;

CREATE POLICY safety_events_owner ON mindtrace_feedback.safety_events
  TO mindtrace_feedback_owner
  USING (app_user_id = mindtrace.current_app_user_id())
  WITH CHECK (app_user_id = mindtrace.current_app_user_id());

CREATE POLICY deletion_safety_events_select ON mindtrace_feedback.safety_events
  FOR SELECT TO mindtrace_deletion_owner USING (true);
CREATE POLICY deletion_safety_events_delete ON mindtrace_feedback.safety_events
  FOR DELETE TO mindtrace_deletion_owner USING (true);

-- 3. Controlled SECURITY DEFINER RPC: upsert suggestion outcome on generated feedback.
CREATE FUNCTION mindtrace_feedback.upsert_suggestion_outcome(
  e text,
  r bigint,
  idx smallint,
  p_attempted boolean,
  p_rating smallint
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $fn$
DECLARE
  u text := mindtrace.current_app_user_id();
  fb mindtrace_feedback.entries;
  row_out mindtrace_feedback.suggestion_outcomes;
BEGIN
  IF u IS NULL OR e IS NULL OR char_length(e) NOT BETWEEN 1 AND 128
    OR r IS NULL OR r <= 0 OR idx IS DISTINCT FROM 0::smallint
    OR p_attempted IS NULL
    OR (p_rating IS NOT NULL AND p_rating NOT BETWEEN 1 AND 5)
    OR (NOT p_attempted AND p_rating IS NOT NULL) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'SUGGESTION_OUTCOME_INVALID';
  END IF;

  PERFORM 1 FROM mindtrace.accounts
    WHERE app_user_id = u AND status = 'active' AND adult_confirmed_at_seconds IS NOT NULL
    FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'SUGGESTION_OUTCOME_REJECTED';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM mindtrace.product_consents
    WHERE app_user_id = u
      AND consent_id = '2026-06-22-v1'
      AND privacy_accepted
      AND product_boundary_accepted
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'SUGGESTION_OUTCOME_REJECTED';
  END IF;

  SELECT * INTO fb
    FROM mindtrace_feedback.entries
    WHERE app_user_id = u AND entry_id = e AND revision = r
    FOR SHARE;
  IF NOT FOUND
    OR fb.state <> 'succeeded'
    OR fb.result IS NULL
    OR fb.result->>'status' <> 'generated'
    OR jsonb_typeof(fb.result->'suggestions') <> 'array'
    OR jsonb_array_length(fb.result->'suggestions') <= idx THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'SUGGESTION_OUTCOME_REJECTED';
  END IF;

  INSERT INTO mindtrace_feedback.suggestion_outcomes (
    app_user_id, entry_id, revision, suggestion_index, attempted, helpfulness_rating, updated_at
  ) VALUES (
    u, e, r, idx, p_attempted, p_rating, clock_timestamp()
  )
  ON CONFLICT (app_user_id, entry_id, revision, suggestion_index)
  DO UPDATE SET
    attempted = EXCLUDED.attempted,
    helpfulness_rating = EXCLUDED.helpfulness_rating,
    updated_at = clock_timestamp()
  RETURNING * INTO row_out;

  RETURN jsonb_build_object(
    'entryId', row_out.entry_id,
    'revision', row_out.revision,
    'suggestionIndex', row_out.suggestion_index,
    'attempted', row_out.attempted,
    'helpfulnessRating', row_out.helpfulness_rating,
    'updatedAt', to_char(row_out.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
  );
END;
$fn$;

-- 4. Controlled SECURITY DEFINER RPC: record minimal zero-PII safety event.
CREATE FUNCTION mindtrace_feedback.record_safety_event(
  e text,
  r bigint,
  p_rule_decision text,
  p_classifier_status text,
  p_classifier_risk_level text,
  p_final_risk_level text,
  p_final_decision text,
  p_signal_codes text[],
  p_reason_codes text[],
  p_policy_version text,
  p_classifier_model_version text,
  p_action_taken text
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $fn$
DECLARE
  u text := mindtrace.current_app_user_id();
  created_id uuid;
BEGIN
  IF u IS NULL OR e IS NULL OR char_length(e) NOT BETWEEN 1 AND 128
    OR r IS NULL OR r <= 0
    OR p_rule_decision IS NULL OR p_classifier_status IS NULL
    OR p_final_risk_level IS NULL OR p_final_decision IS NULL
    OR p_signal_codes IS NULL OR p_reason_codes IS NULL
    OR p_policy_version IS NULL OR p_action_taken IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'SAFETY_EVENT_INVALID';
  END IF;

  PERFORM 1 FROM mindtrace.accounts
    WHERE app_user_id = u AND status = 'active' AND adult_confirmed_at_seconds IS NOT NULL
    FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'SAFETY_EVENT_REJECTED';
  END IF;

  PERFORM 1 FROM mindtrace.journal_entries
    WHERE app_user_id = u AND entry_id = e
    FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'SAFETY_EVENT_REJECTED';
  END IF;

  INSERT INTO mindtrace_feedback.safety_events (
    app_user_id,
    entry_id,
    revision,
    rule_decision,
    classifier_status,
    classifier_risk_level,
    final_risk_level,
    final_decision,
    signal_codes,
    reason_codes,
    policy_version,
    classifier_model_version,
    action_taken
  ) VALUES (
    u,
    e,
    r,
    p_rule_decision,
    p_classifier_status,
    p_classifier_risk_level,
    p_final_risk_level,
    p_final_decision,
    p_signal_codes,
    p_reason_codes,
    p_policy_version,
    p_classifier_model_version,
    p_action_taken
  ) RETURNING event_id INTO created_id;

  RETURN created_id;
END;
$fn$;

-- Least-privilege grants: no direct writes for mindtrace_app; read-only outcomes SELECT for app/export.
REVOKE ALL ON mindtrace_feedback.suggestion_outcomes, mindtrace_feedback.safety_events
  FROM PUBLIC, mindtrace_app, mindtrace_identity;
REVOKE ALL ON FUNCTION mindtrace_feedback.upsert_suggestion_outcome(text, bigint, smallint, boolean, smallint) FROM PUBLIC;
REVOKE ALL ON FUNCTION mindtrace_feedback.record_safety_event(text, bigint, text, text, text, text, text, text[], text[], text, text, text) FROM PUBLIC;

GRANT SELECT (app_user_id, entry_id, revision, suggestion_index, attempted, helpfulness_rating, created_at, updated_at)
  ON mindtrace_feedback.suggestion_outcomes TO mindtrace_app;
GRANT EXECUTE ON FUNCTION mindtrace_feedback.upsert_suggestion_outcome(text, bigint, smallint, boolean, smallint)
  TO mindtrace_app;
GRANT EXECUTE ON FUNCTION mindtrace_feedback.record_safety_event(text, bigint, text, text, text, text, text, text[], text[], text, text, text)
  TO mindtrace_app;

-- Account deletion coverage for mindtrace_deletion_owner.
GRANT SELECT (app_user_id, entry_id, revision, suggestion_index), DELETE
  ON mindtrace_feedback.suggestion_outcomes TO mindtrace_deletion_owner;
GRANT SELECT (event_id, app_user_id, entry_id, revision), DELETE
  ON mindtrace_feedback.safety_events TO mindtrace_deletion_owner;

RESET ROLE;

INSERT INTO mindtrace_meta.schema_migrations(version, name, checksum)
VALUES (7, '0007_feedback_outcomes_and_safety_events', :'migration_sha256');
COMMIT;
