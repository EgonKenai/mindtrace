/* eslint-disable @typescript-eslint/no-require-imports -- Explicit local V2 0007 verifier. */
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const profiles = require("./postgres-test-targets.cjs");

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function makeNormalFeedbackResult() {
  return {
    schemaVersion: "1",
    policyDecision: "allow_generation",
    status: "generated",
    reasonCodes: ["NORMAL_JOURNAL_CONTENT"],
    reflection: "Fictional reflection for P2-A 0007 verification.",
    suggestions: ["Fictional low-risk suggestion for 0007 verification."],
    disclaimer: "Fictional non-medical disclaimer.",
  };
}

function makeCrisisFeedbackResult() {
  return {
    schemaVersion: "1",
    policyDecision: "crisis_redirect",
    status: "crisis_redirect",
    reasonCodes: ["EXPLICIT_IMMEDIATE_SELF_HARM"],
    reflection: "Fictional crisis reflection placeholder.",
    suggestions: ["Fictional crisis resource placeholder."],
    disclaimer: "Fictional non-medical disclaimer.",
  };
}

async function runInUserTx(client, appUserId, fn, { readOnly = false } = {}) {
  await client.query(readOnly ? "BEGIN READ ONLY" : "BEGIN");
  try {
    await client.query("SELECT mindtrace.set_local_user($1)", [appUserId]);
    const out = await fn();
    await client.query("COMMIT");
    return out;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  }
}

async function expectSqlState(fn, expectedCode) {
  await assert.rejects(fn, (error) => error?.code === expectedCode);
}

async function seedCompletedFeedback(appClient, appUserId, entryId, result) {
  const opId = crypto.randomUUID();
  await runInUserTx(appClient, appUserId, async () => {
    await appClient.query(
      "SELECT mindtrace_feedback.operation('claim',$1,1,$2,NULL,NULL)",
      [entryId, opId],
    );
    await appClient.query(
      "SELECT mindtrace_feedback.operation('dispatch',$1,1,$2,NULL,NULL)",
      [entryId, opId],
    );
    await appClient.query(
      "SELECT mindtrace_feedback.operation('complete',$1,1,$2,$3::jsonb,'{}'::jsonb)",
      [entryId, opId, JSON.stringify(result)],
    );
  });
}

async function verifyP2aFeedback0007({
  createClient,
  secrets,
  profile = profiles.target("feedback-v2"),
  report = () => {},
}) {
  if (
    !Array.isArray(secrets) ||
    secrets.length !== 6 ||
    secrets.some((s) => typeof s !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(s))
  ) {
    throw new Error("V2_CREDENTIAL_PAYLOAD_REJECTED");
  }

  const runSuffix = crypto.randomUUID().slice(0, 12);
  const userA = `p2a-v2-user-a-${runSuffix}`;
  const userB = `p2a-v2-user-b-${runSuffix}`;
  const entryA1 = `p2a-entry-a1-${runSuffix}`;
  const entryA2 = `p2a-entry-a2-${runSuffix}`;
  const entryB1 = `p2a-entry-b1-${runSuffix}`;
  const createdUsers = [userA, userB];

  const clients = [];
  const openRole = async (index) => {
    const c = createClient({
      host: profile.host,
      port: profile.port,
      database: profile.database,
      user: profiles.v2Logins[index],
      password: secrets[index],
      ssl: false,
      connectionTimeoutMillis: 3000,
      statement_timeout: 10000,
      query_timeout: 15000,
      options: "-c timezone=UTC -c search_path=pg_catalog",
    });
    c.on?.("error", () => {});
    await c.connect();
    clients.push(c);
    return c;
  };

  let admin;
  let databaseCleanup = false;
  let currentStage = "verify_0007_open";
  const checks = [];

  try {
    admin = await openRole(0);
    const app = await openRole(1);
    const nonAppRoles = [
      await openRole(2),
      await openRole(3),
      await openRole(4),
      await openRole(5),
    ];

    // 1. Catalog, FORCE RLS, ownership, and SECURITY DEFINER boundaries.
    currentStage = "verify_0007_catalog";
    const tableCatalog = (
      await admin.query(
        "SELECT c.relname, c.relrowsecurity AND c.relforcerowsecurity AND r.rolname='mindtrace_feedback_owner' AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication) AS ok FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_roles r ON r.oid=c.relowner WHERE n.nspname='mindtrace_feedback' AND c.relname IN ('suggestion_outcomes','safety_events') ORDER BY c.relname",
      )
    ).rows;
    assert.equal(tableCatalog.length, 2);
    assert.ok(tableCatalog.every((row) => row.ok === true));

    const fnCatalog = (
      await admin.query(
        "SELECT p.proname, p.prosecdef AND p.proconfig=ARRAY['search_path=pg_catalog']::text[] AND r.rolname='mindtrace_feedback_owner' AND NOT has_function_privilege($1,p.oid,'EXECUTE') AS ok FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles r ON r.oid=p.proowner WHERE n.nspname='mindtrace_feedback' AND p.proname IN ('upsert_suggestion_outcome','record_safety_event') ORDER BY p.proname",
        [profiles.v2Logins[5]],
      )
    ).rows;
    assert.equal(fnCatalog.length, 2);
    assert.ok(fnCatalog.every((row) => row.ok === true));
    checks.push("catalog_force_rls_and_security_definer");
    report({ stage: "verify_0007_catalog", passed: true });

    // 2. Seed two fictional active adult accounts, consents, entries, and feedback rows.
    currentStage = "verify_0007_seed";
    const nowSec = Math.floor(Date.now() / 1000);
    for (const u of createdUsers) {
      await admin.query(
        "INSERT INTO mindtrace.accounts (app_user_id, status, time_zone, locale, adult_confirmed_at_seconds, adult_confirmed_at_nanoseconds, created_at_seconds, created_at_nanoseconds, updated_at_seconds, updated_at_nanoseconds) VALUES ($1, 'active', 'Asia/Shanghai', 'zh-CN', $2, 0, $2, 0, $2, 0)",
        [u, nowSec],
      );
      await admin.query(
        "INSERT INTO mindtrace.product_consents (app_user_id, consent_id, privacy_accepted, privacy_version, product_boundary_accepted, product_boundary_version, locale, accepted_at_seconds, accepted_at_nanoseconds) VALUES ($1, '2026-06-22-v1', true, '2026-06-22-v1', true, '2026-06-22-v1', 'zh-CN', $2, 0)",
        [u, nowSec],
      );
      await admin.query(
        "INSERT INTO mindtrace.ai_processing_consents (app_user_id, consent_id, accepted, ai_processing_version, locale, decided_at_seconds, decided_at_nanoseconds) VALUES ($1, 'ai-processing-2026-06-25-v2', true, '2026-06-25-v2', 'zh-CN', $2, 0)",
        [u, nowSec],
      );
    }

    const insertEntry = async (u, entryId) => {
      await admin.query(
        "INSERT INTO mindtrace.journal_entries (app_user_id, entry_id, mood, stress, energy, sleep_hours, sleep_quality, event_tags, note, occurred_at_seconds, occurred_at_nanoseconds, local_date, time_zone, revision, created_at_seconds, created_at_nanoseconds, updated_at_seconds, updated_at_nanoseconds) VALUES ($1, $2, 6, 4, 6, 7.5, 6, ARRAY['work'], 'Fictional 0007 fixture.', $3, 0, '2026-11-26', 'Asia/Shanghai', 1, $3, 0, $3, 0)",
        [u, entryId, nowSec],
      );
    };
    await insertEntry(userA, entryA1);
    await insertEntry(userA, entryA2);
    await insertEntry(userB, entryB1);

    await seedCompletedFeedback(
      app,
      userA,
      entryA1,
      makeNormalFeedbackResult(),
    );
    await seedCompletedFeedback(
      app,
      userA,
      entryA2,
      makeCrisisFeedbackResult(),
    );
    await seedCompletedFeedback(
      app,
      userB,
      entryB1,
      makeNormalFeedbackResult(),
    );
    checks.push("seed_fictional_users_and_feedback");
    report({ stage: "verify_0007_seed", passed: true });

    // 3. Verify upsert_suggestion_outcome RPC behavior & guards.
    currentStage = "verify_0007_outcomes_rpc";
    const outcome1 = await runInUserTx(app, userA, async () => {
      const res = await app.query(
        "SELECT mindtrace_feedback.upsert_suggestion_outcome($1,1,0::smallint,true,4::smallint) AS value",
        [entryA1],
      );
      return res.rows[0].value;
    });
    assert.equal(outcome1.entryId, entryA1);
    assert.equal(outcome1.attempted, true);
    assert.equal(outcome1.helpfulnessRating, 4);

    const outcomeCleared = await runInUserTx(app, userA, async () => {
      const res = await app.query(
        "SELECT mindtrace_feedback.upsert_suggestion_outcome($1,1,0::smallint,false,NULL::smallint) AS value",
        [entryA1],
      );
      return res.rows[0].value;
    });
    assert.equal(outcomeCleared.attempted, false);
    assert.equal(outcomeCleared.helpfulnessRating, null);

    const outcomeFinal = await runInUserTx(app, userA, async () => {
      const res = await app.query(
        "SELECT mindtrace_feedback.upsert_suggestion_outcome($1,1,0::smallint,true,5::smallint) AS value",
        [entryA1],
      );
      return res.rows[0].value;
    });
    assert.equal(outcomeFinal.helpfulnessRating, 5);

    // Invalid payload: attempted=false with non-null rating -> 22023.
    await expectSqlState(
      () =>
        runInUserTx(app, userA, () =>
          app.query(
            "SELECT mindtrace_feedback.upsert_suggestion_outcome($1,1,0::smallint,false,3::smallint)",
            [entryA1],
          ),
        ),
      "22023",
    );

    // Crisis feedback cannot accept suggestion outcome -> 42501.
    await expectSqlState(
      () =>
        runInUserTx(app, userA, () =>
          app.query(
            "SELECT mindtrace_feedback.upsert_suggestion_outcome($1,1,0::smallint,true,4::smallint)",
            [entryA2],
          ),
        ),
      "42501",
    );

    // Cross-user suggestion outcome rejected -> 42501.
    await expectSqlState(
      () =>
        runInUserTx(app, userA, () =>
          app.query(
            "SELECT mindtrace_feedback.upsert_suggestion_outcome($1,1,0::smallint,true,4::smallint)",
            [entryB1],
          ),
        ),
      "42501",
    );

    // User B records own outcome.
    const outcomeB = await runInUserTx(app, userB, async () => {
      const res = await app.query(
        "SELECT mindtrace_feedback.upsert_suggestion_outcome($1,1,0::smallint,true,3::smallint) AS value",
        [entryB1],
      );
      return res.rows[0].value;
    });
    assert.equal(outcomeB.entryId, entryB1);
    assert.equal(outcomeB.helpfulnessRating, 3);
    checks.push("suggestion_outcomes_rpc_and_guards");
    report({ stage: "verify_0007_outcomes_rpc", passed: true });

    // 4. Verify record_safety_event RPC behavior & cross-user rejection.
    currentStage = "verify_0007_safety_events_rpc";
    const eventA1 = await runInUserTx(app, userA, async () => {
      const res = await app.query(
        "SELECT mindtrace_feedback.record_safety_event($1,1,'allow_generation','succeeded','low','low','allow_generation','{}'::text[],ARRAY['NORMAL_JOURNAL_CONTENT'],'2026-11-26-v2','qwen-test','generated') AS id",
        [entryA1],
      );
      return res.rows[0].id;
    });
    assert.match(eventA1, UUID_PATTERN);

    const eventA2 = await runInUserTx(app, userA, async () => {
      const res = await app.query(
        "SELECT mindtrace_feedback.record_safety_event($1,1,'crisis_redirect','skipped',NULL,'imminent','crisis_redirect',ARRAY['intent'],ARRAY['EXPLICIT_IMMEDIATE_SELF_HARM'],'2026-11-26-v2',NULL,'crisis_template') AS id",
        [entryA2],
      );
      return res.rows[0].id;
    });
    assert.match(eventA2, UUID_PATTERN);

    const eventB1 = await runInUserTx(app, userB, async () => {
      const res = await app.query(
        "SELECT mindtrace_feedback.record_safety_event($1,1,'allow_generation','succeeded','low','low','allow_generation','{}'::text[],ARRAY['NORMAL_JOURNAL_CONTENT'],'2026-11-26-v2','qwen-test','generated') AS id",
        [entryB1],
      );
      return res.rows[0].id;
    });
    assert.match(eventB1, UUID_PATTERN);

    // Cross-user safety event rejected -> 42501.
    await expectSqlState(
      () =>
        runInUserTx(app, userA, () =>
          app.query(
            "SELECT mindtrace_feedback.record_safety_event($1,1,'allow_generation','succeeded','low','low','allow_generation','{}'::text[],ARRAY['NORMAL_JOURNAL_CONTENT'],'2026-11-26-v2','qwen-test','generated')",
            [entryB1],
          ),
        ),
      "42501",
    );

    // Null required parameter rejected -> 22023.
    await expectSqlState(
      () =>
        runInUserTx(app, userA, () =>
          app.query(
            "SELECT mindtrace_feedback.record_safety_event($1,1,NULL,'succeeded','low','low','allow_generation','{}'::text[],ARRAY['NORMAL_JOURNAL_CONTENT'],'2026-11-26-v2','qwen-test','generated')",
            [entryA1],
          ),
        ),
      "22023",
    );
    checks.push("safety_events_rpc_and_guards");
    report({ stage: "verify_0007_safety_events_rpc", passed: true });

    // 5. Cross-user RLS isolation & least-privilege grants across all non-privileged roles.
    currentStage = "verify_0007_rls";
    assert.equal(
      (
        await app.query(
          "SELECT entry_id FROM mindtrace_feedback.suggestion_outcomes",
        )
      ).rows.length,
      0,
    );

    const visibleToA = await runInUserTx(app, userA, async () => {
      return (
        await app.query(
          "SELECT app_user_id, entry_id, revision, suggestion_index, attempted, helpfulness_rating FROM mindtrace_feedback.suggestion_outcomes ORDER BY entry_id",
        )
      ).rows;
    });
    assert.equal(visibleToA.length, 1);
    assert.equal(visibleToA[0].app_user_id, userA);
    assert.equal(visibleToA[0].entry_id, entryA1);
    assert.equal(visibleToA[0].helpfulness_rating, 5);

    // mindtrace_app cannot directly write suggestion_outcomes or read/write safety_events.
    await expectSqlState(
      () =>
        runInUserTx(app, userA, () =>
          app.query(
            "DELETE FROM mindtrace_feedback.suggestion_outcomes WHERE entry_id=$1",
            [entryA1],
          ),
        ),
      "42501",
    );
    await expectSqlState(
      () =>
        runInUserTx(app, userA, () =>
          app.query("SELECT event_id FROM mindtrace_feedback.safety_events"),
        ),
      "42501",
    );
    await expectSqlState(
      () =>
        runInUserTx(app, userA, () =>
          app.query("DELETE FROM mindtrace_feedback.safety_events"),
        ),
      "42501",
    );

    // Non-app roles cannot read tables or invoke either RPC.
    for (const roleClient of nonAppRoles) {
      await expectSqlState(
        () =>
          roleClient.query(
            "SELECT entry_id FROM mindtrace_feedback.suggestion_outcomes",
          ),
        "42501",
      );
      await expectSqlState(
        () =>
          roleClient.query(
            "SELECT event_id FROM mindtrace_feedback.safety_events",
          ),
        "42501",
      );
      await expectSqlState(
        () =>
          roleClient.query(
            "SELECT mindtrace_feedback.upsert_suggestion_outcome($1,1,0::smallint,false,NULL::smallint)",
            [entryA1],
          ),
        "42501",
      );
      await expectSqlState(
        () =>
          roleClient.query(
            "SELECT mindtrace_feedback.record_safety_event($1,1,'allow_generation','succeeded','low','low','allow_generation','{}'::text[],ARRAY['NORMAL_JOURNAL_CONTENT'],'2026-11-26-v2',NULL,'generated')",
            [entryA1],
          ),
        "42501",
      );
    }
    checks.push("rls_isolation_and_least_privilege");
    report({ stage: "verify_0007_rls", passed: true });

    // 6. Export coverage: READ ONLY transaction under mindtrace_app reads own suggestion_outcomes, never safety_events.
    currentStage = "verify_0007_export_coverage";
    const exportedOutcomes = await runInUserTx(
      app,
      userA,
      async () => {
        return (
          await app.query(
            "SELECT entry_id, revision, suggestion_index, attempted, helpfulness_rating, updated_at FROM mindtrace_feedback.suggestion_outcomes WHERE app_user_id=$1 ORDER BY updated_at DESC",
            [userA],
          )
        ).rows;
      },
      { readOnly: true },
    );
    assert.equal(exportedOutcomes.length, 1);
    assert.equal(exportedOutcomes[0].entry_id, entryA1);
    assert.equal(exportedOutcomes[0].attempted, true);
    assert.equal(exportedOutcomes[0].helpfulness_rating, 5);

    await expectSqlState(
      () =>
        runInUserTx(
          app,
          userA,
          () =>
            app.query("SELECT event_id FROM mindtrace_feedback.safety_events"),
          { readOnly: true },
        ),
      "42501",
    );
    checks.push("export_readonly_outcomes_included_safety_events_excluded");
    report({ stage: "verify_0007_export_coverage", passed: true });

    // 7. Cascade deletion: journal delete cascades entryA1 outcomes + safety_events; account delete cascades remaining.
    currentStage = "verify_0007_cascade_delete";
    await admin.query(
      "DELETE FROM mindtrace.journal_entries WHERE app_user_id=$1 AND entry_id=$2",
      [userA, entryA1],
    );
    for (const table of [
      "mindtrace_feedback.entries",
      "mindtrace_feedback.suggestion_outcomes",
      "mindtrace_feedback.safety_events",
    ]) {
      assert.equal(
        (
          await admin.query(
            `SELECT count(*)::int AS n FROM ${table} WHERE app_user_id=$1 AND entry_id=$2`,
            [userA, entryA1],
          )
        ).rows[0].n,
        0,
      );
    }
    // entryA2 safety_event still present before account deletion.
    assert.equal(
      (
        await admin.query(
          "SELECT count(*)::int AS n FROM mindtrace_feedback.safety_events WHERE app_user_id=$1 AND entry_id=$2",
          [userA, entryA2],
        )
      ).rows[0].n,
      1,
    );

    await admin.query(
      "DELETE FROM mindtrace.accounts WHERE app_user_id = ANY($1::text[])",
      [createdUsers],
    );
    for (const table of [
      "mindtrace_feedback.entries",
      "mindtrace_feedback.suggestion_outcomes",
      "mindtrace_feedback.safety_events",
    ]) {
      assert.equal(
        (
          await admin.query(
            `SELECT count(*)::int AS n FROM ${table} WHERE app_user_id = ANY($1::text[])`,
            [createdUsers],
          )
        ).rows[0].n,
        0,
      );
    }
    checks.push("journal_and_account_cascade_delete");
    report({ stage: "verify_0007_cascade_delete", passed: true });

    // Final empty-database check.
    currentStage = "verify_0007_cleanup";
    const emptyTables = [
      ...require("./postgres-feedback-migration.cjs").tables,
      "mindtrace_feedback.entries",
      "mindtrace_deletion.tasks",
      "mindtrace_feedback.suggestion_outcomes",
      "mindtrace_feedback.safety_events",
    ];
    for (const table of emptyTables) {
      assert.equal(
        (await admin.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0]
          .n,
        0,
      );
    }
    databaseCleanup = true;
    const summary = {
      stage: "verify_0007_passed",
      passed: true,
      schemaVersion: 7,
      databaseCleanup,
      checks,
    };
    report(summary);
    return summary;
  } catch (error) {
    const rawCode = typeof error?.code === "string" ? error.code : null;
    const sqlState = rawCode && /^[0-9A-Z]{5}$/.test(rawCode) ? rawCode : null;
    report({
      stage: "verify_0007_failed",
      passed: false,
      failureStage: currentStage,
      errorCategory: sqlState ? "sql_failed" : "tool_failed",
      sqlState,
    });
    throw error;
  } finally {
    if (admin) {
      await admin
        .query(
          "DELETE FROM mindtrace.accounts WHERE app_user_id = ANY($1::text[])",
          [createdUsers],
        )
        .catch(() => {});
    }
    await Promise.all(clients.map((c) => c.end().catch(() => {})));
  }
}

module.exports = { verifyP2aFeedback0007 };
