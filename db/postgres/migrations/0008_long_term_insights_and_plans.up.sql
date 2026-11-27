-- Explicit administrator psql only; migration_sha256 must name this exact file.
-- P2-B migration: action_plans, plan_actions, plan_suggestions, long_term_insights
-- with FORCE RLS, state-transition triggers, least-privilege app/export grants,
-- and ON DELETE CASCADE account/plan deletion coverage.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SELECT pg_catalog.pg_advisory_xact_lock(682104001);

DO $guard$
BEGIN
  IF current_setting('server_version_num')::integer < 160000
    OR current_setting('server_encoding') <> 'UTF8'
    OR NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user)
    OR (SELECT max(version) FROM mindtrace_meta.schema_migrations) IS DISTINCT FROM 7::bigint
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
    OR NOT EXISTS (SELECT FROM mindtrace_meta.schema_migrations WHERE version = 7
      AND checksum = '3b27bc55b04ae53bb5a174a5cbfe3c45f209a1302674c5ba296c1941022aa097')
    OR to_regclass('mindtrace.action_plans') IS NOT NULL
    OR to_regclass('mindtrace.plan_actions') IS NOT NULL
    OR to_regclass('mindtrace.plan_suggestions') IS NOT NULL
    OR to_regclass('mindtrace.long_term_insights') IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'P2B_LONG_TERM_PLANS_MIGRATION_REJECTED';
  END IF;
END;
$guard$;

SET LOCAL ROLE mindtrace_owner;

-- Controlled optional event tags (0..5 unique controlled tag IDs).
CREATE FUNCTION mindtrace.valid_optional_event_tags(tags text[])
RETURNS boolean LANGUAGE plpgsql IMMUTABLE STRICT SECURITY INVOKER
SET search_path = pg_catalog
AS $tags$
BEGIN
  IF cardinality(tags) = 0 THEN
    RETURN true;
  END IF;
  RETURN mindtrace.valid_event_tags(tags);
END;
$tags$;

-- 1. User action plans (manual or user-confirmed from AI suggestion drafts).
CREATE TABLE mindtrace.action_plans (
  app_user_id mindtrace.app_user_id NOT NULL
    REFERENCES mindtrace.accounts(app_user_id) ON DELETE CASCADE,
  plan_id text COLLATE "C" NOT NULL
    CHECK (char_length(plan_id) BETWEEN 1 AND 128),
  title text NOT NULL
    CHECK (char_length(title) BETWEEN 1 AND 120),
  description text NOT NULL DEFAULT ''
    CHECK (char_length(description) <= 1000),
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'completed', 'paused', 'abandoned')),
  source_type text NOT NULL DEFAULT 'manual'
    CHECK (source_type IN ('manual', 'ai_suggested')),
  source_suggestion_id text COLLATE "C"
    CHECK (source_suggestion_id IS NULL OR char_length(source_suggestion_id) BETWEEN 1 AND 128),
  start_date date NOT NULL
    CHECK (start_date BETWEEN date '0001-01-01' AND date '9999-12-31'),
  target_date date
    CHECK (target_date IS NULL OR target_date BETWEEN date '0001-01-01' AND date '9999-12-31'),
  check_in_frequency text NOT NULL DEFAULT 'none'
    CHECK (check_in_frequency IN ('none', 'daily', 'weekly')),
  linked_tags text[] NOT NULL DEFAULT '{}'::text[]
    CHECK (mindtrace.valid_optional_event_tags(linked_tags)),
  schema_version smallint NOT NULL DEFAULT 1
    CHECK (schema_version = 1),
  created_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (app_user_id, plan_id),
  CHECK (source_type = 'ai_suggested' OR source_suggestion_id IS NULL),
  CHECK (isfinite(created_at) AND isfinite(updated_at))
);

CREATE INDEX action_plans_owner_updated_idx
  ON mindtrace.action_plans (app_user_id, updated_at DESC, plan_id DESC);

-- 2. Action items belonging to an action plan.
CREATE TABLE mindtrace.plan_actions (
  app_user_id mindtrace.app_user_id NOT NULL,
  plan_id text COLLATE "C" NOT NULL
    CHECK (char_length(plan_id) BETWEEN 1 AND 128),
  action_id text COLLATE "C" NOT NULL
    CHECK (char_length(action_id) BETWEEN 1 AND 128),
  title text NOT NULL
    CHECK (char_length(title) BETWEEN 1 AND 120),
  description text NOT NULL DEFAULT ''
    CHECK (char_length(description) <= 1000),
  status text NOT NULL DEFAULT 'todo'
    CHECK (status IN ('todo', 'done', 'skipped')),
  due_date date
    CHECK (due_date IS NULL OR due_date BETWEEN date '0001-01-01' AND date '9999-12-31'),
  completed_at timestamptz(6),
  schema_version smallint NOT NULL DEFAULT 1
    CHECK (schema_version = 1),
  created_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (app_user_id, plan_id, action_id),
  FOREIGN KEY (app_user_id, plan_id)
    REFERENCES mindtrace.action_plans (app_user_id, plan_id)
    ON DELETE CASCADE,
  CHECK ((status = 'done') = (completed_at IS NOT NULL)),
  CHECK (isfinite(created_at) AND isfinite(updated_at) AND (completed_at IS NULL OR isfinite(completed_at)))
);

CREATE INDEX plan_actions_owner_plan_idx
  ON mindtrace.plan_actions (app_user_id, plan_id, created_at ASC, action_id ASC);

-- 3. AI plan suggestion drafts (validated, zero-PII, never auto-saved into action_plans).
CREATE TABLE mindtrace.plan_suggestions (
  app_user_id mindtrace.app_user_id NOT NULL
    REFERENCES mindtrace.accounts(app_user_id) ON DELETE CASCADE,
  suggestion_id text COLLATE "C" NOT NULL
    CHECK (char_length(suggestion_id) BETWEEN 1 AND 128),
  summary_window smallint NOT NULL
    CHECK (summary_window IN (7, 14, 30)),
  start_date date NOT NULL
    CHECK (start_date BETWEEN date '0001-01-01' AND date '9999-12-31'),
  end_date date NOT NULL
    CHECK (end_date BETWEEN date '0001-01-01' AND date '9999-12-31' AND end_date >= start_date),
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'accepted', 'dismissed')),
  safety_label text NOT NULL
    CHECK (safety_label IN ('low_risk', 'safe_fallback')),
  title text NOT NULL
    CHECK (char_length(title) BETWEEN 1 AND 120),
  description text NOT NULL
    CHECK (char_length(description) BETWEEN 1 AND 800),
  rationale text NOT NULL
    CHECK (char_length(rationale) BETWEEN 1 AND 800),
  linked_tags text[] NOT NULL DEFAULT '{}'::text[]
    CHECK (mindtrace.valid_optional_event_tags(linked_tags)),
  suggested_actions jsonb NOT NULL
    CHECK (
      jsonb_typeof(suggested_actions) = 'array'
      AND jsonb_array_length(suggested_actions) BETWEEN 1 AND 5
      AND octet_length(suggested_actions::text) <= 16000
    ),
  accepted_plan_id text COLLATE "C"
    CHECK (accepted_plan_id IS NULL OR char_length(accepted_plan_id) BETWEEN 1 AND 128),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(metadata) = 'object' AND octet_length(metadata::text) <= 4096),
  schema_version smallint NOT NULL DEFAULT 1
    CHECK (schema_version = 1),
  generated_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (app_user_id, suggestion_id),
  CHECK (status = 'accepted' OR accepted_plan_id IS NULL),
  CHECK (isfinite(generated_at) AND isfinite(updated_at))
);

CREATE INDEX plan_suggestions_owner_generated_idx
  ON mindtrace.plan_suggestions (app_user_id, generated_at DESC, suggestion_id DESC);

-- 4. 7/14/30-day AI long-term insight drafts (validated, zero-PII, non-diagnostic).
CREATE TABLE mindtrace.long_term_insights (
  app_user_id mindtrace.app_user_id NOT NULL
    REFERENCES mindtrace.accounts(app_user_id) ON DELETE CASCADE,
  insight_id text COLLATE "C" NOT NULL
    CHECK (char_length(insight_id) BETWEEN 1 AND 128),
  summary_window smallint NOT NULL
    CHECK (summary_window IN (7, 14, 30)),
  start_date date NOT NULL
    CHECK (start_date BETWEEN date '0001-01-01' AND date '9999-12-31'),
  end_date date NOT NULL
    CHECK (end_date BETWEEN date '0001-01-01' AND date '9999-12-31' AND end_date >= start_date),
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'saved', 'dismissed')),
  safety_label text NOT NULL
    CHECK (safety_label IN ('low_risk', 'safe_fallback')),
  title text NOT NULL
    CHECK (char_length(title) BETWEEN 1 AND 140),
  overview text NOT NULL
    CHECK (char_length(overview) BETWEEN 1 AND 1000),
  patterns jsonb NOT NULL
    CHECK (
      jsonb_typeof(patterns) = 'array'
      AND jsonb_array_length(patterns) BETWEEN 1 AND 5
      AND octet_length(patterns::text) <= 16000
    ),
  strengths jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (
      jsonb_typeof(strengths) = 'array'
      AND jsonb_array_length(strengths) <= 5
      AND octet_length(strengths::text) <= 4096
    ),
  watch_points jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (
      jsonb_typeof(watch_points) = 'array'
      AND jsonb_array_length(watch_points) <= 5
      AND octet_length(watch_points::text) <= 4096
    ),
  gentle_suggestions jsonb NOT NULL
    CHECK (
      jsonb_typeof(gentle_suggestions) = 'array'
      AND jsonb_array_length(gentle_suggestions) BETWEEN 1 AND 3
      AND octet_length(gentle_suggestions::text) <= 8192
    ),
  plan_suggestion_refs text[] NOT NULL DEFAULT '{}'::text[]
    CHECK (cardinality(plan_suggestion_refs) <= 5),
  source_summary_snapshot jsonb NOT NULL
    CHECK (
      jsonb_typeof(source_summary_snapshot) = 'object'
      AND octet_length(source_summary_snapshot::text) <= 16000
    ),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(metadata) = 'object' AND octet_length(metadata::text) <= 4096),
  schema_version smallint NOT NULL DEFAULT 1
    CHECK (schema_version = 1),
  generated_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (app_user_id, insight_id),
  CHECK (isfinite(generated_at) AND isfinite(updated_at))
);

CREATE INDEX long_term_insights_owner_generated_idx
  ON mindtrace.long_term_insights (app_user_id, generated_at DESC, insight_id DESC);

-- Triggers: enforce immutable identity/provenance fields, timestamps, and valid state transitions.
CREATE FUNCTION mindtrace.guard_action_plan_write()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog
AS $plan$
DECLARE now_ts timestamptz(6) := clock_timestamp();
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.app_user_id IS DISTINCT FROM OLD.app_user_id
      OR NEW.plan_id IS DISTINCT FROM OLD.plan_id
      OR NEW.source_type IS DISTINCT FROM OLD.source_type
      OR NEW.source_suggestion_id IS DISTINCT FROM OLD.source_suggestion_id
      OR NEW.schema_version IS DISTINCT FROM OLD.schema_version
      OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'IMMUTABLE_ACTION_PLAN_FIELD';
    END IF;
  ELSE
    NEW.schema_version := 1;
    NEW.created_at := now_ts;
  END IF;
  NEW.updated_at := now_ts;
  RETURN NEW;
END;
$plan$;

CREATE TRIGGER action_plan_write BEFORE INSERT OR UPDATE ON mindtrace.action_plans
  FOR EACH ROW EXECUTE FUNCTION mindtrace.guard_action_plan_write();

CREATE FUNCTION mindtrace.guard_plan_action_write()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog
AS $action$
DECLARE now_ts timestamptz(6) := clock_timestamp();
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.app_user_id IS DISTINCT FROM OLD.app_user_id
      OR NEW.plan_id IS DISTINCT FROM OLD.plan_id
      OR NEW.action_id IS DISTINCT FROM OLD.action_id
      OR NEW.schema_version IS DISTINCT FROM OLD.schema_version
      OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'IMMUTABLE_PLAN_ACTION_FIELD';
    END IF;
    IF NEW.status = 'done' THEN
      NEW.completed_at := COALESCE(OLD.completed_at, now_ts);
    ELSE
      NEW.completed_at := NULL;
    END IF;
  ELSE
    NEW.schema_version := 1;
    NEW.created_at := now_ts;
    IF NEW.status = 'done' THEN
      NEW.completed_at := now_ts;
    ELSE
      NEW.completed_at := NULL;
    END IF;
  END IF;
  NEW.updated_at := now_ts;
  RETURN NEW;
END;
$action$;

CREATE TRIGGER plan_action_write BEFORE INSERT OR UPDATE ON mindtrace.plan_actions
  FOR EACH ROW EXECUTE FUNCTION mindtrace.guard_plan_action_write();

CREATE FUNCTION mindtrace.guard_plan_suggestion_write()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog
AS $suggestion$
DECLARE now_ts timestamptz(6) := clock_timestamp();
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.app_user_id IS DISTINCT FROM OLD.app_user_id
      OR NEW.suggestion_id IS DISTINCT FROM OLD.suggestion_id
      OR NEW.summary_window IS DISTINCT FROM OLD.summary_window
      OR NEW.start_date IS DISTINCT FROM OLD.start_date
      OR NEW.end_date IS DISTINCT FROM OLD.end_date
      OR NEW.safety_label IS DISTINCT FROM OLD.safety_label
      OR NEW.title IS DISTINCT FROM OLD.title
      OR NEW.description IS DISTINCT FROM OLD.description
      OR NEW.rationale IS DISTINCT FROM OLD.rationale
      OR NEW.linked_tags IS DISTINCT FROM OLD.linked_tags
      OR NEW.suggested_actions IS DISTINCT FROM OLD.suggested_actions
      OR NEW.metadata IS DISTINCT FROM OLD.metadata
      OR NEW.schema_version IS DISTINCT FROM OLD.schema_version
      OR NEW.generated_at IS DISTINCT FROM OLD.generated_at THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'IMMUTABLE_PLAN_SUGGESTION_FIELD';
    END IF;
    IF OLD.status <> 'draft' OR NEW.status NOT IN ('accepted', 'dismissed') THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'INVALID_PLAN_SUGGESTION_TRANSITION';
    END IF;
    IF NEW.status = 'accepted' AND NEW.accepted_plan_id IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'ACCEPTED_PLAN_ID_REQUIRED';
    END IF;
    IF NEW.status = 'dismissed' THEN
      NEW.accepted_plan_id := NULL;
    END IF;
  ELSE
    IF NEW.status <> 'draft' OR NEW.accepted_plan_id IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'INVALID_PLAN_SUGGESTION_INITIAL_STATE';
    END IF;
    NEW.schema_version := 1;
    NEW.generated_at := now_ts;
  END IF;
  NEW.updated_at := now_ts;
  RETURN NEW;
END;
$suggestion$;

CREATE TRIGGER plan_suggestion_write BEFORE INSERT OR UPDATE ON mindtrace.plan_suggestions
  FOR EACH ROW EXECUTE FUNCTION mindtrace.guard_plan_suggestion_write();

CREATE FUNCTION mindtrace.guard_long_term_insight_write()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog
AS $insight$
DECLARE now_ts timestamptz(6) := clock_timestamp();
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.app_user_id IS DISTINCT FROM OLD.app_user_id
      OR NEW.insight_id IS DISTINCT FROM OLD.insight_id
      OR NEW.summary_window IS DISTINCT FROM OLD.summary_window
      OR NEW.start_date IS DISTINCT FROM OLD.start_date
      OR NEW.end_date IS DISTINCT FROM OLD.end_date
      OR NEW.safety_label IS DISTINCT FROM OLD.safety_label
      OR NEW.title IS DISTINCT FROM OLD.title
      OR NEW.overview IS DISTINCT FROM OLD.overview
      OR NEW.patterns IS DISTINCT FROM OLD.patterns
      OR NEW.strengths IS DISTINCT FROM OLD.strengths
      OR NEW.watch_points IS DISTINCT FROM OLD.watch_points
      OR NEW.gentle_suggestions IS DISTINCT FROM OLD.gentle_suggestions
      OR NEW.plan_suggestion_refs IS DISTINCT FROM OLD.plan_suggestion_refs
      OR NEW.source_summary_snapshot IS DISTINCT FROM OLD.source_summary_snapshot
      OR NEW.metadata IS DISTINCT FROM OLD.metadata
      OR NEW.schema_version IS DISTINCT FROM OLD.schema_version
      OR NEW.generated_at IS DISTINCT FROM OLD.generated_at THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'IMMUTABLE_LONG_TERM_INSIGHT_FIELD';
    END IF;
    IF OLD.status <> 'draft' OR NEW.status NOT IN ('saved', 'dismissed') THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'INVALID_LONG_TERM_INSIGHT_TRANSITION';
    END IF;
  ELSE
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'INVALID_LONG_TERM_INSIGHT_INITIAL_STATE';
    END IF;
    NEW.schema_version := 1;
    NEW.generated_at := now_ts;
  END IF;
  NEW.updated_at := now_ts;
  RETURN NEW;
END;
$insight$;

CREATE TRIGGER long_term_insight_write BEFORE INSERT OR UPDATE ON mindtrace.long_term_insights
  FOR EACH ROW EXECUTE FUNCTION mindtrace.guard_long_term_insight_write();

-- FORCE RLS on all four P2-B tables.
ALTER TABLE mindtrace.action_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE mindtrace.action_plans FORCE ROW LEVEL SECURITY;
ALTER TABLE mindtrace.plan_actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE mindtrace.plan_actions FORCE ROW LEVEL SECURITY;
ALTER TABLE mindtrace.plan_suggestions ENABLE ROW LEVEL SECURITY;
ALTER TABLE mindtrace.plan_suggestions FORCE ROW LEVEL SECURITY;
ALTER TABLE mindtrace.long_term_insights ENABLE ROW LEVEL SECURITY;
ALTER TABLE mindtrace.long_term_insights FORCE ROW LEVEL SECURITY;

-- Owner-scoped policies for mindtrace_app.
CREATE POLICY action_plans_owner ON mindtrace.action_plans TO mindtrace_app
  USING (app_user_id = mindtrace.current_app_user_id())
  WITH CHECK (app_user_id = mindtrace.current_app_user_id());

CREATE POLICY plan_actions_owner ON mindtrace.plan_actions TO mindtrace_app
  USING (app_user_id = mindtrace.current_app_user_id())
  WITH CHECK (app_user_id = mindtrace.current_app_user_id());

CREATE POLICY plan_suggestions_owner ON mindtrace.plan_suggestions TO mindtrace_app
  USING (app_user_id = mindtrace.current_app_user_id())
  WITH CHECK (app_user_id = mindtrace.current_app_user_id());

CREATE POLICY long_term_insights_owner ON mindtrace.long_term_insights TO mindtrace_app
  USING (app_user_id = mindtrace.current_app_user_id())
  WITH CHECK (app_user_id = mindtrace.current_app_user_id());

-- Account deletion policies for mindtrace_deletion_owner.
CREATE POLICY deletion_action_plans_select ON mindtrace.action_plans
  FOR SELECT TO mindtrace_deletion_owner USING (true);
CREATE POLICY deletion_action_plans_delete ON mindtrace.action_plans
  FOR DELETE TO mindtrace_deletion_owner USING (true);

CREATE POLICY deletion_plan_actions_select ON mindtrace.plan_actions
  FOR SELECT TO mindtrace_deletion_owner USING (true);
CREATE POLICY deletion_plan_actions_delete ON mindtrace.plan_actions
  FOR DELETE TO mindtrace_deletion_owner USING (true);

CREATE POLICY deletion_plan_suggestions_select ON mindtrace.plan_suggestions
  FOR SELECT TO mindtrace_deletion_owner USING (true);
CREATE POLICY deletion_plan_suggestions_delete ON mindtrace.plan_suggestions
  FOR DELETE TO mindtrace_deletion_owner USING (true);

CREATE POLICY deletion_long_term_insights_select ON mindtrace.long_term_insights
  FOR SELECT TO mindtrace_deletion_owner USING (true);
CREATE POLICY deletion_long_term_insights_delete ON mindtrace.long_term_insights
  FOR DELETE TO mindtrace_deletion_owner USING (true);

-- Least-privilege grants: omit server-managed timestamp/schema_version columns from DML.
REVOKE ALL ON mindtrace.action_plans, mindtrace.plan_actions, mindtrace.plan_suggestions, mindtrace.long_term_insights
  FROM PUBLIC, mindtrace_app, mindtrace_identity;
REVOKE ALL ON FUNCTION mindtrace.valid_optional_event_tags(text[]),
  mindtrace.guard_action_plan_write(),
  mindtrace.guard_plan_action_write(),
  mindtrace.guard_plan_suggestion_write(),
  mindtrace.guard_long_term_insight_write() FROM PUBLIC;

GRANT EXECUTE ON FUNCTION mindtrace.valid_optional_event_tags(text[]) TO mindtrace_app;

GRANT SELECT ON mindtrace.action_plans, mindtrace.plan_actions, mindtrace.plan_suggestions, mindtrace.long_term_insights
  TO mindtrace_app;

GRANT INSERT (app_user_id, plan_id, title, description, status, source_type, source_suggestion_id, start_date, target_date, check_in_frequency, linked_tags),
  UPDATE (title, description, status, start_date, target_date, check_in_frequency, linked_tags),
  DELETE ON mindtrace.action_plans TO mindtrace_app;

GRANT INSERT (app_user_id, plan_id, action_id, title, description, status, due_date),
  UPDATE (title, description, status, due_date),
  DELETE ON mindtrace.plan_actions TO mindtrace_app;

GRANT INSERT (app_user_id, suggestion_id, summary_window, start_date, end_date, status, safety_label, title, description, rationale, linked_tags, suggested_actions, metadata),
  UPDATE (status, accepted_plan_id)
  ON mindtrace.plan_suggestions TO mindtrace_app;

GRANT INSERT (app_user_id, insight_id, summary_window, start_date, end_date, status, safety_label, title, overview, patterns, strengths, watch_points, gentle_suggestions, plan_suggestion_refs, source_summary_snapshot, metadata),
  UPDATE (status)
  ON mindtrace.long_term_insights TO mindtrace_app;

-- Account deletion coverage for mindtrace_deletion_owner.
GRANT SELECT (app_user_id, plan_id), DELETE ON mindtrace.action_plans TO mindtrace_deletion_owner;
GRANT SELECT (app_user_id, plan_id, action_id), DELETE ON mindtrace.plan_actions TO mindtrace_deletion_owner;
GRANT SELECT (app_user_id, suggestion_id), DELETE ON mindtrace.plan_suggestions TO mindtrace_deletion_owner;
GRANT SELECT (app_user_id, insight_id), DELETE ON mindtrace.long_term_insights TO mindtrace_deletion_owner;

RESET ROLE;

INSERT INTO mindtrace_meta.schema_migrations(version, name, checksum)
VALUES (8, '0008_long_term_insights_and_plans', :'migration_sha256');
COMMIT;
