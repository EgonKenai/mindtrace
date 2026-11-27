/* eslint-disable @typescript-eslint/no-require-imports -- Explicit local V2 0009 verifier. */
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const profiles = require("./postgres-test-targets.cjs");

const P2C_TABLES = [
  "mindtrace.feature_flags",
  "mindtrace.entitlements",
  "mindtrace.monthly_reports",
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

async function verifyP2cReportsBilling0009({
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
  const userA = `p2c-v2-user-a-${runSuffix}`;
  const userB = `p2c-v2-user-b-${runSuffix}`;
  const reportA1 = `p2c-rep-a1-${runSuffix}`;
  const reportA2 = `p2c-rep-a2-${runSuffix}`;
  const reportB1 = `p2c-rep-b1-${runSuffix}`;
  const flagKey = "report_30_day";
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
  let currentStage = "verify_0009_open";
  const checks = [];

  const sampleStatistics = JSON.stringify({
    windowDays: 30,
    periodStart: "2026-10-29",
    periodEnd: "2026-11-27",
    timeZone: "Asia/Shanghai",
    entryDayCount: 16,
    entryCount: 18,
    missingDayCount: 14,
    averages: {
      mood: 6.5,
      stress: 5.2,
      energy: 6.1,
      sleepHours: 7.3,
      sleepQuality: 6.7,
    },
    topStressTags: [{ tag: "work", count: 5, avgStress: 6.4 }],
    correlations: [],
    methodOutcomes: [],
  });

  const sampleContent = JSON.stringify({
    overview: "Fictional 30-day summary for personal reflection only.",
    recurringStressors: [],
    possibleAssociations: [],
    triedMethodsSummary: {
      triedMethods: [],
      potentiallyHelpful: [],
      unhelpfulOrInsufficient: [],
    },
    nextMonthGoals: [
      {
        title: "Low-effort check-in",
        action: "Consider a brief optional check-in.",
        riskLevel: "low",
        pausable: true,
      },
      {
        title: "Short wind-down",
        action: "Consider 10 quiet minutes before rest.",
        riskLevel: "low",
        pausable: true,
      },
      {
        title: "Weekly reflection",
        action: "You might note one small adjustment each week.",
        riskLevel: "low",
        pausable: true,
      },
    ],
    personalCopingCard: {
      helpfulMethods: ["Take a brief pause"],
      trustedSupportReminders: ["Reach out to a trusted friend if helpful."],
      groundingSteps: ["Take three slow breaths."],
      nonCrisisDisclaimer:
        "For everyday self-reflection only; not a crisis plan.",
      isCrisisPlan: false,
    },
    nonMedicalDisclaimer:
      "For personal reflection only; not medical diagnosis, therapy, or medication advice.",
  });

  const sampleMetadata = JSON.stringify({
    sourceType: "rules_fallback",
    modelVersion: "unconfigured",
    promptVersion: "china-monthly-report-v1",
    safetyPolicyVersion: "china-safety-v1",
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

    // 1. Catalog, FORCE RLS, ownership, and trigger function boundaries.
    currentStage = "verify_0009_catalog";
    const tableCatalog = (
      await admin.query(
        "SELECT c.relname, c.relrowsecurity AND c.relforcerowsecurity AND r.rolname='mindtrace_owner' AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication) AS ok FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_roles r ON r.oid=c.relowner WHERE n.nspname='mindtrace' AND c.relname IN ('feature_flags','entitlements','monthly_reports') ORDER BY c.relname",
      )
    ).rows;
    assert.equal(tableCatalog.length, 3);
    assert.ok(tableCatalog.every((row) => row.ok === true));

    const fnCatalog = (
      await admin.query(
        "SELECT p.proname, (NOT p.prosecdef) AND p.proconfig=ARRAY['search_path=pg_catalog']::text[] AND r.rolname='mindtrace_owner' AND NOT has_function_privilege($1,p.oid,'EXECUTE') AS ok FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles r ON r.oid=p.proowner WHERE n.nspname='mindtrace' AND p.proname IN ('guard_feature_flag_write','guard_entitlement_write','guard_monthly_report_write') ORDER BY p.proname",
        [profiles.v2Logins[5]],
      )
    ).rows;
    assert.equal(fnCatalog.length, 3);
    assert.ok(fnCatalog.every((row) => row.ok === true));
    checks.push("catalog_force_rls_and_owner_functions");
    report({ stage: "verify_0009_catalog", passed: true });

    // 2. Seed two fictional active adult accounts, global feature flag, and entitlements.
    currentStage = "verify_0009_seed";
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
    await admin.query(
      "INSERT INTO mindtrace.feature_flags (flag_key, enabled, rollout_percent, description) VALUES ($1, true, 100, 'P2-C V2 verification flag')",
      [flagKey],
    );
    await admin.query(
      "INSERT INTO mindtrace.entitlements (app_user_id, provider, features, valid_until, reason) VALUES ($1, 'test', '{\"report30Day\":true}'::jsonb, NULL, 'v2_verify_user_a')",
      [userA],
    );
    await admin.query(
      "INSERT INTO mindtrace.entitlements (app_user_id, provider, features, valid_until, reason) VALUES ($1, 'test', '{\"report30Day\":false}'::jsonb, NULL, 'v2_verify_user_b')",
      [userB],
    );
    checks.push("seed_fictional_users_flags_and_entitlements");
    report({ stage: "verify_0009_seed", passed: true });

    // 3. Read-only guards on feature_flags and entitlements for mindtrace_app.
    currentStage = "verify_0009_flags_entitlements";
    const readCheck = await runInUserTx(app, userA, async () => ({
      flag: (
        await app.query(
          "SELECT flag_key, enabled FROM mindtrace.feature_flags WHERE flag_key=$1",
          [flagKey],
        )
      ).rows,
      entitlements: (
        await app.query(
          "SELECT app_user_id, provider, features FROM mindtrace.entitlements",
        )
      ).rows,
    }));
    assert.equal(readCheck.flag.length, 1);
    assert.equal(readCheck.flag[0].enabled, true);
    assert.equal(readCheck.entitlements.length, 1);
    assert.equal(readCheck.entitlements[0].app_user_id, userA);

    // mindtrace_app cannot mutate feature_flags or self-grant entitlements -> 42501.
    await expectSqlState(
      () =>
        runInUserTx(app, userA, () =>
          app.query(
            "UPDATE mindtrace.feature_flags SET enabled=false WHERE flag_key=$1",
            [flagKey],
          ),
        ),
      "42501",
    );
    await expectSqlState(
      () =>
        runInUserTx(app, userA, () =>
          app.query(
            "UPDATE mindtrace.entitlements SET features='{\"report30Day\":true}'::jsonb WHERE app_user_id=$1",
            [userA],
          ),
        ),
      "42501",
    );
    await expectSqlState(
      () =>
        runInUserTx(app, userA, () =>
          app.query("DELETE FROM mindtrace.entitlements WHERE app_user_id=$1", [
            userA,
          ]),
        ),
      "42501",
    );
    checks.push("flags_and_entitlements_readonly_for_app");
    report({ stage: "verify_0009_flags_entitlements", passed: true });

    // 4. monthly_reports idempotency, 30-day & 14-day checks, state transitions, and immutability.
    currentStage = "verify_0009_monthly_reports";
    await runInUserTx(app, userA, async () => {
      const inserted = await app.query(
        "INSERT INTO mindtrace.monthly_reports (app_user_id, report_id, period_start, period_end, time_zone, status, entry_day_count, entry_count, statistics, content, source_type, safety_label, metadata) VALUES ($1, $2, '2026-10-29', '2026-11-27', 'Asia/Shanghai', 'pending', 16, 18, $3::jsonb, NULL, 'pending', 'pending', '{}'::jsonb) RETURNING status, generated_at",
        [userA, reportA1, sampleStatistics],
      );
      assert.equal(inserted.rows[0].status, "pending");
      assert.equal(inserted.rows[0].generated_at, null);

      // Idempotent duplicate period under ON CONFLICT DO NOTHING inserts 0 rows.
      const duplicate = await app.query(
        "INSERT INTO mindtrace.monthly_reports (app_user_id, report_id, period_start, period_end, time_zone, status, entry_day_count, entry_count, statistics, content, source_type, safety_label, metadata) VALUES ($1, $2, '2026-10-29', '2026-11-27', 'Asia/Shanghai', 'pending', 16, 18, $3::jsonb, NULL, 'pending', 'pending', '{}'::jsonb) ON CONFLICT (app_user_id, period_start, period_end) DO NOTHING RETURNING report_id",
        [userA, reportA2, sampleStatistics],
      );
      assert.equal(duplicate.rows.length, 0);

      // Valid transition: pending -> ready auto-sets generated_at.
      const completed = await app.query(
        "UPDATE mindtrace.monthly_reports SET status='ready', entry_day_count=16, entry_count=18, statistics=$3::jsonb, content=$4::jsonb, source_type='rules_fallback', safety_label='safe_fallback', metadata=$5::jsonb WHERE app_user_id=$1 AND report_id=$2 RETURNING status, generated_at",
        [userA, reportA1, sampleStatistics, sampleContent, sampleMetadata],
      );
      assert.equal(completed.rows[0].status, "ready");
      assert.ok(completed.rows[0].generated_at !== null);
    });

    await runInUserTx(app, userB, async () => {
      await app.query(
        "INSERT INTO mindtrace.monthly_reports (app_user_id, report_id, period_start, period_end, time_zone, status, entry_day_count, entry_count, statistics, content, source_type, safety_label, metadata) VALUES ($1, $2, '2026-10-29', '2026-11-27', 'Asia/Shanghai', 'pending', 16, 18, $3::jsonb, NULL, 'pending', 'pending', '{}'::jsonb)",
        [userB, reportB1, sampleStatistics],
      );
    });

    // Terminal state transition rejected (ready -> failed) -> 23514.
    await expectSqlState(
      () =>
        runInUserTx(app, userA, () =>
          app.query(
            "UPDATE mindtrace.monthly_reports SET status='failed', content=NULL WHERE report_id=$1",
            [reportA1],
          ),
        ),
      "23514",
    );

    // 14-day threshold check (ready with 13 days rejected) -> 23514.
    await expectSqlState(
      () =>
        runInUserTx(app, userA, () =>
          app.query(
            "INSERT INTO mindtrace.monthly_reports (app_user_id, report_id, period_start, period_end, time_zone, status, entry_day_count, entry_count, statistics, content, source_type, safety_label, metadata) VALUES ($1, $2, '2026-09-29', '2026-10-28', 'Asia/Shanghai', 'ready', 13, 13, $3::jsonb, $4::jsonb, 'rules_fallback', 'safe_fallback', $5::jsonb)",
            [
              userA,
              `bad-14d-${runSuffix}`,
              sampleStatistics,
              sampleContent,
              sampleMetadata,
            ],
          ),
        ),
      "23514",
    );

    // 30-day period length check (28 days rejected) -> 23514.
    await expectSqlState(
      () =>
        runInUserTx(app, userA, () =>
          app.query(
            "INSERT INTO mindtrace.monthly_reports (app_user_id, report_id, period_start, period_end, time_zone, status, entry_day_count, entry_count, statistics, content, source_type, safety_label, metadata) VALUES ($1, $2, '2026-10-01', '2026-10-28', 'Asia/Shanghai', 'pending', 16, 18, $3::jsonb, NULL, 'pending', 'pending', '{}'::jsonb)",
            [userA, `bad-len-${runSuffix}`, sampleStatistics],
          ),
        ),
      "23514",
    );

    // Immutable column privilege guard on period_start & schema_version -> 42501.
    await expectSqlState(
      () =>
        runInUserTx(app, userA, () =>
          app.query(
            "UPDATE mindtrace.monthly_reports SET period_start='2026-10-28' WHERE report_id=$1",
            [reportA1],
          ),
        ),
      "42501",
    );
    await expectSqlState(
      () =>
        runInUserTx(app, userA, () =>
          app.query(
            "UPDATE mindtrace.monthly_reports SET schema_version=1 WHERE report_id=$1",
            [reportA1],
          ),
        ),
      "42501",
    );
    checks.push("monthly_reports_idempotency_checks_and_transitions");
    report({ stage: "verify_0009_monthly_reports", passed: true });

    // 5. Cross-user RLS isolation & least-privilege grants across all non-app roles.
    currentStage = "verify_0009_rls";
    assert.equal(
      (await app.query("SELECT app_user_id FROM mindtrace.entitlements")).rows
        .length,
      0,
    );
    assert.equal(
      (await app.query("SELECT app_user_id FROM mindtrace.monthly_reports"))
        .rows.length,
      0,
    );

    await runInUserTx(app, userA, async () => {
      const reportRows = (
        await app.query(
          "SELECT app_user_id, report_id FROM mindtrace.monthly_reports",
        )
      ).rows;
      assert.equal(reportRows.length, 1);
      assert.equal(reportRows[0].app_user_id, userA);
      assert.equal(reportRows[0].report_id, reportA1);

      const crossUpdate = await app.query(
        "UPDATE mindtrace.monthly_reports SET status='failed' WHERE report_id=$1",
        [reportB1],
      );
      assert.equal(crossUpdate.rowCount, 0);
    });

    // Cross-user INSERT under userA context rejected by RLS WITH CHECK -> 42501.
    await expectSqlState(
      () =>
        runInUserTx(app, userA, () =>
          app.query(
            "INSERT INTO mindtrace.monthly_reports (app_user_id, report_id, period_start, period_end, time_zone, status, entry_day_count, entry_count, statistics, content, source_type, safety_label, metadata) VALUES ($1, $2, '2026-09-01', '2026-09-30', 'Asia/Shanghai', 'pending', 16, 18, $3::jsonb, NULL, 'pending', 'pending', '{}'::jsonb)",
            [userB, `cross-${runSuffix}`, sampleStatistics],
          ),
        ),
      "42501",
    );

    // mindtrace_app cannot DELETE monthly_reports -> 42501.
    await expectSqlState(
      () =>
        runInUserTx(app, userA, () =>
          app.query(
            "DELETE FROM mindtrace.monthly_reports WHERE report_id=$1",
            [reportA1],
          ),
        ),
      "42501",
    );

    // Non-app roles cannot SELECT any P2-C table -> 42501.
    for (const roleClient of nonAppRoles) {
      for (const table of P2C_TABLES) {
        await expectSqlState(
          () => roleClient.query(`SELECT 1 FROM ${table}`),
          "42501",
        );
      }
    }
    checks.push("rls_isolation_and_least_privilege");
    report({ stage: "verify_0009_rls", passed: true });

    // 6. Export coverage: READ ONLY transaction under mindtrace_app reads only own monthly_reports.
    currentStage = "verify_0009_export_coverage";
    const exportedReports = await runInUserTx(
      app,
      userA,
      async () =>
        (
          await app.query(
            'SELECT app_user_id, report_id, status FROM mindtrace.monthly_reports WHERE app_user_id=$1 ORDER BY period_end DESC, report_id COLLATE "C" DESC',
            [userA],
          )
        ).rows,
      { readOnly: true },
    );
    assert.equal(exportedReports.length, 1);
    assert.equal(exportedReports[0].report_id, reportA1);
    assert.equal(exportedReports[0].status, "ready");
    checks.push("export_readonly_monthly_reports_scoped");
    report({ stage: "verify_0009_export_coverage", passed: true });

    // 7. Cascade deletion: deleting accounts cascades entitlements & monthly_reports; clean test flag.
    currentStage = "verify_0009_cascade_delete";
    await admin.query(
      "DELETE FROM mindtrace.accounts WHERE app_user_id = ANY($1::text[])",
      [createdUsers],
    );
    for (const table of [
      "mindtrace.entitlements",
      "mindtrace.monthly_reports",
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
    await admin.query(
      "DELETE FROM mindtrace.feature_flags WHERE flag_key = $1",
      [flagKey],
    );
    checks.push("account_cascade_delete_and_flag_cleanup");
    report({ stage: "verify_0009_cascade_delete", passed: true });

    // Final empty-database check across 0001-0009 tables.
    currentStage = "verify_0009_cleanup";
    const emptyTables = [
      ...require("./postgres-feedback-migration.cjs").tables,
      "mindtrace_feedback.entries",
      "mindtrace_deletion.tasks",
      "mindtrace_feedback.suggestion_outcomes",
      "mindtrace_feedback.safety_events",
      "mindtrace.action_plans",
      "mindtrace.plan_actions",
      "mindtrace.plan_suggestions",
      "mindtrace.long_term_insights",
      ...P2C_TABLES,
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
      stage: "verify_0009_passed",
      passed: true,
      schemaVersion: 9,
      databaseCleanup,
      checks,
    };
    report(summary);
    return summary;
  } catch (error) {
    const rawCode = typeof error?.code === "string" ? error.code : null;
    const sqlState = rawCode && /^[0-9A-Z]{5}$/.test(rawCode) ? rawCode : null;
    report({
      stage: "verify_0009_failed",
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
      await admin
        .query("DELETE FROM mindtrace.feature_flags WHERE flag_key = $1", [
          flagKey,
        ])
        .catch(() => {});
    }
    await Promise.all(clients.map((c) => c.end().catch(() => {})));
  }
}

module.exports = { verifyP2cReportsBilling0009, P2C_TABLES };
