/* eslint-disable @typescript-eslint/no-require-imports -- Explicit local V2 0008 verifier. */
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const profiles = require("./postgres-test-targets.cjs");

const P2B_TABLES = [
  "mindtrace.action_plans",
  "mindtrace.plan_actions",
  "mindtrace.plan_suggestions",
  "mindtrace.long_term_insights",
];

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

async function verifyP2bLongTermPlans0008({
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
  const userA = `p2b-v2-user-a-${runSuffix}`;
  const userB = `p2b-v2-user-b-${runSuffix}`;
  const planA1 = `p2b-plan-a1-${runSuffix}`;
  const planA2 = `p2b-plan-a2-${runSuffix}`;
  const planB1 = `p2b-plan-b1-${runSuffix}`;
  const actionA1 = `p2b-act-a1-${runSuffix}`;
  const actionA2 = `p2b-act-a2-${runSuffix}`;
  const actionB1 = `p2b-act-b1-${runSuffix}`;
  const suggestionA1 = `p2b-sug-a1-${runSuffix}`;
  const suggestionA2 = `p2b-sug-a2-${runSuffix}`;
  const suggestionB1 = `p2b-sug-b1-${runSuffix}`;
  const insightA1 = `p2b-ins-a1-${runSuffix}`;
  const insightA2 = `p2b-ins-a2-${runSuffix}`;
  const insightB1 = `p2b-ins-b1-${runSuffix}`;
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
  let currentStage = "verify_0008_open";
  const checks = [];

  const sampleSuggestedActions = JSON.stringify([
    {
      title: "Fictional evening wind-down",
      description: "Low-risk fictional step",
      linkedTags: ["work"],
      suggestedDueInDays: 3,
    },
  ]);
  const samplePatterns = JSON.stringify([
    {
      title: "Fictional rhythm pattern",
      description: "Observed fictional weekday logging rhythm.",
      confidence: "low",
      relatedTags: ["work"],
    },
  ]);
  const sampleGentleSuggestions = JSON.stringify([
    {
      title: "Fictional short pause",
      description: "Take a brief low-risk pause.",
      riskLevel: "low",
      suggestedActionType: "rest",
    },
  ]);
  const sampleSnapshot = JSON.stringify({
    summaryWindow: 14,
    startDate: "2026-11-13",
    endDate: "2026-11-26",
    entryCount: 4,
    moodAverage: 7.0,
    stressAverage: 5.0,
    energyAverage: 6.5,
    sleepAverage: 7.2,
    sleepQualityAverage: 6.8,
    mostCommonTags: [{ tag: "work", count: 3 }],
    notablePatterns: ["Fictional neutral summary pattern."],
    missingDays: ["2026-11-14"],
  });
  const sampleMetadata = JSON.stringify({
    sourceType: "safe_fallback",
    modelVersion: "unconfigured",
    promptVersion: "2026-11-26-v1",
    safetyPolicyVersion: "2026-11-26-v2",
  });

  try {
    admin = await openRole(0);
    const app = await openRole(1);
    const nonAppRoles = [
      await openRole(2),
      await openRole(3),
      await openRole(4),
      await openRole(5),
    ];

    // 1. Catalog, FORCE RLS, ownership, and trigger/helper function boundaries.
    currentStage = "verify_0008_catalog";
    const tableCatalog = (
      await admin.query(
        "SELECT c.relname, c.relrowsecurity AND c.relforcerowsecurity AND r.rolname='mindtrace_owner' AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication) AS ok FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_roles r ON r.oid=c.relowner WHERE n.nspname='mindtrace' AND c.relname IN ('action_plans','plan_actions','plan_suggestions','long_term_insights') ORDER BY c.relname",
      )
    ).rows;
    assert.equal(tableCatalog.length, 4);
    assert.ok(tableCatalog.every((row) => row.ok === true));

    const fnCatalog = (
      await admin.query(
        "SELECT p.proname, (NOT p.prosecdef) AND p.proconfig=ARRAY['search_path=pg_catalog']::text[] AND r.rolname='mindtrace_owner' AND NOT has_function_privilege($1,p.oid,'EXECUTE') AS ok FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles r ON r.oid=p.proowner WHERE n.nspname='mindtrace' AND p.proname IN ('valid_optional_event_tags','guard_action_plan_write','guard_plan_action_write','guard_plan_suggestion_write','guard_long_term_insight_write') ORDER BY p.proname",
        [profiles.v2Logins[5]],
      )
    ).rows;
    assert.equal(fnCatalog.length, 5);
    assert.ok(fnCatalog.every((row) => row.ok === true));
    checks.push("catalog_force_rls_and_owner_functions");
    report({ stage: "verify_0008_catalog", passed: true });

    // 2. Seed two fictional active adult accounts with consents.
    currentStage = "verify_0008_seed";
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
    checks.push("seed_fictional_users");
    report({ stage: "verify_0008_seed", passed: true });

    // 3. Action plans & plan actions CRUD + trigger/column-privilege guards.
    currentStage = "verify_0008_plans_crud";
    await runInUserTx(app, userA, async () => {
      await app.query(
        "INSERT INTO mindtrace.action_plans (app_user_id, plan_id, title, description, status, source_type, source_suggestion_id, start_date, target_date, check_in_frequency, linked_tags) VALUES ($1, $2, 'Fictional manual plan A1', 'Low-risk step', 'active', 'manual', NULL, '2026-11-26', NULL, 'weekly', ARRAY['work'])",
        [userA, planA1],
      );
      await app.query(
        "INSERT INTO mindtrace.plan_actions (app_user_id, plan_id, action_id, title, description, status, due_date) VALUES ($1, $2, $3, 'Fictional action A1', '', 'todo', NULL)",
        [userA, planA1, actionA1],
      );
      await app.query(
        "INSERT INTO mindtrace.plan_actions (app_user_id, plan_id, action_id, title, description, status, due_date) VALUES ($1, $2, $3, 'Fictional action A2', '', 'todo', NULL)",
        [userA, planA1, actionA2],
      );
    });

    await runInUserTx(app, userB, async () => {
      await app.query(
        "INSERT INTO mindtrace.action_plans (app_user_id, plan_id, title, description, status, source_type, source_suggestion_id, start_date, target_date, check_in_frequency, linked_tags) VALUES ($1, $2, 'Fictional manual plan B1', '', 'active', 'manual', NULL, '2026-11-26', NULL, 'none', '{}'::text[])",
        [userB, planB1],
      );
      await app.query(
        "INSERT INTO mindtrace.plan_actions (app_user_id, plan_id, action_id, title, description, status, due_date) VALUES ($1, $2, $3, 'Fictional action B1', '', 'todo', NULL)",
        [userB, planB1, actionB1],
      );
    });

    // Marking action done auto-sets completed_at; changing away from done clears completed_at.
    const doneRow = await runInUserTx(app, userA, async () => {
      return (
        await app.query(
          "UPDATE mindtrace.plan_actions SET status='done' WHERE plan_id=$1 AND action_id=$2 RETURNING status, completed_at",
          [planA1, actionA1],
        )
      ).rows[0];
    });
    assert.equal(doneRow.status, "done");
    assert.ok(doneRow.completed_at !== null);

    const skippedRow = await runInUserTx(app, userA, async () => {
      return (
        await app.query(
          "UPDATE mindtrace.plan_actions SET status='skipped' WHERE plan_id=$1 AND action_id=$2 RETURNING status, completed_at",
          [planA1, actionA1],
        )
      ).rows[0];
    });
    assert.equal(skippedRow.status, "skipped");
    assert.equal(skippedRow.completed_at, null);

    // Column privilege & CHECK guards: direct update of source_type or schema_version -> 42501; manual + source_suggestion_id -> 23514.
    await expectSqlState(
      () =>
        runInUserTx(app, userA, () =>
          app.query(
            "UPDATE mindtrace.action_plans SET source_type='ai_suggested' WHERE plan_id=$1",
            [planA1],
          ),
        ),
      "42501",
    );
    await expectSqlState(
      () =>
        runInUserTx(app, userA, () =>
          app.query(
            "UPDATE mindtrace.plan_actions SET schema_version=1 WHERE plan_id=$1 AND action_id=$2",
            [planA1, actionA1],
          ),
        ),
      "42501",
    );
    await expectSqlState(
      () =>
        runInUserTx(app, userA, () =>
          app.query(
            "INSERT INTO mindtrace.action_plans (app_user_id, plan_id, title, description, status, source_type, source_suggestion_id, start_date, target_date, check_in_frequency, linked_tags) VALUES ($1, $2, 'Invalid manual', '', 'active', 'manual', 'sug-bad', '2026-11-26', NULL, 'none', '{}'::text[])",
            [userA, `bad-${runSuffix}`],
          ),
        ),
      "23514",
    );
    checks.push("action_plans_and_actions_crud_and_guards");
    report({ stage: "verify_0008_plans_crud", passed: true });

    // 4. Plan suggestions & long-term insights state-machine triggers & immutability.
    currentStage = "verify_0008_draft_transitions";
    await runInUserTx(app, userA, async () => {
      for (const sid of [suggestionA1, suggestionA2]) {
        await app.query(
          "INSERT INTO mindtrace.plan_suggestions (app_user_id, suggestion_id, summary_window, start_date, end_date, status, safety_label, title, description, rationale, linked_tags, suggested_actions, metadata) VALUES ($1, $2, 14, '2026-11-13', '2026-11-26', 'draft', 'low_risk', 'Fictional suggestion', 'Low-risk draft', 'Based on fictional summary.', ARRAY['work'], $3::jsonb, $4::jsonb)",
          [userA, sid, sampleSuggestedActions, sampleMetadata],
        );
      }
      await app.query(
        "INSERT INTO mindtrace.action_plans (app_user_id, plan_id, title, description, status, source_type, source_suggestion_id, start_date, target_date, check_in_frequency, linked_tags) VALUES ($1, $2, 'Accepted AI plan A2', 'User confirmed', 'active', 'ai_suggested', $3, '2026-11-26', NULL, 'weekly', ARRAY['work'])",
        [userA, planA2, suggestionA1],
      );
      for (const iid of [insightA1, insightA2]) {
        await app.query(
          "INSERT INTO mindtrace.long_term_insights (app_user_id, insight_id, summary_window, start_date, end_date, status, safety_label, title, overview, patterns, strengths, watch_points, gentle_suggestions, plan_suggestion_refs, source_summary_snapshot, metadata) VALUES ($1, $2, 14, '2026-11-13', '2026-11-26', 'draft', 'safe_fallback', 'Fictional insight', 'Non-diagnostic fictional reflection.', $3::jsonb, '[\"Steady logging\"]'::jsonb, '[\"Missing day\"]'::jsonb, $4::jsonb, '{}'::text[], $5::jsonb, $6::jsonb)",
          [
            userA,
            iid,
            samplePatterns,
            sampleGentleSuggestions,
            sampleSnapshot,
            sampleMetadata,
          ],
        );
      }
    });

    await runInUserTx(app, userB, async () => {
      await app.query(
        "INSERT INTO mindtrace.plan_suggestions (app_user_id, suggestion_id, summary_window, start_date, end_date, status, safety_label, title, description, rationale, linked_tags, suggested_actions, metadata) VALUES ($1, $2, 7, '2026-11-20', '2026-11-26', 'draft', 'safe_fallback', 'Fictional suggestion B', 'Low-risk draft B', 'Fictional rationale B', '{}'::text[], $3::jsonb, $4::jsonb)",
        [userB, suggestionB1, sampleSuggestedActions, sampleMetadata],
      );
      await app.query(
        "INSERT INTO mindtrace.long_term_insights (app_user_id, insight_id, summary_window, start_date, end_date, status, safety_label, title, overview, patterns, strengths, watch_points, gentle_suggestions, plan_suggestion_refs, source_summary_snapshot, metadata) VALUES ($1, $2, 7, '2026-11-20', '2026-11-26', 'draft', 'low_risk', 'Fictional insight B', 'Non-diagnostic B.', $3::jsonb, '[]'::jsonb, '[]'::jsonb, $4::jsonb, '{}'::text[], $5::jsonb, $6::jsonb)",
        [
          userB,
          insightB1,
          samplePatterns,
          sampleGentleSuggestions,
          sampleSnapshot,
          sampleMetadata,
        ],
      );
    });

    // Suggestion: accepted without accepted_plan_id -> 23514; immutable title -> 42501.
    await expectSqlState(
      () =>
        runInUserTx(app, userA, () =>
          app.query(
            "UPDATE mindtrace.plan_suggestions SET status='accepted', accepted_plan_id=NULL WHERE suggestion_id=$1",
            [suggestionA1],
          ),
        ),
      "23514",
    );
    await expectSqlState(
      () =>
        runInUserTx(app, userA, () =>
          app.query(
            "UPDATE mindtrace.plan_suggestions SET title='Tampered' WHERE suggestion_id=$1",
            [suggestionA1],
          ),
        ),
      "42501",
    );

    // Valid transitions: suggestionA1 draft->accepted, suggestionA2 draft->dismissed; repeat rejected -> 23514.
    await runInUserTx(app, userA, async () => {
      await app.query(
        "UPDATE mindtrace.plan_suggestions SET status='accepted', accepted_plan_id=$2 WHERE suggestion_id=$1",
        [suggestionA1, planA2],
      );
      await app.query(
        "UPDATE mindtrace.plan_suggestions SET status='dismissed' WHERE suggestion_id=$1",
        [suggestionA2],
      );
    });
    await expectSqlState(
      () =>
        runInUserTx(app, userA, () =>
          app.query(
            "UPDATE mindtrace.plan_suggestions SET status='dismissed' WHERE suggestion_id=$1",
            [suggestionA1],
          ),
        ),
      "23514",
    );

    // Insight: immutable overview -> 42501; valid draft->saved & draft->dismissed; repeat rejected -> 23514.
    await expectSqlState(
      () =>
        runInUserTx(app, userA, () =>
          app.query(
            "UPDATE mindtrace.long_term_insights SET overview='Tampered' WHERE insight_id=$1",
            [insightA1],
          ),
        ),
      "42501",
    );
    await runInUserTx(app, userA, async () => {
      await app.query(
        "UPDATE mindtrace.long_term_insights SET status='saved' WHERE insight_id=$1",
        [insightA1],
      );
      await app.query(
        "UPDATE mindtrace.long_term_insights SET status='dismissed' WHERE insight_id=$1",
        [insightA2],
      );
    });
    await expectSqlState(
      () =>
        runInUserTx(app, userA, () =>
          app.query(
            "UPDATE mindtrace.long_term_insights SET status='dismissed' WHERE insight_id=$1",
            [insightA1],
          ),
        ),
      "23514",
    );
    checks.push("draft_state_transitions_and_immutability");
    report({ stage: "verify_0008_draft_transitions", passed: true });

    // 5. Cross-user RLS isolation & least-privilege grants across all non-privileged roles.
    currentStage = "verify_0008_rls";
    for (const table of P2B_TABLES) {
      assert.equal(
        (await app.query(`SELECT app_user_id FROM ${table}`)).rows.length,
        0,
      );
    }

    await runInUserTx(app, userA, async () => {
      for (const table of P2B_TABLES) {
        const rows = (await app.query(`SELECT app_user_id FROM ${table}`)).rows;
        assert.ok(rows.length > 0);
        assert.ok(rows.every((r) => r.app_user_id === userA));
      }
      const crossUpdate = await app.query(
        "UPDATE mindtrace.action_plans SET status='paused' WHERE plan_id=$1",
        [planB1],
      );
      assert.equal(crossUpdate.rowCount, 0);
      const crossDelete = await app.query(
        "DELETE FROM mindtrace.action_plans WHERE plan_id=$1",
        [planB1],
      );
      assert.equal(crossDelete.rowCount, 0);
    });

    // Cross-user INSERT under userA context rejected by RLS WITH CHECK -> 42501.
    await expectSqlState(
      () =>
        runInUserTx(app, userA, () =>
          app.query(
            "INSERT INTO mindtrace.action_plans (app_user_id, plan_id, title, description, status, source_type, source_suggestion_id, start_date, target_date, check_in_frequency, linked_tags) VALUES ($1, $2, 'Cross insert', '', 'active', 'manual', NULL, '2026-11-26', NULL, 'none', '{}'::text[])",
            [userB, `cross-${runSuffix}`],
          ),
        ),
      "42501",
    );

    // mindtrace_app cannot DELETE plan_suggestions or long_term_insights -> 42501.
    await expectSqlState(
      () =>
        runInUserTx(app, userA, () =>
          app.query(
            "DELETE FROM mindtrace.plan_suggestions WHERE suggestion_id=$1",
            [suggestionA1],
          ),
        ),
      "42501",
    );
    await expectSqlState(
      () =>
        runInUserTx(app, userA, () =>
          app.query(
            "DELETE FROM mindtrace.long_term_insights WHERE insight_id=$1",
            [insightA1],
          ),
        ),
      "42501",
    );

    // Non-app roles cannot SELECT any of the four P2-B tables -> 42501.
    for (const roleClient of nonAppRoles) {
      for (const table of P2B_TABLES) {
        await expectSqlState(
          () => roleClient.query(`SELECT app_user_id FROM ${table}`),
          "42501",
        );
      }
    }
    checks.push("rls_isolation_and_least_privilege");
    report({ stage: "verify_0008_rls", passed: true });

    // 6. Export coverage: single READ ONLY transaction under mindtrace_app reads only own P2-B rows.
    currentStage = "verify_0008_export_coverage";
    const exported = await runInUserTx(
      app,
      userA,
      async () => ({
        plans: (
          await app.query(
            "SELECT app_user_id, plan_id FROM mindtrace.action_plans WHERE app_user_id=$1 ORDER BY plan_id",
            [userA],
          )
        ).rows,
        actions: (
          await app.query(
            "SELECT app_user_id, plan_id, action_id FROM mindtrace.plan_actions WHERE app_user_id=$1 ORDER BY action_id",
            [userA],
          )
        ).rows,
        suggestions: (
          await app.query(
            "SELECT app_user_id, suggestion_id, status FROM mindtrace.plan_suggestions WHERE app_user_id=$1 ORDER BY suggestion_id",
            [userA],
          )
        ).rows,
        insights: (
          await app.query(
            "SELECT app_user_id, insight_id, status FROM mindtrace.long_term_insights WHERE app_user_id=$1 ORDER BY insight_id",
            [userA],
          )
        ).rows,
      }),
      { readOnly: true },
    );
    assert.equal(exported.plans.length, 2);
    assert.equal(exported.actions.length, 2);
    assert.equal(exported.suggestions.length, 2);
    assert.equal(exported.insights.length, 2);
    checks.push("export_readonly_p2b_tables_scoped");
    report({ stage: "verify_0008_export_coverage", passed: true });

    // 7. Cascade deletion: deleting planA1 cascades its plan_actions; deleting accounts cascades all remaining rows.
    currentStage = "verify_0008_cascade_delete";
    await runInUserTx(app, userA, async () => {
      const deleted = await app.query(
        "DELETE FROM mindtrace.action_plans WHERE plan_id=$1",
        [planA1],
      );
      assert.equal(deleted.rowCount, 1);
    });
    assert.equal(
      (
        await admin.query(
          "SELECT count(*)::int AS n FROM mindtrace.plan_actions WHERE app_user_id=$1 AND plan_id=$2",
          [userA, planA1],
        )
      ).rows[0].n,
      0,
    );

    await admin.query(
      "DELETE FROM mindtrace.accounts WHERE app_user_id = ANY($1::text[])",
      [createdUsers],
    );
    for (const table of P2B_TABLES) {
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
    checks.push("plan_and_account_cascade_delete");
    report({ stage: "verify_0008_cascade_delete", passed: true });

    // Final empty-database check across 0001-0008 tables.
    currentStage = "verify_0008_cleanup";
    const emptyTables = [
      ...require("./postgres-feedback-migration.cjs").tables,
      "mindtrace_feedback.entries",
      "mindtrace_deletion.tasks",
      "mindtrace_feedback.suggestion_outcomes",
      "mindtrace_feedback.safety_events",
      ...P2B_TABLES,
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
      stage: "verify_0008_passed",
      passed: true,
      schemaVersion: 8,
      databaseCleanup,
      checks,
    };
    report(summary);
    return summary;
  } catch (error) {
    const rawCode = typeof error?.code === "string" ? error.code : null;
    const sqlState = rawCode && /^[0-9A-Z]{5}$/.test(rawCode) ? rawCode : null;
    report({
      stage: "verify_0008_failed",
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

module.exports = { verifyP2bLongTermPlans0008, P2B_TABLES };
