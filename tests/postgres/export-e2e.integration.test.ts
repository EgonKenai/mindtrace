import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  ChinaRequestSecurity,
  opaque,
  sessionCookie,
} from "@/server/auth/china/security";
import { appUserIdSchema } from "@/server/data/contracts/shared";
import {
  createPostgresPool,
  type PostgresPool,
} from "@/server/data/postgres/connection";
import { handleChinaAccountExport } from "@/server/export/china-export-http";
import {
  ChinaExportService,
  ChinaExportServiceError,
} from "@/server/export/china-export-service";
import { PostgresExportRepository } from "@/server/export/postgres-export-repository";

function requireTestEnv(): {
  port: number;
  database: string;
  adminPassword: string;
  appPassword: string;
} {
  if (process.env.MINDTRACE_EXPORT_TEST_AUTHORIZED !== "1") {
    throw new Error("LOCAL_EXPORT_TS_INTEGRATION_NOT_AUTHORIZED");
  }
  const port = Number(process.env.MINDTRACE_EXPORT_TEST_PG_PORT);
  const database = process.env.MINDTRACE_EXPORT_TEST_PG_DB ?? "";
  const adminPassword = process.env.MINDTRACE_EXPORT_TEST_ADMIN_PW ?? "";
  const appPassword = process.env.MINDTRACE_EXPORT_TEST_APP_PW ?? "";
  if (
    port !== 55435 ||
    database !== "mindtrace_export_test" ||
    !adminPassword ||
    !appPassword
  ) {
    throw new Error("LOCAL_EXPORT_TS_INTEGRATION_TARGET_INVALID");
  }
  return { port, database, adminPassword, appPassword };
}

const ORIGIN = "https://cn.mindtrace.example";
const FIXED_NOW = new Date("2026-06-25T12:00:00.000Z");
const FIXED_NOW_SECONDS = Math.floor(FIXED_NOW.getTime() / 1000);

const VALID_FEEDBACK_RESULT = {
  schemaVersion: "1",
  status: "generated",
  reflection: "今天学习节奏稳定，状态整体平稳。",
  suggestions: ["晚上可以提前半小时放下屏幕休息。"],
  disclaimer: "本反馈仅用于日常自我整理，不构成医疗诊断或专业治疗建议。",
  policyDecision: "allow_generation",
  reasonCodes: ["NORMAL_JOURNAL_CONTENT"],
} as const;

describe("P1-D Account Export TypeScript E2E against isolated PostgreSQL 16 (55435)", () => {
  let adminPool: Pool;
  let appPool: PostgresPool;
  let exportRepo: PostgresExportRepository;
  let exportService: ChinaExportService;

  beforeAll(async () => {
    const env = requireTestEnv();
    adminPool = new Pool({
      host: "127.0.0.1",
      port: env.port,
      database: env.database,
      user: "postgres",
      password: env.adminPassword,
      max: 2,
      connectionTimeoutMillis: 5000,
    });
    appPool = createPostgresPool(
      {
        role: "application",
        host: "127.0.0.1",
        port: env.port,
        database: env.database,
        user: "mindtrace_exp_app_test",
        password: env.appPassword,
        tls: false,
        max: 2,
        connectionTimeoutMs: 5000,
        statementTimeoutMs: 5000,
        transactionTimeoutMs: 15000,
      },
      () => {},
    );
    exportRepo = new PostgresExportRepository(appPool);
    exportService = new ChinaExportService({
      repository: exportRepo,
      now: () => FIXED_NOW,
    });
  });

  afterAll(async () => {
    await Promise.all([adminPool?.end(), appPool?.close()]);
  });

  async function seedExportUser(options: {
    userId: string;
    subject: string;
    status?: "active" | "deletion_requested";
    displayName: string;
    entryId: string;
    note: string;
  }): Promise<void> {
    const status = options.status ?? "active";
    await adminPool.query(
      `INSERT INTO mindtrace.accounts(
        app_user_id, locale, time_zone, status, display_name, safety_region,
        adult_confirmed_at_seconds, adult_confirmed_at_nanoseconds,
        created_at_seconds, created_at_nanoseconds, updated_at_seconds, updated_at_nanoseconds
      ) VALUES ($1, 'zh-CN', 'Asia/Shanghai', $2, $3, 'CN', 1782259200, 0, 1782259200, 0, 1782259200, 0)`,
      [options.userId, status, options.displayName],
    );
    await adminPool.query(
      `INSERT INTO mindtrace.auth_identities(
        app_user_id, provider, issuer, subject, created_at_seconds, created_at_nanoseconds
      ) VALUES ($1, 'cloudbase', 'cloudbase:ap-shanghai:fictional-exp', $2, 1782259200, 0)`,
      [options.userId, options.subject],
    );
    await adminPool.query(
      `INSERT INTO mindtrace.product_consents(
        app_user_id, consent_id, privacy_accepted, privacy_version,
        product_boundary_accepted, product_boundary_version, locale,
        accepted_at_seconds, accepted_at_nanoseconds
      ) VALUES ($1, '2026-06-22-v1', true, '2026-06-22-v1', true, '2026-06-22-v1', 'zh-CN', 1782259201, 0)`,
      [options.userId],
    );
    await adminPool.query(
      `INSERT INTO mindtrace.ai_processing_consents(
        app_user_id, consent_id, accepted, ai_processing_version, locale,
        decided_at_seconds, decided_at_nanoseconds
      ) VALUES ($1, 'ai-processing-2026-06-25-v2', true, '2026-06-25-v2', 'zh-CN', 1782259202, 0)`,
      [options.userId],
    );
    await adminPool.query(
      `INSERT INTO mindtrace.journal_entries(
        app_user_id, entry_id, mood, stress, energy, sleep_hours, sleep_quality,
        event_tags, note, occurred_at_seconds, occurred_at_nanoseconds,
        local_date, time_zone, revision,
        created_at_seconds, created_at_nanoseconds, updated_at_seconds, updated_at_nanoseconds
      ) VALUES ($1, $2, 7, 3, 6, 7.5, 7, ARRAY['study'], $3, 1782259200, 0, '2026-06-24', 'Asia/Shanghai', 3, 1782259200, 0, 1782259205, 0)`,
      [options.userId, options.entryId, options.note],
    );
    await adminPool.query(
      `INSERT INTO mindtrace_feedback.entries(app_user_id, entry_id, revision, operation_id, state, result, metadata)
       VALUES
         ($1, $2, 1, $3::uuid, 'succeeded', $4::jsonb, $5::jsonb),
         ($1, $2, 2, $6::uuid, 'failed', NULL, '{}'::jsonb),
         ($1, $2, 3, $7::uuid, 'claimed', NULL, '{}'::jsonb)`,
      [
        options.userId,
        options.entryId,
        randomUUID(),
        JSON.stringify(VALID_FEEDBACK_RESULT),
        JSON.stringify({
          modelVersion: "qwen-plus",
          promptVersion: "entry-feedback-v1",
          safetyPolicyVersion: "safety-v1",
          prompt: "FORBIDDEN_PROMPT_LEAK",
          rawOutput: "FORBIDDEN_RAW_OUTPUT_LEAK",
          operationId: "FORBIDDEN_OPERATION_ID_LEAK",
        }),
        randomUUID(),
        randomUUID(),
      ],
    );
  }

  it("exports strictly isolated user data through PostgresExportRepository, ChinaExportService, and HTTP handler with metadata sanitization", async () => {
    const userA = `fictional-exp-a-${randomUUID().slice(0, 8)}`;
    const userB = `fictional-exp-b-${randomUUID().slice(0, 8)}`;
    const subA = `fictional-exp-sub-a-${randomUUID().slice(0, 8)}`;
    const subB = `fictional-exp-sub-b-${randomUUID().slice(0, 8)}`;

    await seedExportUser({
      userId: userA,
      subject: subA,
      displayName: "测试用户甲",
      entryId: "entry-exp-a-1",
      note: "虚构测试日记甲内容",
    });
    await seedExportUser({
      userId: userB,
      subject: subB,
      displayName: "测试用户乙",
      entryId: "entry-exp-b-1",
      note: "虚构测试日记乙内容",
    });

    const security = new ChinaRequestSecurity(
      ORIGIN,
      "cn-export-e2e-test",
      new Uint8Array(32).fill(7),
      () => FIXED_NOW_SECONDS,
    );
    const handle = opaque();
    const csrf = security.csrf(handle, "session");
    const scopeA = { appUserId: appUserIdSchema.parse(userA) };

    const response = await handleChinaAccountExport(
      new Request(`${ORIGIN}/api/cn/account/export`, {
        method: "POST",
        headers: {
          origin: ORIGIN,
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
          cookie: `${sessionCookie}=${handle}`,
          "x-mindtrace-csrf": csrf,
        },
        body: JSON.stringify({ format: "json" }),
      }),
      {
        service: exportService,
        security,
        resolvePrincipal: async () => ({
          scope: scopeA,
          authenticatedAtSeconds: FIXED_NOW_SECONDS - 60,
        }),
      },
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(
      "application/json; charset=utf-8",
    );
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-disposition")).toMatch(
      /^attachment; filename="mindtrace-cn-export-2026-06-25T12-00-00Z\.json"$/,
    );

    const rawText = await response.text();
    // Ensure zero cross-user leakage and zero internal/forbidden field leakage
    expect(rawText).not.toContain(userA);
    expect(rawText).not.toContain(userB);
    expect(rawText).not.toContain(subA);
    expect(rawText).not.toContain(subB);
    expect(rawText).not.toContain("测试用户乙");
    expect(rawText).not.toContain("虚构测试日记乙内容");
    expect(rawText).not.toContain("FORBIDDEN_PROMPT_LEAK");
    expect(rawText).not.toContain("FORBIDDEN_RAW_OUTPUT_LEAK");
    expect(rawText).not.toContain("FORBIDDEN_OPERATION_ID_LEAK");

    const parsed = JSON.parse(rawText) as {
      schemaVersion: number;
      format: string;
      region: string;
      account: { status: string; displayName: string };
      consents: { product: unknown[]; aiProcessing: unknown[] };
      journalEntries: Array<{ id: string; note: string }>;
      entryFeedback: Array<{
        entryId: string;
        revision: number;
        metadata: Record<string, unknown>;
      }>;
    };

    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.format).toBe("json");
    expect(parsed.region).toBe("china_mainland");
    expect(parsed.account.status).toBe("active");
    expect(parsed.account.displayName).toBe("测试用户甲");
    expect(parsed.consents.product).toHaveLength(1);
    expect(parsed.consents.aiProcessing).toHaveLength(1);
    expect(parsed.journalEntries).toHaveLength(1);
    expect(parsed.journalEntries[0]).toMatchObject({
      id: "entry-exp-a-1",
      note: "虚构测试日记甲内容",
    });
    // Only the succeeded feedback row (revision 1) is exported; failed/claimed are invisible via RLS
    expect(parsed.entryFeedback).toHaveLength(1);
    expect(parsed.entryFeedback[0]).toMatchObject({
      entryId: "entry-exp-a-1",
      revision: 1,
      metadata: {
        modelVersion: "qwen-plus",
        promptVersion: "entry-feedback-v1",
        safetyPolicyVersion: "safety-v1",
      },
    });

    // Cross-user verification: User B sees only User B's data
    const resultB = await exportService.exportAccountData(
      {
        scope: { appUserId: appUserIdSchema.parse(userB) },
        authenticatedAtSeconds: FIXED_NOW_SECONDS - 30,
      },
      { format: "json" },
    );
    expect(resultB.document.account.displayName).toBe("测试用户乙");
    expect(resultB.document.journalEntries).toHaveLength(1);
    expect(resultB.document.journalEntries[0].id).toBe("entry-exp-b-1");
    expect(resultB.document.entryFeedback).toHaveLength(1);
    expect(resultB.document.entryFeedback[0].entryId).toBe("entry-exp-b-1");
    expect(resultB.json).not.toContain("entry-exp-a-1");
  });

  it("blocks deletion_requested accounts, missing accounts, and stale authentication", async () => {
    const userFrozen = `fictional-exp-frozen-${randomUUID().slice(0, 8)}`;
    await seedExportUser({
      userId: userFrozen,
      subject: `fictional-exp-sub-frozen-${randomUUID().slice(0, 8)}`,
      status: "deletion_requested",
      displayName: "冻结账户测试",
      entryId: "entry-exp-frozen-1",
      note: "冻结账户不应导出",
    });

    await expect(
      exportService.exportAccountData(
        {
          scope: { appUserId: appUserIdSchema.parse(userFrozen) },
          authenticatedAtSeconds: FIXED_NOW_SECONDS - 30,
        },
        { format: "json" },
      ),
    ).rejects.toThrowError(new ChinaExportServiceError("ACCOUNT_NOT_ACTIVE"));

    const missingUser = `fictional-exp-missing-${randomUUID().slice(0, 8)}`;
    await expect(
      exportService.exportAccountData(
        {
          scope: { appUserId: appUserIdSchema.parse(missingUser) },
          authenticatedAtSeconds: FIXED_NOW_SECONDS - 30,
        },
        { format: "json" },
      ),
    ).rejects.toThrowError(new ChinaExportServiceError("ACCOUNT_NOT_FOUND"));

    await expect(
      exportService.exportAccountData(
        {
          scope: { appUserId: appUserIdSchema.parse(userFrozen) },
          authenticatedAtSeconds: FIXED_NOW_SECONDS - 600,
        },
        { format: "json" },
      ),
    ).rejects.toThrowError(new ChinaExportServiceError("RECENT_AUTH_REQUIRED"));
  });
});
