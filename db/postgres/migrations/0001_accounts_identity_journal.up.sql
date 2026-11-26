-- psql input: -v migration_sha256=<SHA-256 of this exact file>. No automatic runner.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SELECT pg_catalog.pg_advisory_xact_lock(682104001);
SET LOCAL ROLE mindtrace_owner;

CREATE SCHEMA IF NOT EXISTS mindtrace_meta AUTHORIZATION mindtrace_owner;
REVOKE ALL ON SCHEMA mindtrace_meta FROM PUBLIC;
CREATE TABLE IF NOT EXISTS mindtrace_meta.schema_migrations (
  version bigint PRIMARY KEY,
  name text NOT NULL,
  checksum text NOT NULL CHECK (checksum ~ '^[a-f0-9]{64}$'),
  applied_at timestamptz(6) NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON mindtrace_meta.schema_migrations FROM PUBLIC;
DO $version$
BEGIN
  IF EXISTS (SELECT FROM mindtrace_meta.schema_migrations WHERE version >= 1) THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'MIGRATION_ALREADY_APPLIED_OR_OUT_OF_ORDER';
  END IF;
END;
$version$;

CREATE SCHEMA mindtrace AUTHORIZATION mindtrace_owner;
REVOKE ALL ON SCHEMA mindtrace FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA mindtrace REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA mindtrace REVOKE ALL ON TABLES FROM PUBLIC;

CREATE DOMAIN mindtrace.app_user_id AS text COLLATE "C"
  CHECK (char_length(VALUE) BETWEEN 1 AND 128);
CREATE DOMAIN mindtrace.epoch_seconds AS bigint
  CHECK (VALUE BETWEEN -62135596800 AND 253402300799);
CREATE DOMAIN mindtrace.nano_fraction AS integer
  CHECK (VALUE BETWEEN 0 AND 999999999);
REVOKE ALL ON TYPE mindtrace.app_user_id, mindtrace.epoch_seconds, mindtrace.nano_fraction FROM PUBLIC;

-- Exact pairs are authoritative. This generated projection explicitly floors to microseconds.
-- Split days/seconds to avoid floating-point loss for distant supported dates.
CREATE FUNCTION mindtrace.instant_to_timestamp(s bigint, ns integer)
RETURNS timestamptz LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
SET search_path = pg_catalog
AS $instant$
  SELECT (timestamp '1970-01-01 00:00:00'
    + (s / 86400)::double precision * interval '1 day'
    + (s % 86400)::double precision * interval '1 second'
    + (ns / 1000)::double precision * interval '1 microsecond') AT TIME ZONE 'UTC'
$instant$;

CREATE FUNCTION mindtrace.valid_time_zone(value text)
RETURNS boolean LANGUAGE sql STABLE STRICT SECURITY INVOKER
SET search_path = pg_catalog
AS $zone$
  SELECT char_length(value) BETWEEN 1 AND 100
    AND EXISTS (SELECT FROM pg_catalog.pg_timezone_names WHERE name = value)
$zone$;

CREATE FUNCTION mindtrace.valid_event_tags(tags text[])
RETURNS boolean LANGUAGE plpgsql IMMUTABLE STRICT SECURITY INVOKER
SET search_path = pg_catalog
AS $tags$
BEGIN
  IF array_ndims(tags) IS DISTINCT FROM 1 OR array_lower(tags, 1) <> 1
     OR cardinality(tags) NOT BETWEEN 1 AND 5 THEN RETURN false; END IF;
  RETURN array_position(tags, NULL) IS NULL
    AND tags <@ ARRAY['work','job_search','study','sleep','family','relationship','social','finance','health_routine','travel','other']::text[]
    AND cardinality(tags) = (SELECT count(DISTINCT tag COLLATE "C") FROM unnest(tags) AS t(tag));
END;
$tags$;

-- GUCs are trusted server context, NOT authentication. Pair with the current transaction ID.
CREATE FUNCTION mindtrace.set_local_user(value text)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY INVOKER
SET search_path = pg_catalog
AS $context$
BEGIN
  IF value IS NULL OR char_length(value) NOT BETWEEN 1 AND 128 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_USER_CONTEXT';
  END IF;
  PERFORM set_config('mindtrace.app_user_id', value, true);
  PERFORM set_config('mindtrace.context_txid', pg_current_xact_id()::text, true);
END;
$context$;
CREATE FUNCTION mindtrace.current_app_user_id()
RETURNS text LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = pg_catalog
AS $scope$
  SELECT CASE WHEN current_setting('mindtrace.context_txid', true) = pg_current_xact_id_if_assigned()::text
    THEN nullif(current_setting('mindtrace.app_user_id', true), '') ELSE NULL END
$scope$;

CREATE TABLE mindtrace.accounts (
  app_user_id mindtrace.app_user_id PRIMARY KEY,
  locale text NOT NULL,
  time_zone text NOT NULL CHECK (mindtrace.valid_time_zone(time_zone)),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deletion_requested')),
  display_name text,
  safety_region text,
  adult_confirmed_at_seconds mindtrace.epoch_seconds,
  adult_confirmed_at_nanoseconds mindtrace.nano_fraction,
  adult_confirmed_at timestamptz(6) GENERATED ALWAYS AS
    (mindtrace.instant_to_timestamp(adult_confirmed_at_seconds, adult_confirmed_at_nanoseconds)) STORED,
  created_at_seconds mindtrace.epoch_seconds NOT NULL,
  created_at_nanoseconds mindtrace.nano_fraction NOT NULL,
  created_at timestamptz(6) GENERATED ALWAYS AS
    (mindtrace.instant_to_timestamp(created_at_seconds, created_at_nanoseconds)) STORED,
  updated_at_seconds mindtrace.epoch_seconds NOT NULL,
  updated_at_nanoseconds mindtrace.nano_fraction NOT NULL,
  updated_at timestamptz(6) GENERATED ALWAYS AS
    (mindtrace.instant_to_timestamp(updated_at_seconds, updated_at_nanoseconds)) STORED,
  CONSTRAINT account_adult_pair CHECK
    ((adult_confirmed_at_seconds IS NULL) = (adult_confirmed_at_nanoseconds IS NULL))
);

CREATE TABLE mindtrace.auth_identities (
  identity_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  app_user_id mindtrace.app_user_id NOT NULL REFERENCES mindtrace.accounts(app_user_id) ON DELETE CASCADE,
  provider text COLLATE "C" NOT NULL CHECK (provider IN ('firebase', 'cloudbase')),
  issuer text COLLATE "C" NOT NULL CHECK (char_length(issuer) BETWEEN 1 AND 256),
  subject text COLLATE "C" NOT NULL CHECK (char_length(subject) BETWEEN 1 AND 512),
  created_at_seconds mindtrace.epoch_seconds NOT NULL,
  created_at_nanoseconds mindtrace.nano_fraction NOT NULL,
  created_at timestamptz(6) GENERATED ALWAYS AS
    (mindtrace.instant_to_timestamp(created_at_seconds, created_at_nanoseconds)) STORED,
  CONSTRAINT auth_identity_source_unique UNIQUE (provider, issuer, subject),
  CONSTRAINT auth_firebase_subject_length CHECK (provider <> 'firebase' OR char_length(subject) <= 128)
);
CREATE INDEX auth_identities_owner_idx ON mindtrace.auth_identities(app_user_id);

CREATE TABLE mindtrace.product_consents (
  app_user_id mindtrace.app_user_id NOT NULL REFERENCES mindtrace.accounts(app_user_id) ON DELETE CASCADE,
  consent_id text COLLATE "C" NOT NULL CHECK (char_length(consent_id) > 0),
  privacy_accepted boolean NOT NULL,
  privacy_version text NOT NULL CHECK (char_length(privacy_version) > 0),
  product_boundary_accepted boolean NOT NULL,
  product_boundary_version text NOT NULL CHECK (char_length(product_boundary_version) > 0),
  locale text NOT NULL CHECK (locale IN ('zh-CN', 'en')),
  accepted_at_seconds mindtrace.epoch_seconds NOT NULL,
  accepted_at_nanoseconds mindtrace.nano_fraction NOT NULL,
  accepted_at timestamptz(6) GENERATED ALWAYS AS
    (mindtrace.instant_to_timestamp(accepted_at_seconds, accepted_at_nanoseconds)) STORED,
  PRIMARY KEY (app_user_id, consent_id)
);
CREATE TABLE mindtrace.ai_processing_consents (
  app_user_id mindtrace.app_user_id NOT NULL REFERENCES mindtrace.accounts(app_user_id) ON DELETE CASCADE,
  consent_id text COLLATE "C" NOT NULL CHECK (char_length(consent_id) > 0),
  accepted boolean NOT NULL,
  ai_processing_version text NOT NULL CHECK (char_length(ai_processing_version) > 0),
  locale text NOT NULL CHECK (locale IN ('zh-CN', 'en')),
  decided_at_seconds mindtrace.epoch_seconds NOT NULL,
  decided_at_nanoseconds mindtrace.nano_fraction NOT NULL,
  decided_at timestamptz(6) GENERATED ALWAYS AS
    (mindtrace.instant_to_timestamp(decided_at_seconds, decided_at_nanoseconds)) STORED,
  PRIMARY KEY (app_user_id, consent_id)
);

CREATE TABLE mindtrace.journal_entries (
  app_user_id mindtrace.app_user_id NOT NULL REFERENCES mindtrace.accounts(app_user_id) ON DELETE CASCADE,
  entry_id text COLLATE "C" NOT NULL CHECK (char_length(entry_id) BETWEEN 1 AND 128),
  mood numeric NOT NULL CHECK (mood BETWEEN 1 AND 10 AND mood = trunc(mood)),
  stress numeric NOT NULL CHECK (stress BETWEEN 1 AND 10 AND stress = trunc(stress)),
  energy numeric NOT NULL CHECK (energy BETWEEN 1 AND 10 AND energy = trunc(energy)),
  sleep_hours numeric NOT NULL CHECK (sleep_hours BETWEEN 0 AND 24),
  sleep_quality numeric NOT NULL CHECK (sleep_quality BETWEEN 1 AND 10 AND sleep_quality = trunc(sleep_quality)),
  event_tags text[] NOT NULL CHECK (mindtrace.valid_event_tags(event_tags)),
  note text NOT NULL CHECK (char_length(note) <= 5000),
  occurred_at_seconds mindtrace.epoch_seconds NOT NULL,
  occurred_at_nanoseconds mindtrace.nano_fraction NOT NULL,
  occurred_at timestamptz(6) GENERATED ALWAYS AS
    (mindtrace.instant_to_timestamp(occurred_at_seconds, occurred_at_nanoseconds)) STORED,
  local_date date NOT NULL CHECK (local_date BETWEEN date '0001-01-01' AND date '9999-12-31'),
  time_zone text NOT NULL CHECK (mindtrace.valid_time_zone(time_zone)),
  revision bigint NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
  created_at_seconds mindtrace.epoch_seconds NOT NULL,
  created_at_nanoseconds mindtrace.nano_fraction NOT NULL,
  created_at timestamptz(6) GENERATED ALWAYS AS
    (mindtrace.instant_to_timestamp(created_at_seconds, created_at_nanoseconds)) STORED,
  updated_at_seconds mindtrace.epoch_seconds NOT NULL,
  updated_at_nanoseconds mindtrace.nano_fraction NOT NULL,
  updated_at timestamptz(6) GENERATED ALWAYS AS
    (mindtrace.instant_to_timestamp(updated_at_seconds, updated_at_nanoseconds)) STORED,
  PRIMARY KEY (app_user_id, entry_id)
);
CREATE INDEX journal_history_idx ON mindtrace.journal_entries
  (app_user_id, occurred_at_seconds DESC, occurred_at_nanoseconds DESC,
   created_at_seconds DESC, created_at_nanoseconds DESC, entry_id DESC);
CREATE INDEX journal_local_date_idx ON mindtrace.journal_entries(app_user_id, local_date);

CREATE FUNCTION mindtrace.guard_account_write()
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
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'ACCOUNT_REACTIVATION_FORBIDDEN';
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
CREATE TRIGGER account_write BEFORE INSERT OR UPDATE ON mindtrace.accounts
  FOR EACH ROW EXECUTE FUNCTION mindtrace.guard_account_write();

CREATE FUNCTION mindtrace.stamp_record_time()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog
AS $stamp$
DECLARE epoch numeric := extract(epoch FROM clock_timestamp());
BEGIN
  IF TG_TABLE_NAME <> 'auth_identities' THEN
    IF TG_OP = 'UPDATE' AND (NEW.app_user_id IS DISTINCT FROM OLD.app_user_id
        OR NEW.consent_id IS DISTINCT FROM OLD.consent_id) THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'IMMUTABLE_CONSENT_KEY';
    END IF;
  END IF;
  IF TG_TABLE_NAME = 'auth_identities' THEN
    NEW.created_at_seconds := floor(epoch)::bigint;
    NEW.created_at_nanoseconds := ((epoch - floor(epoch)) * 1000000000)::integer;
  ELSIF TG_TABLE_NAME = 'product_consents' THEN
    NEW.accepted_at_seconds := floor(epoch)::bigint;
    NEW.accepted_at_nanoseconds := ((epoch - floor(epoch)) * 1000000000)::integer;
  ELSE
    NEW.decided_at_seconds := floor(epoch)::bigint;
    NEW.decided_at_nanoseconds := ((epoch - floor(epoch)) * 1000000000)::integer;
  END IF;
  RETURN NEW;
END;
$stamp$;
CREATE TRIGGER identity_created BEFORE INSERT ON mindtrace.auth_identities
  FOR EACH ROW EXECUTE FUNCTION mindtrace.stamp_record_time();
CREATE TRIGGER product_consent_time BEFORE INSERT OR UPDATE ON mindtrace.product_consents
  FOR EACH ROW EXECUTE FUNCTION mindtrace.stamp_record_time();
CREATE TRIGGER ai_consent_time BEFORE INSERT OR UPDATE ON mindtrace.ai_processing_consents
  FOR EACH ROW EXECUTE FUNCTION mindtrace.stamp_record_time();

CREATE FUNCTION mindtrace.guard_journal_write()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog
AS $journal$
DECLARE epoch numeric := extract(epoch FROM clock_timestamp());
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.app_user_id IS DISTINCT FROM OLD.app_user_id OR NEW.entry_id IS DISTINCT FROM OLD.entry_id
      OR NEW.created_at_seconds IS DISTINCT FROM OLD.created_at_seconds
      OR NEW.created_at_nanoseconds IS DISTINCT FROM OLD.created_at_nanoseconds
      OR NEW.revision IS DISTINCT FROM OLD.revision THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'IMMUTABLE_JOURNAL_FIELD';
    END IF;
    NEW.revision := OLD.revision + 1;
  ELSE
    NEW.revision := 1;
    NEW.created_at_seconds := floor(epoch)::bigint;
    NEW.created_at_nanoseconds := ((epoch - floor(epoch)) * 1000000000)::integer;
  END IF;
  IF NOT mindtrace.valid_time_zone(NEW.time_zone) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'INVALID_TIME_ZONE';
  END IF;
  IF NEW.local_date IS DISTINCT FROM
    (mindtrace.instant_to_timestamp(NEW.occurred_at_seconds, NEW.occurred_at_nanoseconds) AT TIME ZONE NEW.time_zone)::date THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'INVALID_DATE_SNAPSHOT';
  END IF;
  NEW.updated_at_seconds := floor(epoch)::bigint;
  NEW.updated_at_nanoseconds := ((epoch - floor(epoch)) * 1000000000)::integer;
  RETURN NEW;
END;
$journal$;
CREATE TRIGGER journal_write BEFORE INSERT OR UPDATE ON mindtrace.journal_entries
  FOR EACH ROW EXECUTE FUNCTION mindtrace.guard_journal_write();

-- FORCE includes the table owner; migration maintenance still requires reviewed privileges.
ALTER TABLE mindtrace.accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE mindtrace.accounts FORCE ROW LEVEL SECURITY;
ALTER TABLE mindtrace.auth_identities ENABLE ROW LEVEL SECURITY;
ALTER TABLE mindtrace.auth_identities FORCE ROW LEVEL SECURITY;
ALTER TABLE mindtrace.product_consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE mindtrace.product_consents FORCE ROW LEVEL SECURITY;
ALTER TABLE mindtrace.ai_processing_consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE mindtrace.ai_processing_consents FORCE ROW LEVEL SECURITY;
ALTER TABLE mindtrace.journal_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE mindtrace.journal_entries FORCE ROW LEVEL SECURITY;

CREATE POLICY accounts_owner ON mindtrace.accounts TO mindtrace_app
  USING (app_user_id = mindtrace.current_app_user_id()) WITH CHECK (app_user_id = mindtrace.current_app_user_id());
CREATE POLICY identities_owner ON mindtrace.auth_identities FOR SELECT TO mindtrace_app
  USING (app_user_id = mindtrace.current_app_user_id());
CREATE POLICY product_consents_owner ON mindtrace.product_consents TO mindtrace_app
  USING (app_user_id = mindtrace.current_app_user_id()) WITH CHECK (app_user_id = mindtrace.current_app_user_id());
CREATE POLICY ai_consents_owner ON mindtrace.ai_processing_consents TO mindtrace_app
  USING (app_user_id = mindtrace.current_app_user_id()) WITH CHECK (app_user_id = mindtrace.current_app_user_id());
CREATE POLICY journals_owner ON mindtrace.journal_entries TO mindtrace_app
  USING (app_user_id = mindtrace.current_app_user_id()) WITH CHECK (app_user_id = mindtrace.current_app_user_id());

-- Separate trusted identity provisioning pool, never inherited by the ordinary app role.
CREATE POLICY identity_lookup ON mindtrace.auth_identities FOR SELECT TO mindtrace_identity USING (true);
CREATE POLICY identity_insert ON mindtrace.auth_identities FOR INSERT TO mindtrace_identity WITH CHECK (true);
CREATE POLICY identity_account_insert ON mindtrace.accounts FOR INSERT TO mindtrace_identity WITH CHECK (true);

REVOKE ALL ON ALL TABLES IN SCHEMA mindtrace FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA mindtrace FROM PUBLIC;
GRANT USAGE ON SCHEMA mindtrace TO mindtrace_app, mindtrace_identity;
GRANT USAGE ON TYPE mindtrace.app_user_id, mindtrace.epoch_seconds, mindtrace.nano_fraction TO mindtrace_app, mindtrace_identity;
GRANT EXECUTE ON FUNCTION mindtrace.instant_to_timestamp(bigint, integer), mindtrace.valid_time_zone(text),
  mindtrace.valid_event_tags(text[]), mindtrace.set_local_user(text), mindtrace.current_app_user_id() TO mindtrace_app;
GRANT EXECUTE ON FUNCTION mindtrace.instant_to_timestamp(bigint, integer), mindtrace.valid_time_zone(text) TO mindtrace_identity;
GRANT SELECT ON ALL TABLES IN SCHEMA mindtrace TO mindtrace_app;
GRANT INSERT (app_user_id, locale, time_zone, display_name, safety_region) ON mindtrace.accounts TO mindtrace_app;
GRANT UPDATE (locale, time_zone, display_name, safety_region, status, adult_confirmed_at_seconds, adult_confirmed_at_nanoseconds)
  ON mindtrace.accounts TO mindtrace_app;
GRANT INSERT (app_user_id, consent_id, privacy_accepted, privacy_version, product_boundary_accepted, product_boundary_version, locale),
  UPDATE (privacy_accepted, privacy_version, product_boundary_accepted, product_boundary_version, locale)
  ON mindtrace.product_consents TO mindtrace_app;
GRANT INSERT (app_user_id, consent_id, accepted, ai_processing_version, locale),
  UPDATE (accepted, ai_processing_version, locale) ON mindtrace.ai_processing_consents TO mindtrace_app;
GRANT INSERT (app_user_id, entry_id, mood, stress, energy, sleep_hours, sleep_quality, event_tags, note,
  occurred_at_seconds, occurred_at_nanoseconds, local_date, time_zone),
  UPDATE (mood, stress, energy, sleep_hours, sleep_quality, event_tags, note,
    occurred_at_seconds, occurred_at_nanoseconds, local_date, time_zone)
  ON mindtrace.journal_entries TO mindtrace_app;
GRANT DELETE ON mindtrace.journal_entries TO mindtrace_app;
GRANT SELECT, INSERT (app_user_id, provider, issuer, subject) ON mindtrace.auth_identities TO mindtrace_identity;
GRANT INSERT (app_user_id, locale, time_zone) ON mindtrace.accounts TO mindtrace_identity;

INSERT INTO mindtrace_meta.schema_migrations(version, name, checksum)
VALUES (1, 'accounts_identity_journal', :'migration_sha256');
COMMIT;
