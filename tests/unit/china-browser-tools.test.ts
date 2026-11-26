import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, expect, it, vi } from "vitest";
const require = createRequire(import.meta.url);
const { permitted } = require("../../scripts/china-browser-network.cjs") as {
  permitted(args: unknown[]): boolean;
};
const { safeEnvironment } =
  require("../../scripts/china-browser-build.cjs") as {
    safeEnvironment(): Record<string, string>;
  };
const { buildChinaBrowserRuntimeConfig, forwardBrowserAuthorizationEnv } =
  require("../../scripts/run-china-browser.cjs") as {
    buildChinaBrowserRuntimeConfig(input: {
      flow: unknown;
      origin: string;
      recordConsent: unknown;
      feedback?: { service: unknown };
      backend?: { journal: unknown; deletion?: unknown; export?: unknown };
      probeForbiddenCall?: () => Promise<never>;
    }): {
      flow: unknown;
      origin: string;
      recordConsent: unknown;
      feedback?: unknown;
      journal?: unknown;
      deletion?: {
        gateway: {
          requestDeletion: () => Promise<unknown>;
          cancelDeletion: () => Promise<unknown>;
          getAccountDeletionStatus: () => Promise<unknown>;
        };
      };
      export?: {
        service: {
          exportAccountData: () => Promise<unknown>;
        };
      };
    };
    forwardBrowserAuthorizationEnv(
      sourceEnv: Record<string, string | undefined>,
      targetEnv: Record<string, string>,
    ): Record<string, string>;
  };
afterEach(() => vi.unstubAllEnvs());
it.each([
  [{ host: "127.0.0.1", port: 9443 }],
  [{ host: "127.0.0.1", port: 55432 }],
  [55432, "127.0.0.1"],
  [[{ host: "127.0.0.1", port: 9443 }]],
])("only allows fixed IPv4 test listeners", (...args) => {
  expect(permitted(args)).toBe(true);
});
it.each([
  [{ host: "0.0.0.0", port: 9443 }],
  [{ host: "example.com", port: 443 }],
  [{ host: "localhost", port: 55432 }],
  [{ host: "127.0.0.1", port: 443 }],
  [{ path: "arbitrary-pipe" }],
])("rejects external, ambiguous or unrelated targets", (...args) => {
  expect(permitted(args)).toBe(false);
});
it("build subprocess receives no credentials, proxy or inherited injection flags", () => {
  for (const key of [
    "QWEN_API_KEY",
    "GEMINI_API_KEY",
    "GOOGLE_APPLICATION_CREDENTIALS",
    "FIREBASE_PRIVATE_KEY",
    "HTTP_PROXY",
    "NODE_OPTIONS",
    "MINDTRACE_PG_TEST_ADMIN_PASSWORD",
    "MINDTRACE_CN_LOCAL_TEST",
  ])
    vi.stubEnv(key, "synthetic-private");
  const env = safeEnvironment();
  expect(Object.values(env)).not.toContain("synthetic-private");
  expect(env.NODE_ENV).toBe("production");
});
it("safeEnvironment preserves standard Windows program files roots for browser resolution", () => {
  vi.stubEnv("ProgramFiles", "C:\\Program Files");
  vi.stubEnv("ProgramFiles(x86)", "C:\\Program Files (x86)");
  vi.stubEnv("ProgramW6432", "C:\\Program Files");
  const env = safeEnvironment();
  expect(env.ProgramFiles).toBe("C:\\Program Files");
  expect(env["ProgramFiles(x86)"]).toBe("C:\\Program Files (x86)");
  expect(env.ProgramW6432).toBe("C:\\Program Files");
});
it("browser launcher never disables application CSRF/Cookie protection or masks TypeScript errors", () => {
  const build = readFileSync("scripts/china-browser-build.cjs", "utf8"),
    server = readFileSync("scripts/china-browser-server.cjs", "utf8"),
    runner = readFileSync("scripts/run-china-browser.cjs", "utf8"),
    db = readFileSync("scripts/china-browser-database.cjs", "utf8");
  expect(build).not.toContain("ignoreBuildErrors");
  expect(build).toContain("skipMiddlewareUrlNormalize");
  expect(build).toContain("safeEnvironment()");
  expect(server).toContain('server.listen(9443, "127.0.0.1"');
  expect(server).not.toContain("New-SelfSignedCertificate");
  expect(server).not.toContain("writeFileSync");
  expect(runner).toContain("compiled_page_api_same_runtime");
  expect(runner).toContain("default_firebase_closed");
  expect(runner).toContain("listenerClosed");
  expect(db).toContain("BROWSER_DATABASE_PREFLIGHT_FAILED");
  expect(db).toContain("owners.has");
  expect(db).not.toContain("TRUNCATE");
});
it("journal browser coverage is mounted and fault/expiry fixtures are private and owner-bound", () => {
  const runner = readFileSync("scripts/run-china-browser.cjs", "utf8");
  const db = readFileSync("scripts/china-browser-database.cjs", "utf8");
  const scenarios = readFileSync(
    "scripts/china-journal-browser-scenarios.cjs",
    "utf8",
  );
  expect(runner).toContain('require("./china-journal-browser-scenarios.cjs")');
  expect(scenarios).toContain(
    "journal_browser_delete_and_owned_fixture_cleanup",
  );
  expect(scenarios).toContain(
    "journal_pending_consent_then_cross_user_rejection",
  );
  expect(scenarios).toContain(
    "journal_nanoseconds_and_browser_text_edit_snapshot",
  );
  expect(scenarios).toContain(
    "journal_expired_session_denied_using_owned_time_fixture",
  );
  expect(db).toContain("owners.has(snapshot.appUserId)");
  expect(db).toContain(
    "WHERE session_id=$1 AND app_user_id=$2 AND revoked_at IS NULL",
  );
  expect(db).toContain("journalIds.has(id)");
  expect(db).not.toMatch(/ALTER ROLE|TRUNCATE|DROP TABLE/);
  expect(scenarios).not.toMatch(/console\.|process\.env|writeFile/);
});
it("wires runtime.deletion fail-closed in probe mode and explicitly gated in backend mode", async () => {
  const envDefault = forwardBrowserAuthorizationEnv(
    {
      MINDTRACE_PG_FEEDBACK_AUTHORIZATION: "WRONG",
      MINDTRACE_PG_DELETION_AUTHORIZATION: "WRONG",
    },
    {},
  );
  expect(envDefault).toEqual({});

  const envAuthorized = forwardBrowserAuthorizationEnv(
    {
      MINDTRACE_PG_FEEDBACK_AUTHORIZATION: "LOCAL_FEEDBACK_ONLY",
      MINDTRACE_PG_DELETION_AUTHORIZATION: "LOCAL_DELETION_ONLY",
    },
    {},
  );
  expect(envAuthorized).toEqual({
    MINDTRACE_PG_FEEDBACK_AUTHORIZATION: "LOCAL_FEEDBACK_ONLY",
    MINDTRACE_PG_DELETION_AUTHORIZATION: "LOCAL_DELETION_ONLY",
  });

  const probeForbiddenCall = vi.fn(async () => {
    throw new Error("PROBE_DATABASE_FORBIDDEN");
  });
  const probeConfig = buildChinaBrowserRuntimeConfig({
    flow: { sentinel: "flow" },
    origin: "https://127.0.0.1:9443",
    recordConsent: probeForbiddenCall,
    probeForbiddenCall,
  });
  expect(probeConfig.deletion?.gateway).toBeDefined();
  await expect(
    probeConfig.deletion!.gateway.getAccountDeletionStatus(),
  ).rejects.toThrow("PROBE_DATABASE_FORBIDDEN");
  await expect(probeConfig.deletion!.gateway.requestDeletion()).rejects.toThrow(
    "PROBE_DATABASE_FORBIDDEN",
  );
  await expect(probeConfig.deletion!.gateway.cancelDeletion()).rejects.toThrow(
    "PROBE_DATABASE_FORBIDDEN",
  );
  expect(probeForbiddenCall).toHaveBeenCalledTimes(3);

  const backendWithoutDeletion = buildChinaBrowserRuntimeConfig({
    flow: { sentinel: "flow" },
    origin: "https://127.0.0.1:9443",
    recordConsent: vi.fn(),
    backend: { journal: { sentinel: "journal" } },
  });
  expect(backendWithoutDeletion.deletion).toBeUndefined();

  const deletionGateway = { gateway: { sentinel: "gateway" } };
  const backendWithDeletion = buildChinaBrowserRuntimeConfig({
    flow: { sentinel: "flow" },
    origin: "https://127.0.0.1:9443",
    recordConsent: vi.fn(),
    backend: {
      journal: { sentinel: "journal" },
      deletion: deletionGateway,
    },
  });
  expect(backendWithDeletion.deletion).toBe(deletionGateway);

  const runner = readFileSync("scripts/run-china-browser.cjs", "utf8");
  const db = readFileSync("scripts/china-browser-database.cjs", "utf8");
  expect(runner).toContain("/api/cn/account/deletion/status");
  expect(runner).toContain("MINDTRACE_PG_DELETION_AUTHORIZATION");
  expect(db).toContain("PostgresAccountDeletionGatewayRepository");
  expect(db).toContain("LOCAL_DELETION_ONLY");
  expect(db).toContain("mindtrace_deletion.tasks");
  expect(db).toContain("owners.has(row.app_user_id)");
  expect(db).not.toContain("cloudbase-cam-v3");
  expect(db).not.toContain("PostgresDeletionWorkerRepository");

  const loadSource = require("../../scripts/china-browser-source.cjs")(
    process.cwd(),
  ) as (file: string) => Record<string, unknown>;
  expect(
    typeof loadSource("src/server/deletion/postgres-deletion-repository.ts")
      .PostgresAccountDeletionGatewayRepository,
  ).toBe("function");
  expect(
    typeof loadSource("src/server/export/postgres-export-repository.ts")
      .PostgresExportRepository,
  ).toBe("function");
  expect(
    typeof loadSource("src/server/export/china-export-service.ts")
      .ChinaExportService,
  ).toBe("function");
});
it("wires runtime.export fail-closed in probe mode and explicitly gated in backend mode", async () => {
  const envDefault = forwardBrowserAuthorizationEnv(
    {
      MINDTRACE_PG_EXPORT_AUTHORIZATION: "WRONG",
    },
    {},
  );
  expect(envDefault).toEqual({});

  const envAuthorized = forwardBrowserAuthorizationEnv(
    {
      MINDTRACE_PG_FEEDBACK_AUTHORIZATION: "LOCAL_FEEDBACK_ONLY",
      MINDTRACE_PG_DELETION_AUTHORIZATION: "LOCAL_DELETION_ONLY",
      MINDTRACE_PG_EXPORT_AUTHORIZATION: "LOCAL_EXPORT_ONLY",
    },
    {},
  );
  expect(envAuthorized).toEqual({
    MINDTRACE_PG_FEEDBACK_AUTHORIZATION: "LOCAL_FEEDBACK_ONLY",
    MINDTRACE_PG_DELETION_AUTHORIZATION: "LOCAL_DELETION_ONLY",
    MINDTRACE_PG_EXPORT_AUTHORIZATION: "LOCAL_EXPORT_ONLY",
  });

  const probeForbiddenCall = vi.fn(async () => {
    throw new Error("PROBE_DATABASE_FORBIDDEN");
  });
  const probeConfig = buildChinaBrowserRuntimeConfig({
    flow: { sentinel: "flow" },
    origin: "https://127.0.0.1:9443",
    recordConsent: probeForbiddenCall,
    probeForbiddenCall,
  });
  expect(probeConfig.export?.service).toBeDefined();
  await expect(probeConfig.export!.service.exportAccountData()).rejects.toThrow(
    "PROBE_DATABASE_FORBIDDEN",
  );
  expect(probeForbiddenCall).toHaveBeenCalledTimes(1);

  const backendWithoutExport = buildChinaBrowserRuntimeConfig({
    flow: { sentinel: "flow" },
    origin: "https://127.0.0.1:9443",
    recordConsent: vi.fn(),
    backend: { journal: { sentinel: "journal" } },
  });
  expect(backendWithoutExport.export).toBeUndefined();

  const exportRuntime = { service: { sentinel: "export-service" } };
  const backendWithExport = buildChinaBrowserRuntimeConfig({
    flow: { sentinel: "flow" },
    origin: "https://127.0.0.1:9443",
    recordConsent: vi.fn(),
    backend: {
      journal: { sentinel: "journal" },
      export: exportRuntime,
    },
  });
  expect(backendWithExport.export).toBe(exportRuntime);

  const runner = readFileSync("scripts/run-china-browser.cjs", "utf8");
  const db = readFileSync("scripts/china-browser-database.cjs", "utf8");
  expect(runner).toContain("/api/cn/account/export");
  expect(runner).toContain("MINDTRACE_PG_EXPORT_AUTHORIZATION");
  expect(db).toContain("LOCAL_EXPORT_ONLY");
  expect(db).toContain("EXPORT_REQUIRES_DELETION_MODE");
  expect(db).toContain("0006_account_export_readonly.up.sql");
  expect(db).toContain("PostgresExportRepository");
  expect(db).toContain("ChinaExportService");
});
