import { describe, expect, it, vi } from "vitest";

import { userScopeSchema } from "@/server/data/contracts/shared";
import { validatePostgresConfig } from "@/server/data/postgres/config";
import {
  PostgresPool,
  type DatabaseResult,
  type DatabaseRow,
  type DriverPool,
} from "@/server/data/postgres/connection";
import { PostgresError } from "@/server/data/postgres/errors";
import {
  CHINA_EXPORT_FORBIDDEN_FIELD_NAMES,
  CHINA_EXPORT_FORMAT,
  CHINA_EXPORT_REGION,
  CHINA_EXPORT_SCHEMA_VERSION,
  ChinaExportSchemaError,
} from "@/server/export/china-export-schema";
import {
  ChinaExportService,
  ChinaExportServiceError,
} from "@/server/export/china-export-service";
import {
  PostgresExportRepository,
  type ChinaExportRepository,
  type ChinaExportSnapshot,
} from "@/server/export/postgres-export-repository";

const scope = userScopeSchema.parse({ appUserId: "fictional-user-cn-001" });
const otherUserId = "fictional-user-cn-002";

const FIXED_NOW = new Date("2026-11-26T06:05:09.000Z");
const FIXED_NOW_SECONDS = Math.floor(FIXED_NOW.getTime() / 1000);

function validFeedbackResult() {
  return {
    schemaVersion: "1" as const,
    status: "generated" as const,
    reflection: "你注意到散步之后状态有所缓和，这是一个值得留意的线索。",
    suggestions: ["下次感到紧绷时，可以尝试短时间到户外走动几分钟。"],
    disclaimer:
      "以上内容仅供自我反思参考，不构成医疗诊断、心理治疗或用药建议。",
    policyDecision: "allow_generation" as const,
    reasonCodes: ["NORMAL_JOURNAL_CONTENT" as const],
  };
}

function accountRow(overrides: DatabaseRow = {}): DatabaseRow {
  return {
    app_user_id: scope.appUserId,
    locale: "zh-CN",
    time_zone: "Asia/Shanghai",
    status: "active",
    display_name: "测试用户",
    safety_region: "CN",
    adult_confirmed_at_seconds: "1763625600",
    adult_confirmed_at_nanoseconds: 0,
    created_at_seconds: "1763625300",
    created_at_nanoseconds: 0,
    updated_at_seconds: "1764065730",
    updated_at_nanoseconds: 123456789,
    ...overrides,
  };
}

function productConsentRow(overrides: DatabaseRow = {}): DatabaseRow {
  return {
    app_user_id: scope.appUserId,
    consent_id: "2026-06-22-v1",
    privacy_accepted: true,
    privacy_version: "2026-06-22-v1",
    product_boundary_accepted: true,
    product_boundary_version: "2026-06-22-v1",
    locale: "zh-CN",
    accepted_at_seconds: "1763625600",
    accepted_at_nanoseconds: 0,
    ...overrides,
  };
}

function aiConsentRow(overrides: DatabaseRow = {}): DatabaseRow {
  return {
    app_user_id: scope.appUserId,
    consent_id: "ai-processing-2026-06-25-v2",
    accepted: true,
    ai_processing_version: "2026-06-25-v2",
    locale: "zh-CN",
    decided_at_seconds: "1763717400",
    decided_at_nanoseconds: 0,
    ...overrides,
  };
}

function journalRow(overrides: DatabaseRow = {}): DatabaseRow {
  return {
    app_user_id: scope.appUserId,
    entry_id: "entry-fictional-001",
    local_date: "2026-11-25",
    mood: "7",
    stress: "4",
    energy: "6",
    sleep_hours: "7.5",
    sleep_quality: "8",
    event_tags: ["work", "health_routine"],
    note: "今天散步后感觉轻松了一些。",
    time_zone: "Asia/Shanghai",
    occurred_at_seconds: "1764079200",
    occurred_at_nanoseconds: 0,
    created_at_seconds: "1764079260",
    created_at_nanoseconds: 0,
    updated_at_seconds: "1764079500",
    updated_at_nanoseconds: 123,
    revision: "2",
    ...overrides,
  };
}

function feedbackRow(overrides: DatabaseRow = {}): DatabaseRow {
  return {
    app_user_id: scope.appUserId,
    entry_id: "entry-fictional-001",
    revision: "2",
    state: "succeeded",
    result: validFeedbackResult(),
    metadata: {
      sourceType: "ai_generated",
      modelVersion: "qwen-plus",
      promptVersion: "feedback-v1",
      safetyPolicyVersion: "safety-v1",
      prompt: "SECRET_SYSTEM_PROMPT_MUST_NOT_EXPORT",
      rawOutput: "RAW_MODEL_OUTPUT_MUST_NOT_EXPORT",
      apiKey: "sk-fictional-key",
      operationId: "00000000-0000-4000-8000-000000000099",
    },
    generated_at: "2026-11-25T14:06:00.250000Z",
    ...overrides,
  };
}

function suggestionOutcomeRow(overrides: DatabaseRow = {}): DatabaseRow {
  return {
    app_user_id: scope.appUserId,
    entry_id: "entry-fictional-001",
    revision: "2",
    suggestion_index: 0,
    attempted: true,
    helpfulness_rating: 4,
    created_at: "2026-11-25T14:10:00.000000Z",
    updated_at: "2026-11-25T14:12:00.500000Z",
    ...overrides,
  };
}

type QueryStep =
  | DatabaseRow[]
  | { error: unknown }
  | ((sql: string, values: unknown[]) => DatabaseRow[]);

function createOfflinePool(
  plans: QueryStep[][],
  options: {
    role?: "application" | "identity";
    roleAllowed?: boolean;
  } = {},
) {
  const role = options.role ?? "application";
  const roleAllowed = options.roleAllowed ?? true;
  const calls: { client: number; sql: string; values: unknown[] }[] = [];
  const releases = vi.fn();
  const logger = vi.fn();
  let nextClient = 0;

  const driver: DriverPool = {
    async connect() {
      const clientNumber = nextClient++;
      const steps = [...(plans[clientNumber] ?? [])];
      return {
        async query(
          sql: string,
          values: unknown[] = [],
        ): Promise<DatabaseResult> {
          calls.push({ client: clientNumber, sql, values });
          if (sql.includes("AS allowed")) {
            return { rows: [{ allowed: roleAllowed }], rowCount: 1 };
          }
          if (
            sql.startsWith("BEGIN READ ONLY") ||
            sql === "COMMIT" ||
            sql === "ROLLBACK" ||
            sql.includes("set_local_user")
          ) {
            return { rows: [], rowCount: 0 };
          }
          if (steps.length === 0) {
            throw new Error(`UNEXPECTED_OFFLINE_SQL:${sql}`);
          }
          const step = steps.shift()!;
          if ("error" in step) {
            throw step.error;
          }
          const rows = typeof step === "function" ? step(sql, values) : step;
          return { rows, rowCount: rows.length };
        },
        release(destroy) {
          releases(clientNumber, destroy);
        },
      };
    },
    async end() {},
  };

  const pool = new PostgresPool(
    validatePostgresConfig({
      role,
      host: "127.0.0.1",
      port: 55433,
      database: "mindtrace_offline_unit_test",
      user: "mindtrace_offline_app",
      password: "offline-unit-test-only-password",
      tls: false,
    }),
    driver,
    logger,
  );

  return { pool, calls, releases, logger };
}

describe("PostgresExportRepository", () => {
  it("rejects non-application pool role and invalid repository limits", () => {
    const { pool: identityPool } = createOfflinePool([], { role: "identity" });
    expect(() => new PostgresExportRepository(identityPool)).toThrowError(
      new PostgresError("permission"),
    );

    const { pool: appPool } = createOfflinePool([]);
    expect(
      () => new PostgresExportRepository(appPool, { maxJournalEntries: 0 }),
    ).toThrowError(new PostgresError("invalid_data"));
    expect(
      () =>
        new PostgresExportRepository(appPool, { maxJournalEntries: 20_001 }),
    ).toThrowError(new PostgresError("invalid_data"));
  });

  it("reads account, versioned consents, journals, succeeded feedback, and suggestion outcomes in one BEGIN READ ONLY UserScope transaction", async () => {
    const { pool, calls, releases } = createOfflinePool([
      [
        [accountRow()],
        [
          productConsentRow({ consent_id: "2026-01-01-v0" }),
          productConsentRow({ consent_id: "2026-06-22-v1" }),
        ],
        [
          aiConsentRow({ consent_id: "ai-v1", accepted: false }),
          aiConsentRow({ consent_id: "ai-processing-2026-06-25-v2" }),
        ],
        [journalRow()],
        [feedbackRow()],
        [suggestionOutcomeRow()],
      ],
    ]);

    const repository = new PostgresExportRepository(pool, {
      maxProductConsents: 10,
      maxAiConsents: 10,
      maxJournalEntries: 25,
      maxFeedbackEntries: 25,
      maxSuggestionOutcomes: 25,
    });

    const snapshot = await repository.readExportSnapshot(scope);
    expect(snapshot).not.toBeNull();
    expect(snapshot!.account.status).toBe("active");
    expect(snapshot!.productConsents).toHaveLength(2);
    expect(snapshot!.aiConsents).toHaveLength(2);
    expect(snapshot!.journalEntries).toHaveLength(1);
    expect(snapshot!.feedbackEntries).toHaveLength(1);
    expect(snapshot!.feedbackEntries[0].metadata).toEqual({
      sourceType: "ai_generated",
      modelVersion: "qwen-plus",
      promptVersion: "feedback-v1",
      safetyPolicyVersion: "safety-v1",
    });
    expect(snapshot!.suggestionOutcomes).toHaveLength(1);
    expect(snapshot!.suggestionOutcomes![0]).toMatchObject({
      entryId: "entry-fictional-001",
      revision: 2,
      suggestionIndex: 0,
      attempted: true,
      helpfulnessRating: 4,
    });

    // All queries ran on a single client inside one BEGIN READ ONLY transaction.
    expect(new Set(calls.map((c) => c.client))).toEqual(new Set([0]));
    expect(calls[0].sql).toContain("BEGIN READ ONLY");
    expect(calls[2].sql).toBe("SELECT mindtrace.set_local_user($1)");
    expect(calls[2].values).toEqual([scope.appUserId]);
    expect(calls[4].values).toEqual([scope.appUserId, 11]);
    expect(calls[5].values).toEqual([scope.appUserId, 11]);
    expect(calls[6].values).toEqual([scope.appUserId, 26]);
    expect(calls[7].sql).toContain("state='succeeded'");
    expect(calls[7].sql).not.toContain("operation_id");
    expect(calls[7].values).toEqual([scope.appUserId, 26]);
    expect(calls[8].sql).toContain(
      "FROM mindtrace_feedback.suggestion_outcomes",
    );
    expect(calls[8].values).toEqual([scope.appUserId, 26]);
    expect(calls.some((c) => c.sql.includes("safety_events"))).toBe(false);
    expect(calls[calls.length - 1].sql).toBe("COMMIT");
    expect(releases).toHaveBeenCalledWith(0, false);
  });

  it("returns null without querying child tables when account is absent", async () => {
    const { pool, calls } = createOfflinePool([[[]]]);
    const repository = new PostgresExportRepository(pool);

    const snapshot = await repository.readExportSnapshot(scope);
    expect(snapshot).toBeNull();
    expect(calls.map((c) => c.sql)).toEqual([
      "BEGIN READ ONLY, ISOLATION LEVEL REPEATABLE READ",
      expect.stringContaining("AS allowed"),
      "SELECT mindtrace.set_local_user($1)",
      expect.stringContaining("FROM mindtrace.accounts"),
      "COMMIT",
    ]);
  });

  it("fails closed on cross-user rows in any domain and rolls back transaction", async () => {
    const crossUserPlans: QueryStep[][][] = [
      [[[accountRow({ app_user_id: otherUserId })]]],
      [[[accountRow()], [productConsentRow({ app_user_id: otherUserId })]]],
      [
        [
          [accountRow()],
          [productConsentRow()],
          [aiConsentRow({ app_user_id: otherUserId })],
        ],
      ],
      [
        [
          [accountRow()],
          [productConsentRow()],
          [aiConsentRow()],
          [journalRow({ app_user_id: otherUserId })],
        ],
      ],
      [
        [
          [accountRow()],
          [productConsentRow()],
          [aiConsentRow()],
          [journalRow()],
          [feedbackRow({ app_user_id: otherUserId })],
        ],
      ],
      [
        [
          [accountRow()],
          [productConsentRow()],
          [aiConsentRow()],
          [journalRow()],
          [feedbackRow()],
          [suggestionOutcomeRow({ app_user_id: otherUserId })],
        ],
      ],
    ];

    for (const plan of crossUserPlans) {
      const { pool, calls } = createOfflinePool(plan);
      const repository = new PostgresExportRepository(pool);
      await expect(repository.readExportSnapshot(scope)).rejects.toThrowError(
        new PostgresError("permission"),
      );
      expect(calls[calls.length - 1].sql).toBe("ROLLBACK");
    }
  });

  it("rejects non-succeeded feedback rows and inconsistent suggestion outcome rows even if returned by the driver", async () => {
    const { pool, calls } = createOfflinePool([
      [
        [accountRow()],
        [productConsentRow()],
        [aiConsentRow()],
        [journalRow()],
        [feedbackRow({ state: "dispatched" })],
      ],
      [
        [accountRow()],
        [productConsentRow()],
        [aiConsentRow()],
        [journalRow()],
        [feedbackRow()],
        [suggestionOutcomeRow({ attempted: false, helpfulness_rating: 4 })],
      ],
    ]);
    const repository = new PostgresExportRepository(pool);

    await expect(repository.readExportSnapshot(scope)).rejects.toThrowError(
      new PostgresError("invalid_data"),
    );
    expect(calls[calls.length - 1].sql).toBe("ROLLBACK");

    await expect(repository.readExportSnapshot(scope)).rejects.toThrowError(
      new PostgresError("invalid_data"),
    );
    expect(calls[calls.length - 1].sql).toBe("ROLLBACK");
  });

  it("enforces limit + 1 fail-closed with EXPORT_LIMIT_EXCEEDED across all bounded collections", async () => {
    const limitExceededPlans: QueryStep[][][] = [
      [
        [
          [accountRow()],
          [
            productConsentRow({ consent_id: "c1" }),
            productConsentRow({ consent_id: "c2" }),
          ],
        ],
      ],
      [
        [
          [accountRow()],
          [productConsentRow()],
          [
            aiConsentRow({ consent_id: "a1" }),
            aiConsentRow({ consent_id: "a2" }),
          ],
        ],
      ],
      [
        [
          [accountRow()],
          [productConsentRow()],
          [aiConsentRow()],
          [journalRow({ entry_id: "e1" }), journalRow({ entry_id: "e2" })],
        ],
      ],
      [
        [
          [accountRow()],
          [productConsentRow()],
          [aiConsentRow()],
          [journalRow()],
          [
            feedbackRow({ entry_id: "e1", revision: "1" }),
            feedbackRow({ entry_id: "e1", revision: "2" }),
          ],
        ],
      ],
      [
        [
          [accountRow()],
          [productConsentRow()],
          [aiConsentRow()],
          [journalRow()],
          [feedbackRow()],
          [
            suggestionOutcomeRow({ entry_id: "e1", revision: "1" }),
            suggestionOutcomeRow({ entry_id: "e1", revision: "2" }),
          ],
        ],
      ],
    ];

    for (const plan of limitExceededPlans) {
      const { pool, calls } = createOfflinePool(plan);
      const repository = new PostgresExportRepository(pool, {
        maxProductConsents: 1,
        maxAiConsents: 1,
        maxJournalEntries: 1,
        maxFeedbackEntries: 1,
        maxSuggestionOutcomes: 1,
      });

      await expect(repository.readExportSnapshot(scope)).rejects.toThrowError(
        new ChinaExportSchemaError("EXPORT_LIMIT_EXCEEDED"),
      );
      expect(calls[calls.length - 1].sql).toBe("ROLLBACK");
    }
  });

  it("rejects failed role check and pre-aborted AbortSignal", async () => {
    const { pool: deniedPool, calls } = createOfflinePool([[]], {
      roleAllowed: false,
    });
    const deniedRepo = new PostgresExportRepository(deniedPool);
    await expect(deniedRepo.readExportSnapshot(scope)).rejects.toThrowError(
      new PostgresError("permission"),
    );
    expect(calls[calls.length - 1].sql).toBe("ROLLBACK");

    const { pool: abortedPool } = createOfflinePool([]);
    const abortedRepo = new PostgresExportRepository(abortedPool);
    const controller = new AbortController();
    controller.abort();
    await expect(
      abortedRepo.readExportSnapshot(scope, controller.signal),
    ).rejects.toThrowError(new PostgresError("cancelled"));
  });
});

describe("ChinaExportService", () => {
  it("exports complete account data via PostgresExportRepository with strict schema and zero forbidden fields", async () => {
    const { pool } = createOfflinePool([
      [
        [accountRow()],
        [productConsentRow()],
        [aiConsentRow()],
        [journalRow()],
        [feedbackRow()],
        [suggestionOutcomeRow()],
      ],
    ]);
    const repository = new PostgresExportRepository(pool);
    const service = new ChinaExportService({
      repository,
      now: () => FIXED_NOW,
    });

    const result = await service.exportAccountData(
      { scope, authenticatedAtSeconds: FIXED_NOW_SECONDS - 60 },
      { format: "json" },
    );

    expect(result.filename).toBe(
      "mindtrace-cn-export-2026-11-26T06-05-09Z.json",
    );
    expect(result.contentType).toBe("application/json; charset=utf-8");
    expect(result.byteLength).toBe(Buffer.byteLength(result.json, "utf8"));
    expect(result.document.schemaVersion).toBe(CHINA_EXPORT_SCHEMA_VERSION);
    expect(result.document.format).toBe(CHINA_EXPORT_FORMAT);
    expect(result.document.region).toBe(CHINA_EXPORT_REGION);
    expect(result.document.exportedAt).toBe("2026-11-26T06:05:09.000Z");
    expect(result.document.account.updatedAt).toBe(
      "2025-11-25T10:15:30.123456789Z",
    );
    expect(result.document.journalEntries[0].updatedAt).toBe(
      "2025-11-25T14:05:00.000000123Z",
    );
    expect(result.document.entryFeedback[0].generatedAt).toBe(
      "2026-11-25T14:06:00.250Z",
    );
    expect(result.document.suggestionOutcomes).toEqual([
      {
        entryId: "entry-fictional-001",
        revision: 2,
        suggestionIndex: 0,
        attempted: true,
        helpfulnessRating: 4,
        createdAt: "2026-11-25T14:10:00.000Z",
        updatedAt: "2026-11-25T14:12:00.500Z",
      },
    ]);

    // Ensure no internal IDs, safety_events audit rows, or forbidden secrets leaked into the serialized JSON.
    expect(result.json).not.toContain(scope.appUserId);
    expect(result.json).not.toContain("SECRET_SYSTEM_PROMPT_MUST_NOT_EXPORT");
    expect(result.json).not.toContain("RAW_MODEL_OUTPUT_MUST_NOT_EXPORT");
    expect(result.json).not.toContain("sk-fictional-key");
    for (const forbidden of CHINA_EXPORT_FORBIDDEN_FIELD_NAMES) {
      expect(result.json).not.toContain(`"${forbidden}"`);
    }
  });

  it("allows exporting basic data when AI processing consent is absent or withdrawn", async () => {
    const { pool } = createOfflinePool([
      [
        [accountRow()],
        [productConsentRow()],
        [aiConsentRow({ accepted: false })],
        [journalRow()],
        [],
        [],
      ],
      [[accountRow()], [productConsentRow()], [], [journalRow()], [], []],
    ]);
    const repository = new PostgresExportRepository(pool);
    const service = new ChinaExportService({
      repository,
      now: () => FIXED_NOW,
    });

    const withdrawnResult = await service.exportAccountData({
      scope,
      authenticatedAtSeconds: FIXED_NOW_SECONDS - 300,
    });
    expect(withdrawnResult.document.consents.aiProcessing).toHaveLength(1);
    expect(withdrawnResult.document.consents.aiProcessing[0].accepted).toBe(
      false,
    );
    expect(withdrawnResult.document.journalEntries).toHaveLength(1);
    expect(withdrawnResult.document.entryFeedback).toEqual([]);

    const absentAiResult = await service.exportAccountData({
      scope,
      authenticatedAtSeconds: FIXED_NOW_SECONDS,
    });
    expect(absentAiResult.document.consents.aiProcessing).toEqual([]);
    expect(absentAiResult.document.journalEntries).toHaveLength(1);
  });

  it("rejects expired or future recent-auth timestamps without querying repository", async () => {
    const readExportSnapshot = vi.fn();
    const repository: ChinaExportRepository = { readExportSnapshot };
    const service = new ChinaExportService({
      repository,
      now: () => FIXED_NOW,
    });

    await expect(
      service.exportAccountData({
        scope,
        authenticatedAtSeconds: FIXED_NOW_SECONDS - 301,
      }),
    ).rejects.toThrowError(new ChinaExportServiceError("RECENT_AUTH_REQUIRED"));

    await expect(
      service.exportAccountData({
        scope,
        authenticatedAtSeconds: FIXED_NOW_SECONDS + 1,
      }),
    ).rejects.toThrowError(new ChinaExportServiceError("RECENT_AUTH_REQUIRED"));

    expect(readExportSnapshot).not.toHaveBeenCalled();
  });

  it("rejects invalid request payload and invalid principal before hitting repository", async () => {
    const readExportSnapshot = vi.fn();
    const repository: ChinaExportRepository = { readExportSnapshot };
    const service = new ChinaExportService({
      repository,
      now: () => FIXED_NOW,
    });

    await expect(
      service.exportAccountData(
        { scope, authenticatedAtSeconds: FIXED_NOW_SECONDS },
        { format: "csv" },
      ),
    ).rejects.toThrowError(new ChinaExportServiceError("INVALID_REQUEST"));

    await expect(
      service.exportAccountData(
        { scope, authenticatedAtSeconds: FIXED_NOW_SECONDS },
        { format: "json", appUserId: otherUserId },
      ),
    ).rejects.toThrowError(new ChinaExportServiceError("INVALID_REQUEST"));

    await expect(
      service.exportAccountData({
        scope: { appUserId: "" } as typeof scope,
        authenticatedAtSeconds: FIXED_NOW_SECONDS,
      }),
    ).rejects.toThrowError(new ChinaExportServiceError("UNAUTHENTICATED"));

    expect(readExportSnapshot).not.toHaveBeenCalled();
  });

  it("rejects missing or non-active accounts", async () => {
    const { pool } = createOfflinePool([
      [[]],
      [[accountRow({ status: "deletion_requested" })], [], [], [], [], []],
    ]);
    const repository = new PostgresExportRepository(pool);
    const service = new ChinaExportService({
      repository,
      now: () => FIXED_NOW,
    });

    await expect(
      service.exportAccountData({
        scope,
        authenticatedAtSeconds: FIXED_NOW_SECONDS,
      }),
    ).rejects.toThrowError(new ChinaExportServiceError("ACCOUNT_NOT_FOUND"));

    await expect(
      service.exportAccountData({
        scope,
        authenticatedAtSeconds: FIXED_NOW_SECONDS,
      }),
    ).rejects.toThrowError(new ChinaExportServiceError("ACCOUNT_NOT_ACTIVE"));
  });

  it("propagates EXPORT_LIMIT_EXCEEDED and enforces maxPayloadBytes fail-closed", async () => {
    const { pool } = createOfflinePool([
      [
        [accountRow()],
        [productConsentRow()],
        [aiConsentRow()],
        [journalRow({ entry_id: "e1" }), journalRow({ entry_id: "e2" })],
      ],
      [
        [accountRow()],
        [productConsentRow()],
        [aiConsentRow()],
        [journalRow()],
        [feedbackRow()],
        [suggestionOutcomeRow()],
      ],
    ]);

    const limitedRepo = new PostgresExportRepository(pool, {
      maxJournalEntries: 1,
    });
    const limitedService = new ChinaExportService({
      repository: limitedRepo,
      now: () => FIXED_NOW,
    });

    await expect(
      limitedService.exportAccountData({
        scope,
        authenticatedAtSeconds: FIXED_NOW_SECONDS,
      }),
    ).rejects.toThrowError(
      new ChinaExportServiceError("EXPORT_LIMIT_EXCEEDED"),
    );

    const tinyPayloadService = new ChinaExportService({
      repository: limitedRepo,
      now: () => FIXED_NOW,
      maxPayloadBytes: 128,
    });

    await expect(
      tinyPayloadService.exportAccountData({
        scope,
        authenticatedAtSeconds: FIXED_NOW_SECONDS,
      }),
    ).rejects.toThrowError(
      new ChinaExportServiceError("EXPORT_PAYLOAD_TOO_LARGE"),
    );
  });

  it("sanitizes raw metadata from custom repositories and masks database permission/connection failures as UNAVAILABLE", async () => {
    const customSnapshot: ChinaExportSnapshot = {
      account: {
        status: "active",
        locale: "zh-CN",
        timeZone: "Asia/Shanghai",
        displayName: null,
        safetyRegion: null,
        createdAt: { seconds: 1763625300, nanoseconds: 0 },
        updatedAt: { seconds: 1764065730, nanoseconds: 0 },
      },
      productConsents: [],
      aiConsents: [],
      journalEntries: [],
      feedbackEntries: [
        {
          entryId: "entry-fictional-001",
          revision: 1,
          result: validFeedbackResult(),
          metadata: {
            modelVersion: "qwen-plus",
            prompt: "SHOULD_BE_STRIPPED",
            operationId: "00000000-0000-4000-8000-000000000099",
          },
          generatedAt: { seconds: 1764079560, nanoseconds: 0 },
        },
      ],
    };

    const customService = new ChinaExportService({
      repository: {
        async readExportSnapshot() {
          return customSnapshot;
        },
      },
      now: () => FIXED_NOW,
    });

    const result = await customService.exportAccountData({
      scope,
      authenticatedAtSeconds: FIXED_NOW_SECONDS,
    });
    expect(result.document.entryFeedback[0].metadata).toEqual({
      modelVersion: "qwen-plus",
    });

    const failingService = new ChinaExportService({
      repository: {
        async readExportSnapshot() {
          throw new PostgresError("permission");
        },
      },
      now: () => FIXED_NOW,
    });

    await expect(
      failingService.exportAccountData({
        scope,
        authenticatedAtSeconds: FIXED_NOW_SECONDS,
      }),
    ).rejects.toThrowError(new ChinaExportServiceError("UNAVAILABLE"));
  });
});
