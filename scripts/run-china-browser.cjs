/* eslint-disable @typescript-eslint/no-require-imports -- Explicit isolated Node test entry. */
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { stageBuild, safeEnvironment } = require("./china-browser-build.cjs");
const root = path.resolve(__dirname, "..");
const passwordKeys = [
  "MINDTRACE_PG_TEST_ADMIN_PASSWORD",
  "MINDTRACE_PG_APP_PASSWORD",
  "MINDTRACE_PG_IDENTITY_PASSWORD",
  "MINDTRACE_PG_AUTH_GATEWAY_PASSWORD",
  "MINDTRACE_PG_AUTH_WORKER_PASSWORD",
  "MINDTRACE_PG_PUBLIC_PASSWORD",
];

function forwardBrowserAuthorizationEnv(sourceEnv, targetEnv) {
  if (sourceEnv.MINDTRACE_PG_FEEDBACK_AUTHORIZATION === "LOCAL_FEEDBACK_ONLY") {
    targetEnv.MINDTRACE_PG_FEEDBACK_AUTHORIZATION = "LOCAL_FEEDBACK_ONLY";
  }
  if (sourceEnv.MINDTRACE_PG_DELETION_AUTHORIZATION === "LOCAL_DELETION_ONLY") {
    targetEnv.MINDTRACE_PG_DELETION_AUTHORIZATION = "LOCAL_DELETION_ONLY";
  }
  if (sourceEnv.MINDTRACE_PG_EXPORT_AUTHORIZATION === "LOCAL_EXPORT_ONLY") {
    targetEnv.MINDTRACE_PG_EXPORT_AUTHORIZATION = "LOCAL_EXPORT_ONLY";
  }
  return targetEnv;
}

function buildChinaBrowserRuntimeConfig({
  flow,
  origin,
  recordConsent,
  feedback,
  backend,
  probeForbiddenCall,
}) {
  return {
    flow,
    origin,
    recordConsent,
    ...(feedback ? { feedback: feedback.service } : {}),
    ...(backend
      ? {
          journal: backend.journal,
          ...(backend.deletion ? { deletion: backend.deletion } : {}),
          ...(backend.export ? { export: backend.export } : {}),
        }
      : {
          journal: {
            repository: {
              create: probeForbiddenCall,
              get: probeForbiddenCall,
              list: probeForbiddenCall,
              update: probeForbiddenCall,
              delete: probeForbiddenCall,
            },
            accounts: { get: probeForbiddenCall },
          },
          deletion: {
            gateway: {
              requestDeletion: probeForbiddenCall,
              cancelDeletion: probeForbiddenCall,
              getAccountDeletionStatus: probeForbiddenCall,
            },
          },
          export: {
            service: {
              exportAccountData: probeForbiddenCall,
            },
          },
        }),
  };
}

module.exports = {
  buildChinaBrowserRuntimeConfig,
  forwardBrowserAuthorizationEnv,
};

if (require.main !== module) {
  return;
}

if (!process.argv.includes("--child")) {
  const probe = process.argv.includes("--probe");
  const env = {
    ...safeEnvironment(),
    NODE_ENV: "test",
    AUTH_PROVIDER: "cloudbase",
    DATA_BACKEND: "postgres",
    MINDTRACE_CN_LOCAL_TEST: "1",
  };
  if (process.env.MINDTRACE_PG_PARENT_RUN) {
    if (!/^[a-f0-9]{32}$/.test(process.env.MINDTRACE_PG_PARENT_RUN))
      throw new Error("PARENT_RUN_REJECTED");
    env.MINDTRACE_PG_PARENT_RUN = process.env.MINDTRACE_PG_PARENT_RUN;
  }
  if (!probe) {
    if (
      process.env.MINDTRACE_PG_CHINA_BROWSER_AUTHORIZATION !==
        "LOCAL_BROWSER_ONLY" ||
      passwordKeys.some((k) => !process.env[k])
    ) {
      process.stderr.write(
        "LOCAL_BROWSER_AUTHORIZATION_AND_PASSWORDS_REQUIRED\n",
      );
      process.exit(1);
    }
    for (const k of passwordKeys) env[k] = process.env[k];
    if (process.env.MINDTRACE_PG_TEST_PROFILE) {
      require("./postgres-test-targets.cjs").selected(process.env);
      for (const k of [
        "MINDTRACE_PG_TEST_PROFILE",
        "MINDTRACE_PG_V2_AUTHORIZATION",
        "MINDTRACE_PG_HOST",
        "MINDTRACE_PG_PORT",
        "MINDTRACE_PG_DATABASE",
      ])
        env[k] = process.env[k];
    }
    forwardBrowserAuthorizationEnv(process.env, env);
    env.MINDTRACE_PG_CHINA_BROWSER_AUTHORIZATION = "LOCAL_BROWSER_ONLY";
  }
  const result = spawnSync(
    process.execPath,
    [__filename, "--child", ...(probe ? ["--probe"] : [])],
    { cwd: root, env, stdio: "inherit", windowsHide: true },
  );
  process.exit(result.status ?? 1);
}
const crypto = require("node:crypto");
const assert = require("node:assert/strict");
const run = crypto.randomUUID();
const evidence = {
  parentRun: /^[a-f0-9]{32}$/.test(process.env.MINDTRACE_PG_PARENT_RUN ?? "")
    ? process.env.MINDTRACE_PG_PARENT_RUN
    : null,
  failureKind: null,
  cleanupFailures: [],
  acceptancePhase: "environment",
  businessTestsStarted: false,
  run,
  probe: process.argv.includes("--probe"),
  passed: false,
  retries: 0,
  realCloudBaseCalls: 0,
  listenerClosed: false,
  databaseCleanup: false,
  cases: [],
  failure: null,
};
const originalWrite = process.stdout.write.bind(process.stdout);
// Next/driver exceptions must never print request bodies, SQL parameters or cookies.
for (const name of ["log", "info", "warn", "error", "debug"])
  console[name] = () => {};
let stage, server, remove, browser, backend, removeNetwork;
async function step(label, action) {
  const record = { label, status: "not_covered" };
  evidence.cases.push(record);
  try {
    await action();
    record.status = "passed";
  } catch (error) {
    record.status = "failed";
    record.code = /^[A-Z][A-Z0-9_]{3,80}$/.test(error?.code ?? "")
      ? error.code
      : /^[A-Z][A-Z0-9_]{3,80}$/.test(error?.message ?? "")
        ? error.message
        : "UNCLASSIFIED";
    evidence.failure = label;
    evidence.failureKind =
      label === "chromium_start"
        ? "browser_start_failed"
        : label === "database_owned_cleanup"
          ? "cleanup_failed"
          : label === "database_preflight" || label.includes("real_database")
            ? "database_assertion_failed"
            : evidence.businessTestsStarted
              ? "e2e_case_failed"
              : "environment_failed";
    throw new Error("SAFE_TEST_FAILURE");
  }
}
async function main() {
  await step("isolated_build", async () => {
    stage = stageBuild(root);
  });
  removeNetwork = require("./china-browser-network.cjs").install();
  const { serve, mockProvider } = require("./china-browser-server.cjs");
  await step("loopback_https", async () => {
    server = await serve(stage);
  });
  const load = server.load;
  const runtime = load(
    path.join(stage, "src/server/auth/china/local-runtime.ts"),
  );
  const { chromium } = require("@playwright/test");
  await step("chromium_start", async () => {
    browser = await require("./china-browser-diagnostics.cjs").launch(
      chromium,
      (r) => {
        evidence.browserLaunch = r;
      },
    );
  });
  const context = await browser.newContext({
    baseURL: server.origin,
    ignoreHTTPSErrors: true,
    viewport: { width: 390, height: 844 },
    timezoneId: "Asia/Shanghai",
  });
  await context.route("**/*", (r) =>
    new URL(r.request().url()).origin === server.origin
      ? r.continue()
      : r.abort(),
  );
  const page = await context.newPage();
  let pageErrors = 0;
  page.on("pageerror", () => pageErrors++);
  const api = async (action, data, headers = {}) =>
    context.request.post(`${server.origin}/api/cn/auth/${action}`, {
      data,
      headers: { Origin: server.origin, ...headers },
    });
  await step("default_firebase_closed", async () => {
    process.env.AUTH_PROVIDER = "firebase";
    process.env.DATA_BACKEND = "firestore";
    try {
      assert.equal(
        (await page.goto(server.origin + "/cn/auth/login")).status(),
        404,
      );
      assert.equal((await api("begin")).status(), 404);
    } finally {
      process.env.AUTH_PROVIDER = "cloudbase";
      process.env.DATA_BACKEND = "postgres";
    }
  });
  const config = {
    provider: "cloudbase",
    dataBackend: "postgres",
    environmentId: "fictional-browser",
    region: "ap-shanghai",
    clientId: "fictional-browser-client",
    issuer: "cloudbase:ap-shanghai:fictional-browser",
  };
  const mock = mockProvider(config, run);
  const options = {
    config,
    origin: server.origin,
    transport: mock.transport,
    network: async () => "verified-loopback-tls-peer",
    keys: {
      version: "test-v1",
      session: crypto.randomBytes(32),
      challenge: crypto.randomBytes(32),
      hmac: crypto.randomBytes(32),
    },
  };
  const { ChinaRequestSecurity } = load(
    path.join(stage, "src/server/auth/china/security.ts"),
  );
  const originalOriginCheck = ChinaRequestSecurity.prototype.requireOrigin;
  ChinaRequestSecurity.prototype.requireOrigin = function (request) {
    evidence.originCheck = {
      urlMatches: new URL(request.url).origin === this.origin,
      headerMatches: request.headers.get("origin") === this.origin,
      methodPost: request.method === "POST",
      fetchSite: [
        null,
        "same-origin",
        "same-site",
        "cross-site",
        "none",
      ].includes(request.headers.get("sec-fetch-site"))
        ? request.headers.get("sec-fetch-site")
        : "other",
    };
    return originalOriginCheck.call(this, request);
  };
  if (evidence.probe) {
    const unavailable = async () => {
      evidence.probeForbiddenCalls = (evidence.probeForbiddenCalls ?? 0) + 1;
      throw new Error("PROBE_DATABASE_FORBIDDEN");
    };
    options.sql = { call: unavailable };
    options.accounts = { getAccessSnapshot: unavailable };
    options.identities = { provisionChina: unavailable };
    options.recordConsent = unavailable;
  } else {
    evidence.acceptancePhase = "B_database_preflight";
    await step("database_preflight", async () => {
      backend = await require("./china-browser-database.cjs")(
        root,
        load,
        stage,
        run,
        passwordKeys,
      );
    });
    Object.assign(options, backend.options);
  }
  const { createIsolatedChinaAuth } = load(
    path.join(stage, "src/server/auth/china/factory.ts"),
  );
  const flow = createIsolatedChinaAuth(options);
  const feedback = backend?.createFeedback
    ? backend.createFeedback(flow)
    : undefined;
  remove = runtime.installChinaLocalRuntime(
    buildChinaBrowserRuntimeConfig({
      flow,
      origin: server.origin,
      recordConsent: options.recordConsent,
      feedback,
      backend,
      probeForbiddenCall: options.sql.call,
    }),
  );
  const proof = runtime.chinaRuntimeProof();
  await step("compiled_page_api_same_runtime", async () => {
    evidence.runtimeProof = { expected: proof };
    evidence.runtimeProof.pageStatus = (
      await page.goto(server.origin + "/cn/auth/login")
    ).status();
    const response = await api("begin");
    evidence.runtimeProof.apiStatus = response.status();
    evidence.runtimeProof.api =
      response.headers()["x-mindtrace-test-runtime"] ?? null;
    evidence.runtimeProof.page = (await page
      .locator('meta[name="mindtrace-test-runtime"]')
      .count())
      ? await page
          .locator('meta[name="mindtrace-test-runtime"]')
          .getAttribute("content")
      : null;
    assert.equal(evidence.runtimeProof.pageStatus, 200);
    await page.getByRole("heading", { name: "登录", exact: true }).waitFor();
    assert.equal(evidence.runtimeProof.page, proof);
    assert.equal(evidence.runtimeProof.apiStatus, 200);
    assert.equal(evidence.runtimeProof.api, proof);
    assert.equal(Number(proof.split(":")[0]), process.pid);
  });
  await step("prelogin_cookie_browser_attributes", async () => {
    const cookie = (await context.cookies()).find(
      (c) => c.name === "__Host-mindtrace-cn-prelogin",
    );
    assert.ok(
      cookie &&
        cookie.secure &&
        cookie.httpOnly &&
        cookie.sameSite === "Strict" &&
        cookie.path === "/",
    );
    assert.ok(
      !(await page.evaluate(() => document.cookie)).includes(
        "__Host-mindtrace-cn-prelogin",
      ),
    );
  });
  if (evidence.probe)
    await step("compiled_journal_anonymous_and_csrf_fail_closed", async () => {
      await page.goto(server.origin + "/cn/auth/history");
      await page.waitForURL(server.origin + "/cn/auth/login");
      const r = await context.request.post(
        server.origin + "/api/cn/journal/list",
        { data: {}, headers: { Origin: server.origin } },
      );
      assert.equal(r.status(), 400);
      const deletionStatus = await context.request.post(
        server.origin + "/api/cn/account/deletion/status",
        { data: {}, headers: { Origin: server.origin } },
      );
      assert.equal(deletionStatus.status(), 400);
      const exportAnonymous = await context.request.post(
        server.origin + "/api/cn/account/export",
        { data: {}, headers: { Origin: server.origin } },
      );
      assert.equal(exportAnonymous.status(), 401);
      assert.equal(evidence.probeForbiddenCalls ?? 0, 0);
    });
  if (evidence.probe)
    await step("prelogin_origin_csrf_rejected_before_database", async () => {
      assert.equal(
        (
          await api("begin", undefined, { Origin: "https://attacker.invalid" })
        ).status(),
        400,
      );
      assert.equal(
        (
          await api("send", {
            email: "fictional@example.invalid",
            intent: "signup",
            defaults: { locale: "zh-CN", timeZone: "Asia/Shanghai" },
          })
        ).status(),
        400,
      );
      assert.equal(evidence.probeForbiddenCalls ?? 0, 0);
      assert.equal(mock.counts.send, 0);
    });
  if (!evidence.probe) {
    evidence.acceptancePhase = "C_browser";
    evidence.businessTestsStarted = true;
    await require("./china-browser-scenarios.cjs")({
      browser,
      context,
      page,
      api,
      flow,
      mock,
      backend,
      origin: server.origin,
      step,
      assert,
    });
  }
  if (!evidence.probe)
    await require("./china-journal-browser-scenarios.cjs")({
      browser,
      context,
      page,
      flow,
      backend,
      origin: server.origin,
      step,
      assert,
    });
  if (feedback)
    await require("./china-feedback-browser-scenarios.cjs")({
      page,
      context,
      flow,
      backend,
      feedback,
      origin: server.origin,
      step,
      assert,
    });
  if (!evidence.probe && (backend?.deletion || backend?.export))
    await require("./china-account-browser-scenarios.cjs")({
      page,
      context,
      flow,
      backend,
      origin: server.origin,
      step,
      assert,
    });
  await step("no_unhandled_page_errors", async () => {
    assert.equal(pageErrors, 0);
  });
  await step("uninstalled_runtime_closed_with_flags_enabled", async () => {
    remove();
    remove = undefined;
    assert.equal(
      (await page.goto(server.origin + "/cn/auth/login")).status(),
      404,
    );
    assert.equal((await api("begin")).status(), 404);
  });
  if (backend) {
    await step("database_owned_cleanup", async () => {
      await backend.cleanup();
      evidence.databaseCleanup = true;
    });
  }
  evidence.passed = true;
}
main()
  .catch(() => {
    evidence.failure ??= "harness_start";
    evidence.failureKind ??= evidence.businessTestsStarted
      ? "e2e_case_failed"
      : "environment_failed";
  })
  .finally(async () => {
    try {
      if (browser) await browser.close();
    } catch {
      evidence.passed = false;
      evidence.cleanupFailures.push("browser_close_failed");
    }
    if (remove) remove();
    try {
      if (server) {
        await server.close();
        evidence.listenerClosed = true;
      }
    } catch {
      evidence.passed = false;
      evidence.cleanupFailures.push("https_close_failed");
    }
    try {
      if (backend) await backend.close();
    } catch {
      evidence.passed = false;
      evidence.cleanupFailures.push("database_connections_close_failed");
    }
    if (removeNetwork) removeNetwork();
    if (evidence.cleanupFailures.length)
      evidence.failureKind ??= "cleanup_failed";
    fs.mkdirSync(path.join(root, ".tmp"), { recursive: true });
    fs.writeFileSync(
      path.join(root, ".tmp", `china-browser-${run}.json`),
      JSON.stringify(evidence, null, 2),
    );
    originalWrite(
      JSON.stringify({
        passed: evidence.passed,
        parentRun: evidence.parentRun,
        failureKind: evidence.failureKind,
        exitCode: evidence.passed ? 0 : 1,
        databaseCleanup: evidence.databaseCleanup,
        cases: evidence.cases.map((c) => ({
          label: c.label,
          status: c.status,
        })),
        listenerClosed: evidence.listenerClosed,
        evidence: `.tmp/china-browser-${run}.json`,
      }) + "\n",
    );
    process.exit(evidence.passed ? 0 : 1);
  });
