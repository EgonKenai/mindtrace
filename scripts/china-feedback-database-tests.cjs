/* eslint-disable @typescript-eslint/no-require-imports -- Isolated local database tests. */
async function checkRoleBoundary({ client, index, exportMode, assert }) {
  assert.equal(
    (
      await client.query(
        "SELECT pg_has_role(current_user,'mindtrace_feedback_owner','MEMBER') AS elevated",
      )
    ).rows[0].elevated,
    false,
  );
  if (exportMode && index === 1) {
    assert.equal(
      (await client.query("SELECT result FROM mindtrace_feedback.entries")).rows
        .length,
      0,
    );
    await assert.rejects(
      () => client.query("SELECT operation_id FROM mindtrace_feedback.entries"),
      (error) => error.code === "42501",
    );
  } else {
    await assert.rejects(() =>
      client.query("SELECT result FROM mindtrace_feedback.entries"),
    );
  }
  await assert.rejects(() =>
    client.query("UPDATE mindtrace_feedback.entries SET state='failed'"),
  );
}
const runFeedbackDatabaseTests = async ({
  admin,
  pool,
  scope,
  id,
  repository,
  journals,
  accounts,
  assert: originalAssert,
  exportMode = false,
  record = () => {},
  roleNames = [
    "postgres",
    "mindtrace_local_app_test",
    "mindtrace_local_identity_test",
    "mindtrace_local_auth_gateway_test",
    "mindtrace_local_auth_worker_test",
    "mindtrace_local_public_test",
  ],
}) => {
  const crypto = require("node:crypto");
  let a, b, aPool, bPool;
  const events = [];
  let failureEvidence;
  let stage = "START",
    assertionId = null,
    expected = null,
    actual = null,
    sqlState = null;
  const counters = new Map();
  const safe = (value) => {
    if (
      value === null ||
      typeof value === "boolean" ||
      (typeof value === "number" && Number.isFinite(value))
    )
      return value;
    if (value === undefined) return "missing";
    return [
      "claimed",
      "dispatched",
      "succeeded",
      "failed",
      "uncertain",
      "absent",
      "rejection",
      "resolved",
      "rejected",
      "unknown",
    ].includes(value)
      ? value
      : "redacted";
  };
  const evidence = (extra) => ({
    diagnosticVersion: 1,
    passed: false,
    events,
    stage,
    assertionId,
    expected,
    actual,
    ...(sqlState ? { sqlState } : {}),
    ...extra,
  });
  const mark = (id) => {
    stage = id;
    assertionId = `${id}_EXECUTE`;
    expected = "success";
    actual = "not_completed";
    sqlState = null;
    record(evidence({}));
  };
  const beginAssertion = (method, want, got) => {
    const n = (counters.get(stage) ?? 0) + 1;
    counters.set(stage, n);
    assertionId = `${stage}_${method}_${String(n).padStart(2, "0")}`;
    expected = safe(want);
    actual = safe(got);
    record(evidence({}));
  };
  const allowedStates = new Set([
    "42501",
    "23505",
    "23514",
    "23503",
    "23502",
    "22023",
    "57014",
    "08001",
    "08006",
    "28P01",
    "42P01",
    "42601",
    "42702",
    "42703",
    "42804",
    "42883",
  ]);
  const capture = (error) => {
    sqlState = allowedStates.has(error?.code) ? error.code : null;
  };
  const wrap = (client) => ({
    query: async (...args) => {
      try {
        return await client.query(...args);
      } catch (error) {
        capture(error);
        throw error;
      }
    },
    release: () => client.release(),
  });
  const assert = {
    equal: (got, want) => {
      beginAssertion("EQUAL", want, got);
      return originalAssert.equal(got, want);
    },
    ok: (got) => {
      beginAssertion("OK", true, Boolean(got));
      return originalAssert.ok(got);
    },
    rejects: async (fn, matcher) => {
      beginAssertion("REJECTS", "rejection", "unknown");
      try {
        const result = await originalAssert.rejects(async () => {
          try {
            return await fn();
          } catch (error) {
            actual = "rejected";
            capture(error);
            throw error;
          }
        }, matcher);
        actual = "rejected";
        return result;
      } catch (error) {
        if (actual === "unknown") actual = "resolved";
        throw error;
      }
    },
  };
  const add = (event) => {
    events.push(event);
    record(evidence({}));
  };
  let waiting;
  try {
    mark("POOL_A_CREATE");
    aPool = pool(1);
    mark("POOL_B_CREATE");
    bPool = pool(1);
    mark("BORROW_A");
    a = wrap(await aPool.connect());
    mark("BORROW_B");
    b = wrap(await bPool.connect());
    mark("CATALOG_TABLE");
    const catalog = (
      await admin.query(
        "SELECT c.relrowsecurity AND c.relforcerowsecurity AND r.rolname='mindtrace_feedback_owner' AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication) AS ok FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_roles r ON r.oid=c.relowner WHERE n.nspname='mindtrace_feedback' AND c.relname='entries'",
      )
    ).rows[0];
    assert.equal(catalog?.ok, true);
    mark("CATALOG_CONSTRAINTS");
    const constraints = (
      await admin.query(
        "SELECT contype FROM pg_constraint WHERE conrelid='mindtrace_feedback.entries'::regclass",
      )
    ).rows.map((r) => r.contype);
    for (const kind of ["p", "u", "f", "c"])
      assert.ok(constraints.includes(kind));
    mark("CATALOG_UNIQUE_INDEXES");
    assert.equal(
      (
        await admin.query(
          "SELECT count(*)::int AS n FROM pg_index WHERE indrelid='mindtrace_feedback.entries'::regclass AND indisunique AND indisvalid",
        )
      ).rows[0].n,
      2,
    );
    mark("CATALOG_FUNCTIONS");
    const functions = (
      await admin.query(
        "SELECT p.prosecdef AND p.proconfig=ARRAY['search_path=pg_catalog']::text[] AND r.rolname='mindtrace_feedback_owner' AND NOT has_function_privilege($1,p.oid,'EXECUTE') AS ok FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles r ON r.oid=p.proowner WHERE n.nspname='mindtrace_feedback'",
        [roleNames[5]],
      )
    ).rows;
    assert.equal(functions.length, 2);
    assert.ok(functions.every((f) => f.ok));
    add({
      name: "catalog_constraints_rls_and_function_boundaries",
      passed: true,
    });
    mark("READ_JOURNAL");
    const entry = await journals.get(scope, id),
      op = crypto.randomUUID();
    mark("DEFAULT_CONTEXT_DENIED");
    await assert.rejects(
      () =>
        a.query(
          "SELECT mindtrace_feedback.operation('read',$1,$2,$3,NULL,NULL)",
          [id, entry.revision, op],
        ),
      (error) => error.code === "42501",
    );
    mark("CONNECTION_PIDS");
    const aPid = (await a.query("SELECT pg_backend_pid() AS id")).rows[0].id;
    const bPid = (await b.query("SELECT pg_backend_pid() AS id")).rows[0].id;
    mark("BEGIN_CONTEXT");
    for (const c of [a, b]) {
      await c.query("BEGIN");
      await c.query("SELECT mindtrace.set_local_user($1)", [scope.appUserId]);
    }
    const fn =
      "SELECT mindtrace_feedback.operation('claim',$1,$2,$3,NULL,NULL) AS value";
    mark("FIRST_CLAIM");
    const first = (await a.query(fn, [id, entry.revision, op])).rows[0].value;
    assert.equal(first.owned, true);
    mark("SECOND_CLAIM_LOCK_WAIT");
    waiting = b.query(fn, [id, entry.revision, crypto.randomUUID()]);
    waiting.catch(() => {});
    let blocked = false;
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      if (
        (
          await admin.query(
            "SELECT $1::int=ANY(pg_blocking_pids($2::int)) AS blocked",
            [aPid, bPid],
          )
        ).rows[0].blocked
      ) {
        blocked = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(blocked, true);
    mark("COMMIT_AND_CONTEXT_CLEAR");
    await a.query("COMMIT");
    assert.equal((await waiting).rows[0].value.owned, false);
    await b.query("COMMIT");
    for (const c of [a, b])
      assert.equal(
        (
          await c.query(
            "SELECT mindtrace.current_app_user_id() IS NULL AS cleared",
          )
        ).rows[0].cleared,
        true,
      );
    add({
      name: "claim_two_connections",
      passed: true,
      lockWaitObserved: true,
    });
    mark("OPERATION_UUID_FENCE");
    const stolen = await repository.operation(
      scope,
      "dispatch",
      id,
      entry.revision,
      crypto.randomUUID(),
    );
    assert.equal(stolen.owned, false);
    assert.equal(stolen.state, "claimed");
    mark("DISPATCH");
    assert.equal(
      (await repository.operation(scope, "dispatch", id, entry.revision, op))
        .state,
      "dispatched",
    );
    mark("INVALID_RESULT_SCHEMA");
    await assert.rejects(() =>
      repository.operation(
        scope,
        "complete",
        id,
        entry.revision,
        op,
        { invalid: "fictional" },
        {},
      ),
    );
    mark("INVALID_RESULT_SQL_ROLLBACK");
    await b.query("BEGIN");
    await b.query("SELECT mindtrace.set_local_user($1)", [scope.appUserId]);
    await assert.rejects(
      () =>
        b.query(
          "SELECT mindtrace_feedback.operation('complete',$1,$2,$3,$4::jsonb,'{}'::jsonb)",
          [
            id,
            entry.revision,
            op,
            JSON.stringify({ reflection: "x".repeat(17000) }),
          ],
        ),
      (error) => error.code === "23514",
    );
    await b.query("ROLLBACK");
    assert.equal(
      (await repository.operation(scope, "read", id, entry.revision, op)).state,
      "dispatched",
    );
    add({ name: "invalid_result_transaction_unchanged", passed: true });
    for (const index of [1, 2, 3, 4, 5]) {
      mark(`ROLE_${index}_BOUNDARY`);
      const c = await pool(index).connect();
      try {
        await checkRoleBoundary({ client: c, index, exportMode, assert });
      } finally {
        c.release();
      }
    }
    add({
      name: "five_nonprivileged_logins_direct_access_denied",
      passed: true,
    });
    mark("CROSS_USER_DENIED");
    await assert.rejects(() =>
      repository.operation(
        { appUserId: "fictional-other-owner" },
        "read",
        id,
        entry.revision,
        op,
      ),
    );
    mark("REVISION_INVALIDATION");
    await journals.update(scope, id, { note: "Fictional revision update." });
    await assert.rejects(() =>
      repository.operation(scope, "read", id, entry.revision, op),
    );
    mark("CLAIM_NEW_REVISION");
    const updated = await journals.get(scope, id),
      next = crypto.randomUUID();
    await repository.operation(scope, "claim", id, updated.revision, next);
    await repository.operation(scope, "dispatch", id, updated.revision, next);
    mark("CONSENT_WITHDRAW");
    await accounts.recordAiProcessingConsent(scope, {
      accepted: false,
      locale: "zh-CN",
    });
    await assert.rejects(() =>
      repository.operation(scope, "read", id, updated.revision, next),
    );
    mark("CONSENT_REGRANT");
    await accounts.recordAiProcessingConsent(scope, {
      accepted: true,
      locale: "zh-CN",
    });
    assert.equal(
      (await repository.operation(scope, "read", id, updated.revision, next))
        .state,
      "uncertain",
    );
    add({ name: "revision_and_withdraw_regrant_fence", passed: true });
    mark("JOURNAL_CASCADE");
    await journals.delete(scope, id);
    assert.equal(
      (
        await admin.query(
          "SELECT count(*)::int AS n FROM mindtrace_feedback.entries WHERE app_user_id=$1 AND entry_id=$2",
          [scope.appUserId, id],
        )
      ).rows[0].n,
      0,
    );
    add({ name: "journal_cascade", passed: true });
    mark("CREATE_ACCOUNT_CASCADE_DEPENDENT");
    const dependent = await journals.create(scope, {
      mood: 5,
      stress: 4,
      energy: 5,
      sleepHours: 7,
      sleepQuality: 5,
      eventTags: ["study"],
      note: "Fictional cascade fixture.",
      occurredAt: entry.occurredAt,
      localDate: entry.localDate,
      timeZone: entry.timeZone,
    });
    await repository.operation(
      scope,
      "claim",
      dependent.id,
      dependent.revision,
      crypto.randomUUID(),
    );
    assert.equal(
      (
        await admin.query(
          "SELECT count(*)::int AS n FROM mindtrace_feedback.entries WHERE app_user_id=$1",
          [scope.appUserId],
        )
      ).rows[0].n >= 1,
      true,
    );
    // Only the caller's independently tracked fictional owner may be deleted.
    mark("ACCOUNT_CASCADE");
    await admin.query("DELETE FROM mindtrace.accounts WHERE app_user_id=$1", [
      scope.appUserId,
    ]);
    assert.equal(
      (
        await admin.query(
          "SELECT count(*)::int AS n FROM mindtrace_feedback.entries WHERE app_user_id=$1",
          [scope.appUserId],
        )
      ).rows[0].n,
      0,
    );
    add({ name: "account_cascade", passed: true });
    record(
      evidence({
        passed: true,
        stage: "COMPLETE",
        assertionId: "COMPLETE",
        expected: true,
        actual: true,
      }),
    );
    return events;
  } catch (error) {
    if (error?.code !== "ERR_ASSERTION") capture(error);
    failureEvidence = evidence({
      failure: "FEEDBACK_DATABASE_ASSERTION_FAILED",
      errorCategory:
        error?.code === "ERR_ASSERTION"
          ? "ASSERTION_FAILED"
          : sqlState
            ? "DATABASE_FAILED"
            : "TOOL_OR_CONNECTION_FAILED",
    });
    record(failureEvidence);
    throw new Error("FEEDBACK_DATABASE_ASSERTION_FAILED");
  } finally {
    const cleanup = {
      rollbackA: null,
      rollbackB: null,
      releaseA: null,
      releaseB: null,
    };
    if (a) {
      try {
        await a.query("ROLLBACK");
        cleanup.rollbackA = true;
      } catch {
        cleanup.rollbackA = false;
      }
    }
    if (b) {
      try {
        await b.query("ROLLBACK");
        cleanup.rollbackB = true;
      } catch {
        cleanup.rollbackB = false;
      }
    }
    if (waiting) await waiting.catch(() => {});
    if (a) {
      try {
        a.release();
        cleanup.releaseA = true;
      } catch {
        cleanup.releaseA = false;
      }
    }
    if (b) {
      try {
        b.release();
        cleanup.releaseB = true;
      } catch {
        cleanup.releaseB = false;
      }
    }
    const failed = Object.values(cleanup).includes(false);
    if (failureEvidence)
      record({ ...failureEvidence, resourceCleanup: cleanup });
    else if (failed)
      record(
        evidence({
          passed: false,
          stage: "RESOURCE_RELEASE",
          assertionId: "RESOURCE_RELEASE_ALL",
          expected: true,
          actual: false,
          resourceCleanup: cleanup,
          failure: "FEEDBACK_DATABASE_ASSERTION_FAILED",
          errorCategory: "TOOL_CLEANUP_FAILED",
        }),
      );
    if (failed && !failureEvidence)
      throw new Error("FEEDBACK_DATABASE_ASSERTION_FAILED");
  }
};
runFeedbackDatabaseTests.checkRoleBoundary = checkRoleBoundary;
module.exports = runFeedbackDatabaseTests;
