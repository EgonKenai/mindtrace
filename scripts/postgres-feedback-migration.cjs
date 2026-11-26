/* eslint-disable @typescript-eslint/no-require-imports -- Local administrator harness only. */
const fs = require("node:fs"),
  path = require("node:path"),
  crypto = require("node:crypto");
const hashes = [
  [
    "0001_accounts_identity_journal.up.sql",
    "18a7457cc71f15e7969806ade3053be8ba091c6f8cabf031ccde5af87cd5d87d",
  ],
  [
    "0002_auth_storage.up.sql",
    "16b7e889d45c4217f6c12185b35bb10ac5681fc3201ec91ce691bc69e5293693",
  ],
  [
    "0003_session_repository.up.sql",
    "05a606421de6463e2ff6fa6c763a18bb0d1ed2e621ba9a687610c071b2d41efa",
  ],
  [
    "0004_entry_feedback.up.sql",
    "f7c24deba075a1051554493f59e75c967e01da9cf60d33173d281329b58f2300",
  ],
];
const tables = [
  "accounts",
  "auth_identities",
  "product_consents",
  "ai_processing_consents",
  "journal_entries",
]
  .map((t) => "mindtrace." + t)
  .concat(
    [
      "sessions",
      "session_credentials",
      "verification_challenges",
      "rate_limit_buckets",
    ].map((t) => "mindtrace_auth." + t),
  );
async function prepare(client, { root, apply, record }) {
  let sent = false;
  const result = {
    stage: "hashes",
    attempts: 0,
    state: "not_attempted",
    passed: false,
  };
  const save = () => record({ ...result });
  save();
  try {
    const sql = hashes.map(([file, hash]) => {
      const text = fs.readFileSync(
        path.join(root, "db/postgres/migrations", file),
        "utf8",
      );
      if (crypto.createHash("sha256").update(text).digest("hex") !== hash)
        throw new Error("HASH_MISMATCH");
      return text;
    });
    const target = (
      await client.query(
        "SELECT current_user='postgres' AND r.rolsuper AND current_database()='mindtrace_schema_test' AND inet_server_addr()=inet '127.0.0.1' AND inet_server_port()=55432 AND current_setting('server_version_num')::int=160016 AND current_setting('data_directory')='D:/MindTraceLocal/postgres16-test/data' AS ok FROM pg_roles r WHERE rolname=current_user",
      )
    ).rows[0];
    if (target?.ok !== true) throw new Error("TARGET_REJECTED");
    if (
      !(await client.query("SELECT pg_try_advisory_lock(682104004) AS ok"))
        .rows[0]?.ok
    )
      throw new Error("LOCK_REJECTED");
    result.stage = "roles";
    save();
    const expected = [
      ["mindtrace_local_app_test", "mindtrace_app"],
      ["mindtrace_local_identity_test", "mindtrace_identity"],
      ["mindtrace_local_auth_gateway_test", "mindtrace_auth_gateway"],
      ["mindtrace_local_auth_worker_test", "mindtrace_auth_worker"],
      ["mindtrace_local_public_test", null],
    ];
    for (const [name, group] of expected) {
      const r = (
        await client.query(
          "SELECT NOT (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication) AND rolcanlogin AS ok,coalesce((SELECT array_agg(g.rolname::text ORDER BY g.rolname) FROM pg_auth_members m JOIN pg_roles g ON g.oid=m.roleid WHERE m.member=r.oid),ARRAY[]::text[]) AS groups FROM pg_roles r WHERE rolname=$1",
          [name],
        )
      ).rows[0];
      if (
        !r?.ok ||
        JSON.stringify(r.groups) !== JSON.stringify(group ? [group] : [])
      )
        throw new Error("ROLE_REJECTED");
    }
    result.stage = "empty_tables";
    save();
    for (const table of tables)
      if (
        (await client.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0]
          ?.n !== 0
      )
        throw new Error("NONEMPTY");
    result.stage = "versions";
    save();
    const versions = (
      await client.query(
        "SELECT version::int,checksum FROM mindtrace_meta.schema_migrations ORDER BY version",
      )
    ).rows;
    if (
      ![3, 4].includes(versions.length) ||
      versions.some(
        (v, i) => v.version !== i + 1 || v.checksum !== hashes[i][1],
      )
    )
      throw new Error("VERSION_MISMATCH");
    const exists = (
      await client.query(
        "SELECT to_regnamespace('mindtrace_feedback') IS NOT NULL AS present",
      )
    ).rows[0]?.present;
    if (versions.length === 4) {
      if (
        !exists ||
        (
          await client.query(
            "SELECT count(*)::int AS n FROM mindtrace_feedback.entries",
          )
        ).rows[0]?.n !== 0
      )
        throw new Error("EXISTING_SCHEMA_REJECTED");
      result.state = "already_applied";
    } else {
      if (
        exists ||
        (
          await client.query(
            "SELECT EXISTS(SELECT FROM pg_roles WHERE rolname='mindtrace_feedback_owner') AS present",
          )
        ).rows[0]?.present
      )
        throw new Error("RESIDUE_REJECTED");
      if (!apply) throw new Error("EXPLICIT_APPLY_REQUIRED");
      result.stage = "migration_dispatched";
      result.attempts = 1;
      result.state = "outcome_unknown";
      save();
      sent = true;
      await client.query(
        sql[3].replace(":'migration_sha256'", `'${hashes[3][1]}'`),
      );
      result.stage = "registration_check";
      save();
      const row = (
        await client.query(
          "SELECT checksum FROM mindtrace_meta.schema_migrations WHERE version=4",
        )
      ).rows[0];
      if (row?.checksum !== hashes[3][1])
        throw new Error("REGISTRATION_UNKNOWN");
      result.state = "applied";
    }
    result.stage = "complete";
    result.passed = true;
    save();
    return result;
  } catch (error) {
    const known = new Set([
      "HASH_MISMATCH",
      "TARGET_REJECTED",
      "LOCK_REJECTED",
      "ROLE_REJECTED",
      "NONEMPTY",
      "VERSION_MISMATCH",
      "EXISTING_SCHEMA_REJECTED",
      "RESIDUE_REJECTED",
      "EXPLICIT_APPLY_REQUIRED",
      "REGISTRATION_UNKNOWN",
    ]);
    result.reason = known.has(error?.message)
      ? error.message
      : "DATABASE_OR_TOOL_FAILURE";
    const states = new Set([
      "28P01",
      "42501",
      "23505",
      "23514",
      "57014",
      "08001",
      "08006",
    ]);
    if (states.has(error?.code)) result.sqlState = error.code;
    result.failure = sent
      ? "MIGRATION_OUTCOME_REQUIRES_REVIEW"
      : "PREFLIGHT_REJECTED";
    save();
    throw new Error(result.failure);
  } finally {
    await client.query("SELECT pg_advisory_unlock(682104004)").catch(() => {});
  }
}
async function inspect(
  client,
  { root, record, stateMode = false, fixtureRun, collectKeys = false },
) {
  const result = {
    mode: stateMode ? "readonly_state" : "readonly",
    stage: "connect",
    passed: false,
    status: "review_required",
    historicalValid: false,
    versions: [],
    tableCounts: [],
    objects: [],
    roles: [],
    residuals: [],
  };
  const save = () => record({ ...result });
  save();
  try {
    await client.query(
      collectKeys
        ? "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"
        : "BEGIN READ ONLY",
    );
    await client.query("SET LOCAL statement_timeout='5s'");
    result.stage = "target";
    save();
    const target = (
      await client.query(
        "SELECT current_user='postgres' AND r.rolsuper AND current_database()='mindtrace_schema_test' AND inet_server_addr()=inet '127.0.0.1' AND inet_server_port()=55432 AND current_setting('server_version_num')::int=160016 AND current_setting('data_directory')='D:/MindTraceLocal/postgres16-test/data' AND current_setting('transaction_read_only')='on' AS ok FROM pg_roles r WHERE rolname=current_user",
      )
    ).rows[0];
    if (target?.ok !== true) throw new Error("INSPECTION_TARGET_REJECTED");
    result.stage = "hashes_and_registration";
    save();
    for (const [file, hash] of hashes) {
      if (
        crypto
          .createHash("sha256")
          .update(
            fs.readFileSync(path.join(root, "db/postgres/migrations", file)),
          )
          .digest("hex") !== hash
      )
        throw new Error("INSPECTION_FILE_HASH_REJECTED");
    }
    result.reviewedUpHash = hashes[3][1];
    result.versions = (
      await client.query(
        "SELECT version::int,checksum FROM mindtrace_meta.schema_migrations ORDER BY version",
      )
    ).rows;
    result.historicalValid =
      result.versions.length >= 3 &&
      hashes
        .slice(0, 3)
        .every(
          ([, hash], i) =>
            result.versions[i]?.version === i + 1 &&
            result.versions[i]?.checksum === hash,
        );
    result.stage = "catalog";
    save();
    result.schemaPresent =
      (
        await client.query(
          "SELECT to_regnamespace('mindtrace_feedback') IS NOT NULL AS present",
        )
      ).rows[0]?.present === true;
    result.objects = (
      await client.query(
        "SELECT 'relation' AS kind,c.relname AS name,c.relkind::text AS detail,r.rolname AS owner FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_roles r ON r.oid=c.relowner WHERE n.nspname='mindtrace_feedback' UNION ALL SELECT 'function',p.proname,pg_get_function_identity_arguments(p.oid),r.rolname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles r ON r.oid=p.proowner WHERE n.nspname='mindtrace_feedback' UNION ALL SELECT 'type',t.typname,t.typtype::text,r.rolname FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace JOIN pg_roles r ON r.oid=t.typowner WHERE n.nspname='mindtrace_feedback' ORDER BY kind,name",
      )
    ).rows;
    result.roles = (
      await client.query(
        "SELECT rolname,rolcanlogin,rolsuper,rolbypassrls,rolcreatedb,rolcreaterole,rolreplication FROM pg_roles WHERE rolname IN ('mindtrace_owner','mindtrace_app','mindtrace_identity','mindtrace_auth_gateway','mindtrace_auth_worker','mindtrace_auth_executor','mindtrace_feedback_owner') ORDER BY rolname",
      )
    ).rows;
    result.residuals = (
      await client.query(
        "SELECT 'function' AS kind,p.proname AS name FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='mindtrace' AND p.proname='invalidate_feedback_consent' UNION ALL SELECT 'policy',p.polname FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='mindtrace' AND p.polname IN ('feedback_accounts','feedback_journals','feedback_ai_consent','feedback_product_consent') UNION ALL SELECT 'trigger',t.tgname FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='mindtrace' AND t.tgname='feedback_consent_invalidation' UNION ALL SELECT 'role_dependency',s.deptype::text FROM pg_shdepend s JOIN pg_roles r ON r.oid=s.refobjid WHERE s.refclassid='pg_authid'::regclass AND r.rolname='mindtrace_feedback_owner'",
      )
    ).rows;
    result.stage = "empty_tables";
    save();
    for (const table of tables) {
      const n = (await client.query(`SELECT count(*)::int AS n FROM ${table}`))
        .rows[0]?.n;
      result.tableCounts.push({ table, count: n });
    }
    if (stateMode) {
      result.stage = "feedback_catalog";
      save();
      result.feedbackPresent =
        (
          await client.query(
            "SELECT to_regclass('mindtrace_feedback.entries') IS NOT NULL AS present",
          )
        ).rows[0]?.present === true;
      result.tableSecurity = (
        await client.query(
          "SELECT c.relname AS name,c.relrowsecurity,c.relforcerowsecurity,r.rolname AS owner FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_roles r ON r.oid=c.relowner WHERE n.nspname='mindtrace_feedback' AND c.relkind='r'",
        )
      ).rows;
      result.functionSecurity = (
        await client.query(
          "SELECT p.proname AS name,r.rolname AS owner,p.prosecdef,ARRAY(SELECT s FROM unnest(p.proconfig) s WHERE s LIKE 'search_path=%') AS search_path,EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0 AND a.privilege_type='EXECUTE') AS public_execute FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles r ON r.oid=p.proowner WHERE n.nspname='mindtrace_feedback' ORDER BY name",
        )
      ).rows;
      result.indexes = (
        await client.query(
          "SELECT ci.relname AS name,i.indisunique,i.indisprimary,i.indisvalid FROM pg_index i JOIN pg_class t ON t.oid=i.indrelid JOIN pg_namespace n ON n.oid=t.relnamespace JOIN pg_class ci ON ci.oid=i.indexrelid WHERE n.nspname='mindtrace_feedback' ORDER BY name",
        )
      ).rows;
      result.policies = (
        await client.query(
          "SELECT p.polname AS name,p.polcmd::text AS command,p.polpermissive,ARRAY(SELECT r.rolname FROM pg_roles r WHERE r.oid=ANY(p.polroles) ORDER BY r.rolname) AS roles,position('current_app_user_id()' in coalesce(pg_get_expr(p.polqual,p.polrelid),''))>0 AS uses_transaction_user FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='mindtrace_feedback' ORDER BY name",
        )
      ).rows;
      result.constraints = (
        await client.query(
          "SELECT con.conname AS name,con.contype::text AS kind,con.convalidated,con.confdeltype::text AS delete_action FROM pg_constraint con JOIN pg_class c ON c.oid=con.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='mindtrace_feedback' ORDER BY name",
        )
      ).rows;
      if (result.feedbackPresent) {
        result.tableCounts.push({
          table: "mindtrace_feedback.entries",
          count: (
            await client.query(
              "SELECT count(*)::int AS n FROM mindtrace_feedback.entries",
            )
          ).rows[0]?.n,
        });
        result.effectivePrivileges = (
          await client.query(
            "SELECT r.rolname AS name,has_schema_privilege(r.oid,'mindtrace_feedback','USAGE') AS schema_usage,has_table_privilege(r.oid,'mindtrace_feedback.entries','SELECT') AS direct_select,has_table_privilege(r.oid,'mindtrace_feedback.entries','INSERT') AS direct_insert,has_table_privilege(r.oid,'mindtrace_feedback.entries','UPDATE') AS direct_update,has_table_privilege(r.oid,'mindtrace_feedback.entries','DELETE') AS direct_delete,pg_has_role(r.oid,'mindtrace_feedback_owner','MEMBER') AS owner_membership FROM pg_roles r WHERE r.rolname IN ('mindtrace_local_app_test','mindtrace_local_identity_test','mindtrace_local_auth_gateway_test','mindtrace_local_auth_worker_test','mindtrace_local_public_test') ORDER BY name",
          )
        ).rows;
        result.functionPrivileges = (
          await client.query(
            "SELECT r.rolname AS role,p.proname AS name,has_function_privilege(r.oid,p.oid,'EXECUTE') AS execute FROM pg_roles r CROSS JOIN pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='mindtrace_feedback' AND r.rolname IN ('mindtrace_local_app_test','mindtrace_local_identity_test','mindtrace_local_auth_gateway_test','mindtrace_local_auth_worker_test','mindtrace_local_public_test') ORDER BY role,name",
          )
        ).rows;
      }
      result.fixtureCandidates = {
        classification: "candidate_only_not_cleanup_authorization",
        run: fixtureRun ?? null,
        counts: [],
      };
      if (fixtureRun) {
        result.stage = "fixture_provenance";
        save();
        if (
          !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(
            fixtureRun,
          )
        )
          throw new Error("FIXTURE_RUN_REJECTED");
        const proofFile = path.join(
          root,
          ".tmp",
          `china-browser-${fixtureRun}.json`,
        );
        if (fs.lstatSync(proofFile).isSymbolicLink())
          throw new Error("FIXTURE_EVIDENCE_REJECTED");
        const proof = JSON.parse(fs.readFileSync(proofFile, "utf8"));
        if (
          proof.run !== fixtureRun ||
          proof.probe !== false ||
          proof.businessTestsStarted !== true ||
          proof.realCloudBaseCalls !== 0
        )
          throw new Error("FIXTURE_EVIDENCE_REJECTED");
        const owned =
          "SELECT app_user_id FROM mindtrace.auth_identities WHERE provider='cloudbase' AND issuer='cloudbase:ap-shanghai:fictional-browser' AND left(subject,length($1))=$1";
        const prefix = `fictional-browser-${fixtureRun}-`;
        result.stage = "fixture_counts";
        save();
        for (const table of tables
          .slice(0, 6)
          .concat(
            result.feedbackPresent ? ["mindtrace_feedback.entries"] : [],
          )) {
          const n = (
            await client.query(
              `SELECT count(*)::int AS n FROM ${table} WHERE app_user_id IN (${owned})`,
              [prefix],
            )
          ).rows[0]?.n;
          result.fixtureCandidates.counts.push({ table, count: n });
        }
        result.fixtureCandidates.counts.push({
          table: "mindtrace_auth.session_credentials",
          count: (
            await client.query(
              `SELECT count(*)::int AS n FROM mindtrace_auth.session_credentials c JOIN mindtrace_auth.sessions s ON s.session_id=c.session_id WHERE s.app_user_id IN (${owned})`,
              [prefix],
            )
          ).rows[0]?.n,
        });
        result.fixtureCandidates.unattributableTables = [
          "mindtrace_auth.verification_challenges",
          "mindtrace_auth.rate_limit_buckets",
        ];
      }
      if (collectKeys) {
        result.stage = "candidate_primary_key_graph";
        save();
        if (!fixtureRun) throw new Error("FIXTURE_RUN_REJECTED");
        const {
          capture,
          analyze,
        } = require("./postgres-feedback-cleanup-plan.cjs");
        const graph = await capture(client, fixtureRun, result.tableCounts);
        try {
          result.keyGraph = analyze(graph);
        } catch {
          result.keyGraph = {
            keyGraphValid: false,
            cleanupAuthorized: false,
            failure: "CANDIDATE_KEY_GRAPH_REJECTED",
          };
        }
      }
      await client.query("ROLLBACK");
      result.passed =
        result.historicalValid &&
        result.versions.length === 4 &&
        result.versions[3]?.checksum === hashes[3][1];
      result.status = result.passed
        ? "state_inspection_complete_review_required"
        : "review_required";
      result.stage = "complete";
      save();
      return result;
    }
    result.relatedRolesValid =
      result.roles.length === 6 &&
      result.roles.every((r) =>
        [
          "rolcanlogin",
          "rolsuper",
          "rolbypassrls",
          "rolcreatedb",
          "rolcreaterole",
          "rolreplication",
        ].every((k) => r[k] === false),
      );
    const clean =
      result.historicalValid &&
      result.relatedRolesValid &&
      result.versions.length === 3 &&
      !result.schemaPresent &&
      result.objects.length === 0 &&
      !result.roles.some((r) => r.rolname === "mindtrace_feedback_owner") &&
      result.residuals.length === 0 &&
      result.tableCounts.every((t) => t.count === 0);
    await client.query("ROLLBACK");
    result.passed = clean;
    result.status = clean ? "complete_rollback_confirmed" : "review_required";
    result.stage = "complete";
    save();
    return result;
  } catch (error) {
    result.failure = "READONLY_INSPECTION_FAILED";
    const allowed = new Set([
      "28P01",
      "42501",
      "42P01",
      "57014",
      "08001",
      "08006",
      "42601",
      "42702",
      "42703",
      "42804",
      "42883",
    ]);
    if (allowed.has(error?.code)) result.sqlState = error.code;
    save();
    throw new Error("READONLY_INSPECTION_FAILED");
  } finally {
    await client.query("ROLLBACK").catch(() => {});
  }
}
module.exports = { prepare, inspect, hashes, tables };
if (require.main === module) {
  const run = process.argv[2],
    mode = process.argv[3],
    root = path.resolve(__dirname, "..");
  if (
    !/^[a-f0-9]{32}$/.test(run ?? "") ||
    !["apply", "verify", "inspect", "inspect-state", "inspect-keys"].includes(
      mode,
    ) ||
    (["inspect-state", "inspect-keys"].includes(mode) &&
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(
        process.argv[4] ?? "",
      )) ||
    process.cwd() !== root ||
    process.env.MINDTRACE_PG_FEEDBACK_AUTHORIZATION !== "LOCAL_FEEDBACK_ONLY" ||
    process.env.MINDTRACE_PG_HOST !== "127.0.0.1" ||
    process.env.MINDTRACE_PG_PORT !== "55432" ||
    process.env.MINDTRACE_PG_DATABASE !== "mindtrace_schema_test" ||
    Object.keys(process.env).some((k) => k.startsWith("PG"))
  )
    throw new Error("LOCAL_FEEDBACK_GATE_REQUIRED");
  const { Client } = require("pg");
  const client = new Client({
    host: "127.0.0.1",
    port: 55432,
    database: "mindtrace_schema_test",
    user: "postgres",
    password: process.env.MINDTRACE_PG_TEST_ADMIN_PASSWORD,
    ssl: false,
    connectionTimeoutMillis: 3000,
    statement_timeout: 30000,
    query_timeout: 35000,
  });
  const file = path.join(
    root,
    ".tmp",
    "postgres-auth-launch-" + run,
    mode === "inspect-keys"
      ? "feedback-key-inspection.json"
      : mode === "inspect-state"
        ? "feedback-state-inspection.json"
        : mode === "inspect"
          ? "feedback-inspection.json"
          : "feedback-migration.json",
  );
  client.on("error", () => {});
  let last = {
    stage: "connect",
    attempts: 0,
    state: "not_attempted",
    passed: false,
  };
  const record = (r) => {
    last = r;
    fs.writeFileSync(file, JSON.stringify(r));
  };
  (async () => {
    try {
      record(last);
      await client.connect();
      const outcome = await (mode.startsWith("inspect") ? inspect : prepare)(
        client,
        {
          stateMode: ["inspect-state", "inspect-keys"].includes(mode),
          collectKeys: mode === "inspect-keys",
          fixtureRun: process.argv[4],
          root,
          apply: mode === "apply",
          record,
        },
      );
      if (outcome.passed !== true) process.exitCode = 1;
    } catch {
      process.exitCode = 1;
      try {
        record({
          ...last,
          passed: false,
          failure:
            last.failure ??
            (last.stage === "connect"
              ? "LOCAL_CONNECTION_FAILED"
              : "MIGRATION_REVIEW_REQUIRED"),
        });
      } catch {
        /* A missing result is itself a stop condition; no retry. */
      }
    } finally {
      await client.end().catch(() => {
        process.exitCode = 1;
      });
    }
  })();
}
