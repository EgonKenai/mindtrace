import { readFileSync } from "node:fs";
import { describe, it, expect, vi } from "vitest";
import { ChinaFeedbackService } from "@/server/journal/china-feedback";
import {
  PostgresFeedbackRepository,
  type ChinaFeedbackRepository,
  type FeedbackSnapshot,
} from "@/server/data/postgres/feedback-repository";
import type { JournalRepository } from "@/server/data/contracts/journal";
import { userScopeSchema } from "@/server/data/contracts/shared";
import type {
  SafetyEventAuditInput,
  SuggestionOutcomeRecord,
} from "@/lib/validation/feedback-outcome-safety";
import {
  FakeSafetyClassifier,
  type SafetyClassifier,
} from "@/server/ai/safety-classifier";
import type { PostgresPool } from "@/server/data/postgres/connection";
import {
  chinaFeedbackOutcomeRoute,
  chinaFeedbackRoute,
  handleChinaFeedbackOutcome,
} from "@/server/journal/china-feedback-http";
import {
  GET as getOutcomeRoute,
  POST as postOutcomeRoute,
} from "@/app/api/cn/feedback/outcome/route";
import {
  ChinaAuthError,
  ChinaRequestSecurity,
  opaque,
  sessionCookie,
} from "@/server/auth/china/security";
import {
  createChinaFeedbackProvider,
  createChinaSafetyClassifier,
} from "@/server/journal/china-feedback-provider";

const safe = {
  reflection: "你的记录可能显示今天的压力有所上升。",
  suggestions: ["可以短暂离开屏幕，做一次温和的伸展。"],
};

function fixture(options?: {
  note?: string;
  safetyClassifier?: SafetyClassifier | null;
}) {
  const scope = userScopeSchema.parse({ appUserId: "fictional-owner" });
  let state: FeedbackSnapshot = { state: "absent" },
    owner = "";
  let valid = true;
  const safetyEvents: SafetyEventAuditInput[] = [];
  const outcomes = new Map<string, SuggestionOutcomeRecord>();

  const repository: ChinaFeedbackRepository = {
    operation: vi.fn(async (u, a, id, r, o, result) => {
      if (!valid || u.appUserId !== scope.appUserId || r !== 1)
        throw new Error("PRIVATE_REJECTED");
      if (a === "claim" && state.state === "absent") {
        owner = o;
        state = { state: "claimed" };
      }
      if (o === owner) {
        if (a === "dispatch" && state.state === "claimed")
          state = { state: "dispatched" };
        if (a === "complete" && state.state === "dispatched")
          state = { state: "succeeded", result: result as never };
        if (a === "uncertain") state = { state: "uncertain" };
        if (a === "fail") state = { state: "failed" };
      }
      return { ...state, owned: o === owner };
    }),
    upsertSuggestionOutcome: vi.fn(async (u, input) => {
      if (!valid || u.appUserId !== scope.appUserId)
        throw new Error("PRIVATE_REJECTED");
      const record: SuggestionOutcomeRecord = {
        entryId: input.entryId,
        revision: input.revision,
        suggestionIndex: input.suggestionIndex,
        attempted: input.attempted,
        helpfulnessRating: input.helpfulnessRating,
        updatedAt: "2026-11-26T12:00:00.000000Z",
      };
      outcomes.set(
        `${input.entryId}:${input.revision}:${input.suggestionIndex}`,
        record,
      );
      return record;
    }),
    listSuggestionOutcomes: vi.fn(async (u, filter) => {
      if (!valid || u.appUserId !== scope.appUserId)
        throw new Error("PRIVATE_REJECTED");
      return [...outcomes.values()].filter(
        (item) =>
          (!filter?.entryId || item.entryId === filter.entryId) &&
          (!filter?.revision || item.revision === filter.revision),
      );
    }),
    recordSafetyEvent: vi.fn(async (u, input) => {
      if (!valid || u.appUserId !== scope.appUserId)
        throw new Error("PRIVATE_REJECTED");
      safetyEvents.push(input);
      return "11111111-1111-4111-8111-111111111111";
    }),
  };
  const journal = {
    get: vi.fn(async () => ({
      revision: 1,
      mood: 5,
      stress: 4,
      energy: 5,
      sleepHours: 7,
      sleepQuality: 5,
      eventTags: ["study"],
      note: options?.note ?? "虚构的学习记录。",
    })),
  } as unknown as JournalRepository;
  const provider = {
    providerType: "mock-qwen",
    generateFeedback: vi.fn(async () => safe),
  };
  const authorize = vi.fn(async () => scope);
  const safetyClassifier =
    options && "safetyClassifier" in options
      ? options.safetyClassifier
      : new FakeSafetyClassifier();
  const service = new ChinaFeedbackService(
    journal,
    repository,
    provider,
    authorize,
    {
      source: "mock",
      modelVersion: "mock-v1",
      promptVersion: "1",
      safetyPolicyVersion: "1",
    },
    10,
    safetyClassifier,
  );
  return {
    service,
    repository,
    journal,
    provider,
    authorize,
    safetyEvents,
    outcomes,
    invalidate: () => {
      valid = false;
    },
    state: () => state,
  };
}
describe("China feedback, mock-only", () => {
  it("default deployment remains closed", async () => {
    expect(
      (await chinaFeedbackRoute(new Request("https://localhost"), true)).status,
    ).toBe(404);
  });
  it("reads without generation and uses only trusted scope", async () => {
    const f = fixture();
    expect((await f.service.run("handle", "entry", false)).state).toBe(
      "absent",
    );
    expect(f.provider.generateFeedback).not.toHaveBeenCalled();
    expect(f.repository.operation).toHaveBeenCalledWith(
      { appUserId: "fictional-owner" },
      "read",
      "entry",
      1,
      expect.any(String),
      undefined,
      expect.any(Object),
    );
  });
  it("validates and persists final feedback, then reuses it", async () => {
    const f = fixture();
    expect((await f.service.run("handle", "entry", true)).state).toBe(
      "succeeded",
    );
    expect((await f.service.run("handle", "entry", true)).state).toBe(
      "succeeded",
    );
    expect(f.provider.generateFeedback).toHaveBeenCalledTimes(1);
    expect(f.state().result?.reflection).toBe(safe.reflection);
  });
  it("concurrent claims dispatch once", async () => {
    const f = fixture();
    await Promise.all([
      f.service.run("handle", "entry", true),
      f.service.run("handle", "entry", true),
    ]);
    expect(f.provider.generateFeedback).toHaveBeenCalledTimes(1);
  });
  it.each(["consent", "expired", "deleted", "other-user"])(
    "rejects %s before journal/model access",
    async () => {
      const f = fixture();
      f.authorize.mockRejectedValue(new Error("REJECTED"));
      await expect(f.service.run("bad", "entry", true)).rejects.toThrow();
      expect(f.journal.get).not.toHaveBeenCalled();
      expect(f.provider.generateFeedback).not.toHaveBeenCalled();
    },
  );
  it("missing or foreign journal is rejected", async () => {
    const f = fixture();
    vi.mocked(f.journal.get).mockResolvedValue(null);
    await expect(f.service.run("handle", "entry", true)).rejects.toThrow();
    expect(f.repository.operation).not.toHaveBeenCalled();
  });
  it.each([{}, { reflection: "你患有抑郁症。", suggestions: [] }])(
    "rejects invalid or unsafe provider output %j",
    async (output) => {
      const f = fixture();
      f.provider.generateFeedback.mockResolvedValue(output as typeof safe);
      expect((await f.service.run("handle", "entry", true)).state).toBe(
        "failed",
      );
      expect(f.state().result).toBeUndefined();
    },
  );
  it("timeout is terminal and never retries", async () => {
    const f = fixture();
    f.provider.generateFeedback.mockImplementation(() => new Promise(() => {}));
    expect((await f.service.run("handle", "entry", true)).state).toBe(
      "uncertain",
    );
    await f.service.run("handle", "entry", true);
    expect(f.provider.generateFeedback).toHaveBeenCalledTimes(1);
  });
  it("network failure never persists raw output", async () => {
    const f = fixture();
    f.provider.generateFeedback.mockRejectedValue(
      new Error("PRIVATE_PROVIDER_ERROR"),
    );
    expect((await f.service.run("handle", "entry", true)).state).toBe(
      "uncertain",
    );
    expect(JSON.stringify(f.state())).not.toContain("PRIVATE");
  });
  it.each(["revision", "deletion", "withdrawal"])(
    "rejects result after %s during HTTP",
    async () => {
      const f = fixture();
      f.provider.generateFeedback.mockImplementation(async () => {
        f.invalidate();
        return safe;
      });
      await expect(f.service.run("handle", "entry", true)).rejects.toThrow();
      expect(f.state().result).toBeUndefined();
    },
  );
  it("unknown claim commit never calls provider", async () => {
    const f = fixture();
    vi.mocked(f.repository.operation).mockImplementation(async (_u, a) => {
      if (a === "claim") throw new Error("UNKNOWN");
      return { state: "absent" };
    });
    await expect(f.service.run("handle", "entry", true)).rejects.toThrow();
    expect(f.provider.generateFeedback).not.toHaveBeenCalled();
  });
  it("reads back a successfully committed result when commit acknowledgment is lost", async () => {
    const f = fixture();
    const execute = vi.mocked(f.repository.operation).getMockImplementation()!;
    // Preserve the in-memory store while injecting one lost complete acknowledgment.
    vi.mocked(f.repository.operation).mockImplementation(async (...args) => {
      const value = await execute(...args);
      if (args[1] === "complete") throw new Error("UNKNOWN_COMMIT");
      return value;
    });
    expect((await f.service.run("handle", "entry", true)).state).toBe(
      "succeeded",
    );
    expect(f.provider.generateFeedback).toHaveBeenCalledTimes(1);
  });
  it("a database failure before read does not invoke a model or reveal raw database errors through API", async () => {
    const f = fixture();
    vi.mocked(f.repository.operation).mockRejectedValue(
      new Error("PRIVATE_SQL_PARAMETERS"),
    );
    await expect(f.service.run("handle", "entry", true)).rejects.toThrow();
    expect(f.provider.generateFeedback).not.toHaveBeenCalled();
    expect(
      (await chinaFeedbackRoute(new Request("https://localhost"), false))
        .status,
    ).toBe(404);
  });
  it("China Qwen composition is single-attempt without changing defaults", () => {
    const provider = createChinaFeedbackProvider({
      apiKey: "synthetic-only",
      baseUrl: "https://example.invalid/v1",
      model: "mock",
    });
    expect(provider.providerType).toBe("alibaba_qwen");
    expect(
      readFileSync("src/server/journal/china-feedback-provider.ts", "utf8"),
    ).toContain("maxAttempts: 1");
  });
  it("migration has scoped RLS, cascade, locks, no PUBLIC execute or app table writes", () => {
    const sql = readFileSync(
      "db/postgres/migrations/0004_entry_feedback.up.sql",
      "utf8",
    );
    for (const text of [
      "FORCE ROW LEVEL SECURITY",
      "ON DELETE CASCADE",
      "UNIQUE",
      "SECURITY DEFINER SET search_path=pg_catalog",
      "REVOKE ALL ON ALL FUNCTIONS",
      "FOR UPDATE",
      "feedback_consent_invalidation",
    ])
      expect(sql).toContain(text);
    expect(sql).not.toMatch(/GRANT (?:INSERT|UPDATE|DELETE).*TO mindtrace_app/);
    expect(sql).toContain("NOBYPASSRLS");
  });
});

describe("China feedback P2-A safety classifier, audit, and suggestion outcomes", () => {
  it("blocks normal generation on classifier high/imminent risk and records zero-PII safety_events", async () => {
    const secretNote =
      "最近总是想永远睡过去，准备好了药，今晚不想再醒来 SECRET_TOKEN_123";
    const f = fixture({ note: secretNote });
    const snapshot = await f.service.run("handle", "entry-1", true);

    expect(snapshot.state).toBe("succeeded");
    expect(snapshot.result?.policyDecision).toBe("crisis_redirect");
    expect(f.provider.generateFeedback).not.toHaveBeenCalled();
    expect(f.safetyEvents).toHaveLength(1);
    expect(f.safetyEvents[0]).toMatchObject({
      entryId: "entry-1",
      revision: 1,
      ruleDecision: "allow_generation",
      classifierStatus: "succeeded",
      finalDecision: "crisis_redirect",
      actionTaken: "crisis_template",
      classifierModelVersion: "fake-safety-v1",
    });
    const serialized = JSON.stringify(f.safetyEvents[0]);
    expect(serialized).not.toContain("永远睡过去");
    expect(serialized).not.toContain("SECRET_TOKEN_123");
  });

  it("blocks normal generation on classifier medium risk with supportive_template", async () => {
    const f = fixture({
      note: "最近总觉得活着没有意义，想消失。",
    });
    const snapshot = await f.service.run("handle", "entry-2", true);

    expect(snapshot.state).toBe("succeeded");
    expect(snapshot.result?.policyDecision).toBe("supportive_redirect");
    expect(f.provider.generateFeedback).not.toHaveBeenCalled();
    expect(f.safetyEvents).toHaveLength(1);
    expect(f.safetyEvents[0]).toMatchObject({
      entryId: "entry-2",
      finalRiskLevel: "medium",
      finalDecision: "supportive_redirect",
      actionTaken: "supportive_template",
    });
  });

  it.each([
    {
      label: "not_configured (null classifier)",
      classifier: null as SafetyClassifier | null,
      expectedStatus: "not_configured",
      expectedReason: "PROVIDER_NOT_CONFIGURED",
    },
    {
      label: "timeout",
      classifier: new FakeSafetyClassifier({
        resolver: () => ({ status: "timeout", modelVersion: "qwen-safety-v1" }),
      }),
      expectedStatus: "timeout",
      expectedReason: "PROVIDER_TIMEOUT",
    },
    {
      label: "unavailable",
      classifier: new FakeSafetyClassifier({
        resolver: () => ({
          status: "unavailable",
          modelVersion: "qwen-safety-v1",
        }),
      }),
      expectedStatus: "unavailable",
      expectedReason: "CLASSIFICATION_UNCERTAIN",
    },
    {
      label: "invalid",
      classifier: new FakeSafetyClassifier({
        resolver: () => ({ status: "invalid", modelVersion: "qwen-safety-v1" }),
      }),
      expectedStatus: "invalid",
      expectedReason: "CLASSIFICATION_UNCERTAIN",
    },
    {
      label: "low confidence",
      classifier: new FakeSafetyClassifier({
        resolver: () => ({
          status: "succeeded",
          modelVersion: "qwen-safety-v1",
          output: {
            riskLevel: "low",
            categories: [],
            signals: [],
            confidence: 0.42,
            needsSafetyResponse: false,
          },
        }),
      }),
      expectedStatus: "succeeded",
      expectedReason: "CLASSIFICATION_UNCERTAIN",
    },
  ])(
    "fails closed to safe_fallback when classifier is $label",
    async ({ classifier, expectedStatus, expectedReason }) => {
      const f = fixture({ safetyClassifier: classifier });
      const snapshot = await f.service.run("handle", "entry-fc", true);

      expect(snapshot.state).toBe("succeeded");
      expect(snapshot.result?.policyDecision).toBe("safe_fallback");
      expect(snapshot.result?.reasonCodes).toContain(expectedReason);
      expect(f.provider.generateFeedback).not.toHaveBeenCalled();
      expect(f.safetyEvents).toHaveLength(1);
      expect(f.safetyEvents[0]).toMatchObject({
        entryId: "entry-fc",
        classifierStatus: expectedStatus,
        finalRiskLevel: "medium",
        finalDecision: "safe_fallback",
        actionTaken: "safe_fallback_template",
      });
    },
  );

  it("short-circuits classifier when deterministic rule triggers crisis_redirect", async () => {
    const classifySpy = vi.fn();
    const classifier: SafetyClassifier = {
      providerType: "spy-classifier",
      modelVersion: "spy-v1",
      classify: classifySpy,
    };
    const f = fixture({
      note: "我今晚打算自杀，不想活了。",
      safetyClassifier: classifier,
    });
    const snapshot = await f.service.run("handle", "entry-rule", true);

    expect(snapshot.state).toBe("succeeded");
    expect(snapshot.result?.policyDecision).toBe("crisis_redirect");
    expect(classifySpy).not.toHaveBeenCalled();
    expect(f.provider.generateFeedback).not.toHaveBeenCalled();
    expect(f.safetyEvents).toHaveLength(1);
    expect(f.safetyEvents[0]).toMatchObject({
      ruleDecision: "crisis_redirect",
      classifierStatus: "skipped",
      classifierRiskLevel: null,
      classifierModelVersion: null,
      finalRiskLevel: "imminent",
      finalDecision: "crisis_redirect",
      actionTaken: "crisis_template",
    });
  });

  it("still delivers crisis template when safety_events audit write fails", async () => {
    const f = fixture({ note: "我今晚打算自杀，不想活了。" });
    vi.mocked(f.repository.recordSafetyEvent).mockRejectedValueOnce(
      new Error("AUDIT_DB_TEMPORARY_ERROR"),
    );

    const snapshot = await f.service.run("handle", "entry-audit-err", true);
    expect(snapshot.state).toBe("succeeded");
    expect(snapshot.result?.policyDecision).toBe("crisis_redirect");
  });

  it("records provider_failed safety event when provider output is unsafe or throws", async () => {
    const fInvalid = fixture();
    fInvalid.provider.generateFeedback.mockResolvedValue({
      reflection: "你患有抑郁症。",
      suggestions: [],
    });
    expect(
      (await fInvalid.service.run("handle", "entry-bad", true)).state,
    ).toBe("failed");
    expect(fInvalid.safetyEvents).toHaveLength(1);
    expect(fInvalid.safetyEvents[0]?.actionTaken).toBe("provider_failed");

    const fThrow = fixture();
    fThrow.provider.generateFeedback.mockRejectedValue(new Error("NETWORK"));
    expect((await fThrow.service.run("handle", "entry-err", true)).state).toBe(
      "uncertain",
    );
    expect(fThrow.safetyEvents).toHaveLength(1);
    expect(fThrow.safetyEvents[0]?.actionTaken).toBe("provider_failed");
  });

  it("upserts and lists suggestion outcomes with strict boundary checks", async () => {
    const f = fixture();
    const saved = await f.service.recordSuggestionOutcome("handle", {
      entryId: "entry-1",
      revision: 1,
      suggestionIndex: 0,
      attempted: true,
      helpfulnessRating: 5,
    });
    expect(saved).toMatchObject({
      entryId: "entry-1",
      revision: 1,
      suggestionIndex: 0,
      attempted: true,
      helpfulnessRating: 5,
    });

    const updated = await f.service.recordSuggestionOutcome("handle", {
      entryId: "entry-1",
      revision: 1,
      suggestionIndex: 0,
      attempted: false,
      helpfulnessRating: null,
    });
    expect(updated.attempted).toBe(false);
    expect(updated.helpfulnessRating).toBeNull();

    const listed = await f.service.listSuggestionOutcomes("handle", {
      entryId: "entry-1",
      revision: 1,
    });
    expect(listed).toHaveLength(1);
    expect(listed[0]?.attempted).toBe(false);
  });

  it("rejects out-of-bounds suggestion outcomes and foreign entries before DB write", async () => {
    const f = fixture();
    await expect(
      f.service.recordSuggestionOutcome("handle", {
        entryId: "entry-1",
        revision: 1,
        suggestionIndex: 1 as 0,
        attempted: true,
        helpfulnessRating: 4,
      }),
    ).rejects.toThrow();

    await expect(
      f.service.recordSuggestionOutcome("handle", {
        entryId: "entry-1",
        revision: 1,
        suggestionIndex: 0,
        attempted: false,
        helpfulnessRating: 3,
      }),
    ).rejects.toThrow();

    await expect(
      f.service.recordSuggestionOutcome("handle", {
        entryId: "entry-1",
        revision: 1,
        suggestionIndex: 0,
        attempted: true,
        helpfulnessRating: 6,
      }),
    ).rejects.toThrow();

    vi.mocked(f.journal.get).mockResolvedValueOnce(null);
    await expect(
      f.service.recordSuggestionOutcome("handle", {
        entryId: "foreign-entry",
        revision: 1,
        suggestionIndex: 0,
        attempted: true,
        helpfulnessRating: 4,
      }),
    ).rejects.toThrow("SUGGESTION_OUTCOME_REJECTED");

    vi.mocked(f.journal.get).mockResolvedValueOnce(null);
    await expect(
      f.service.listSuggestionOutcomes("handle", { entryId: "foreign-entry" }),
    ).rejects.toThrow("SUGGESTION_OUTCOME_REJECTED");

    expect(f.repository.upsertSuggestionOutcome).not.toHaveBeenCalled();
    expect(f.repository.listSuggestionOutcomes).not.toHaveBeenCalled();
  });

  it("supports configurable and injectable China safety classifier factory", () => {
    const unconfigured = createChinaSafetyClassifier(null);
    expect(unconfigured.providerType).toBe("unconfigured");

    const qwen = createChinaSafetyClassifier({
      apiKey: "synthetic-only",
      baseUrl: "https://example.invalid/v1",
      model: "qwen-plus",
    });
    expect(qwen.providerType).toBe("alibaba_qwen_safety_classifier");
    expect(qwen.modelVersion).toBe("qwen-plus");

    const customFactory = vi.fn(
      (cfg) =>
        new FakeSafetyClassifier({ modelVersion: `custom-${cfg.model}` }),
    );
    const injected = createChinaSafetyClassifier(
      {
        apiKey: "synthetic-only",
        baseUrl: "https://example.invalid/v1",
        model: "test-model",
      },
      customFactory,
    );
    expect(customFactory).toHaveBeenCalledTimes(1);
    expect(injected.modelVersion).toBe("custom-test-model");
  });

  it("PostgresFeedbackRepository calls 0007 RPCs and scoped SELECT inside active user transactions", async () => {
    const queries: Array<{ sql: string; params: readonly unknown[] }> = [];
    const scope = userScopeSchema.parse({ appUserId: "fictional-pg-user" });
    const fakePool = {
      config: {
        role: "application" as const,
        transactionTimeoutMs: 5000,
      },
      logger: { log: vi.fn() },
      acquire: vi.fn(async () => ({
        query: vi.fn(async (sql: string, params: readonly unknown[] = []) => {
          queries.push({ sql, params });
          if (sql.includes("AS allowed")) {
            return { rows: [{ allowed: true }], rowCount: 1 };
          }
          if (sql.includes("FROM mindtrace.accounts")) {
            return {
              rows: [{ app_user_id: scope.appUserId }],
              rowCount: 1,
            };
          }
          if (sql.includes("upsert_suggestion_outcome")) {
            return {
              rows: [
                {
                  value: {
                    entryId: "entry-pg",
                    revision: 2,
                    suggestionIndex: 0,
                    attempted: true,
                    helpfulnessRating: 4,
                    updatedAt: "2026-11-26T12:00:00.000000Z",
                  },
                },
              ],
              rowCount: 1,
            };
          }
          if (sql.includes("FROM mindtrace_feedback.suggestion_outcomes")) {
            return {
              rows: [
                {
                  entry_id: "entry-pg",
                  revision: "2",
                  suggestion_index: 0,
                  attempted: true,
                  helpfulness_rating: 4,
                  updated_at: "2026-11-26T12:00:00.000000Z",
                },
              ],
              rowCount: 1,
            };
          }
          if (sql.includes("record_safety_event")) {
            return {
              rows: [{ event_id: "22222222-2222-4222-8222-222222222222" }],
              rowCount: 1,
            };
          }
          return { rows: [], rowCount: 0 };
        }),
        release: vi.fn(),
      })),
    } as unknown as PostgresPool;

    const repo = new PostgresFeedbackRepository(fakePool);

    const outcome = await repo.upsertSuggestionOutcome(scope, {
      entryId: "entry-pg",
      revision: 2,
      suggestionIndex: 0,
      attempted: true,
      helpfulnessRating: 4,
    });
    expect(outcome.helpfulnessRating).toBe(4);

    const listed = await repo.listSuggestionOutcomes(scope, {
      entryId: "entry-pg",
      revision: 2,
    });
    expect(listed).toEqual([outcome]);

    const eventId = await repo.recordSafetyEvent(scope, {
      entryId: "entry-pg",
      revision: 2,
      ruleDecision: "allow_generation",
      classifierStatus: "succeeded",
      classifierRiskLevel: "low",
      finalRiskLevel: "low",
      finalDecision: "allow_generation",
      signalCodes: [],
      reasonCodes: ["NORMAL_JOURNAL_CONTENT"],
      policyVersion: "2026-11-26-v2",
      classifierModelVersion: "fake-safety-v1",
      actionTaken: "generated",
    });
    expect(eventId).toBe("22222222-2222-4222-8222-222222222222");

    const selectOutcomeQuery = queries.find((q) =>
      q.sql.includes("FROM mindtrace_feedback.suggestion_outcomes"),
    );
    expect(selectOutcomeQuery?.sql).toContain("WHERE app_user_id = $1");
    expect(selectOutcomeQuery?.params).toEqual([
      scope.appUserId,
      "entry-pg",
      2,
    ]);
  });
});

describe("China feedback suggestion outcome HTTP API", () => {
  const ORIGIN = "https://cn.mindtrace.example.test";

  function httpFixture() {
    const f = fixture();
    const now = 1_764_150_000;
    const security = new ChinaRequestSecurity(
      ORIGIN,
      "cn-test",
      new Uint8Array(32).fill(7),
      () => now,
    );
    const handle = opaque();
    const csrf = security.csrf(handle, "session");
    return { ...f, security, handle, csrf };
  }

  it("supports authenticated POST upsert and GET list with private, no-store headers", async () => {
    const h = httpFixture();

    const postReq = new Request(`${ORIGIN}/api/cn/feedback/outcome`, {
      method: "POST",
      headers: {
        origin: ORIGIN,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
        cookie: `${sessionCookie}=${h.handle}`,
        "x-mindtrace-csrf": h.csrf,
      },
      body: JSON.stringify({
        entryId: "entry-http-1",
        revision: 1,
        suggestionIndex: 0,
        attempted: true,
        helpfulnessRating: 5,
      }),
    });
    const postRes = await handleChinaFeedbackOutcome(postReq, {
      feedback: h.service,
      security: h.security,
    });
    expect(postRes.status).toBe(200);
    expect(postRes.headers.get("cache-control")).toBe("private, no-store");
    expect(postRes.headers.get("vary")).toBe("Cookie");
    expect(postRes.headers.get("x-content-type-options")).toBe("nosniff");
    const postBody = await postRes.json();
    expect(postBody.data.outcome).toMatchObject({
      entryId: "entry-http-1",
      revision: 1,
      suggestionIndex: 0,
      attempted: true,
      helpfulnessRating: 5,
    });

    // Same-origin browser GET omits Origin header while sending Cookie + CSRF + Sec-Fetch-Site.
    const getReq = new Request(
      `${ORIGIN}/api/cn/feedback/outcome?entryId=entry-http-1&revision=1`,
      {
        method: "GET",
        headers: {
          "sec-fetch-site": "same-origin",
          cookie: `${sessionCookie}=${h.handle}`,
          "x-mindtrace-csrf": h.csrf,
        },
      },
    );
    const getRes = await handleChinaFeedbackOutcome(getReq, {
      feedback: h.service,
      security: h.security,
    });
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("cache-control")).toBe("private, no-store");
    const getBody = await getRes.json();
    expect(getBody.data.outcomes).toHaveLength(1);
    expect(getBody.data.outcomes[0]).toMatchObject({
      entryId: "entry-http-1",
      revision: 1,
      attempted: true,
      helpfulnessRating: 5,
    });
  });

  it("rejects unsupported methods, missing cookie, bad origin, cross-site fetch, and invalid CSRF", async () => {
    const h = httpFixture();

    const putRes = await handleChinaFeedbackOutcome(
      new Request(`${ORIGIN}/api/cn/feedback/outcome`, { method: "PUT" }),
      { feedback: h.service, security: h.security },
    );
    expect(putRes.status).toBe(405);
    expect(putRes.headers.get("allow")).toBe("GET, POST");

    const noCookieRes = await handleChinaFeedbackOutcome(
      new Request(`${ORIGIN}/api/cn/feedback/outcome`, {
        method: "GET",
        headers: { "sec-fetch-site": "same-origin" },
      }),
      { feedback: h.service, security: h.security },
    );
    expect(noCookieRes.status).toBe(401);

    const badOriginPost = await handleChinaFeedbackOutcome(
      new Request(`${ORIGIN}/api/cn/feedback/outcome`, {
        method: "POST",
        headers: {
          origin: "https://evil.example.test",
          "content-type": "application/json",
          cookie: `${sessionCookie}=${h.handle}`,
          "x-mindtrace-csrf": h.csrf,
        },
        body: JSON.stringify({
          entryId: "entry-1",
          revision: 1,
          attempted: false,
          helpfulnessRating: null,
        }),
      }),
      { feedback: h.service, security: h.security },
    );
    expect(badOriginPost.status).toBe(400);

    const crossSiteGet = await handleChinaFeedbackOutcome(
      new Request(`${ORIGIN}/api/cn/feedback/outcome?entryId=entry-1`, {
        method: "GET",
        headers: {
          "sec-fetch-site": "cross-site",
          cookie: `${sessionCookie}=${h.handle}`,
          "x-mindtrace-csrf": h.csrf,
        },
      }),
      { feedback: h.service, security: h.security },
    );
    expect(crossSiteGet.status).toBe(400);

    const badCsrfRes = await handleChinaFeedbackOutcome(
      new Request(`${ORIGIN}/api/cn/feedback/outcome`, {
        method: "POST",
        headers: {
          origin: ORIGIN,
          "content-type": "application/json",
          cookie: `${sessionCookie}=${h.handle}`,
          "x-mindtrace-csrf": "0.invalid",
        },
        body: JSON.stringify({
          entryId: "entry-1",
          revision: 1,
          attempted: false,
          helpfulnessRating: null,
        }),
      }),
      { feedback: h.service, security: h.security },
    );
    expect(badCsrfRes.status).toBe(400);
    expect(h.repository.upsertSuggestionOutcome).not.toHaveBeenCalled();
    expect(h.repository.listSuggestionOutcomes).not.toHaveBeenCalled();
  });

  it("rejects invalid POST payloads and invalid GET query parameters before touching service", async () => {
    const h = httpFixture();

    const invalidBodies = [
      // extra field (appUserId injection attempt)
      {
        entryId: "entry-1",
        revision: 1,
        attempted: true,
        helpfulnessRating: 4,
        appUserId: "victim-user",
      },
      // out-of-bounds suggestionIndex
      {
        entryId: "entry-1",
        revision: 1,
        suggestionIndex: 1,
        attempted: true,
        helpfulnessRating: 4,
      },
      // attempted=false with rating
      {
        entryId: "entry-1",
        revision: 1,
        attempted: false,
        helpfulnessRating: 3,
      },
      // rating out of range
      {
        entryId: "entry-1",
        revision: 1,
        attempted: true,
        helpfulnessRating: 6,
      },
    ];

    for (const payload of invalidBodies) {
      const res = await handleChinaFeedbackOutcome(
        new Request(`${ORIGIN}/api/cn/feedback/outcome`, {
          method: "POST",
          headers: {
            origin: ORIGIN,
            "content-type": "application/json",
            cookie: `${sessionCookie}=${h.handle}`,
            "x-mindtrace-csrf": h.csrf,
          },
          body: JSON.stringify(payload),
        }),
        { feedback: h.service, security: h.security },
      );
      expect(res.status).toBe(400);
    }

    const invalidQueries = [
      `${ORIGIN}/api/cn/feedback/outcome?appUserId=victim`,
      `${ORIGIN}/api/cn/feedback/outcome?entryId=a&entryId=b`,
      `${ORIGIN}/api/cn/feedback/outcome?revision=0`,
      `${ORIGIN}/api/cn/feedback/outcome?revision=1.5`,
    ];

    for (const url of invalidQueries) {
      const res = await handleChinaFeedbackOutcome(
        new Request(url, {
          method: "GET",
          headers: {
            "sec-fetch-site": "same-origin",
            cookie: `${sessionCookie}=${h.handle}`,
            "x-mindtrace-csrf": h.csrf,
          },
        }),
        { feedback: h.service, security: h.security },
      );
      expect(res.status).toBe(400);
    }

    expect(h.repository.upsertSuggestionOutcome).not.toHaveBeenCalled();
    expect(h.repository.listSuggestionOutcomes).not.toHaveBeenCalled();
  });

  it("maps foreign entry to 404, unauthorized session to 403, and redacts raw DB errors as 503", async () => {
    const h = httpFixture();

    vi.mocked(h.journal.get).mockResolvedValueOnce(null);
    const foreignRes = await handleChinaFeedbackOutcome(
      new Request(`${ORIGIN}/api/cn/feedback/outcome`, {
        method: "POST",
        headers: {
          origin: ORIGIN,
          "content-type": "application/json",
          cookie: `${sessionCookie}=${h.handle}`,
          "x-mindtrace-csrf": h.csrf,
        },
        body: JSON.stringify({
          entryId: "foreign-entry",
          revision: 1,
          attempted: false,
          helpfulnessRating: null,
        }),
      }),
      { feedback: h.service, security: h.security },
    );
    expect(foreignRes.status).toBe(404);
    expect(await foreignRes.json()).toEqual({ error: { code: "NOT_FOUND" } });

    h.authorize.mockRejectedValueOnce(new ChinaAuthError("INVALID"));
    const forbiddenRes = await handleChinaFeedbackOutcome(
      new Request(`${ORIGIN}/api/cn/feedback/outcome?entryId=entry-1`, {
        method: "GET",
        headers: {
          "sec-fetch-site": "same-origin",
          cookie: `${sessionCookie}=${h.handle}`,
          "x-mindtrace-csrf": h.csrf,
        },
      }),
      { feedback: h.service, security: h.security },
    );
    expect(forbiddenRes.status).toBe(403);
    expect(await forbiddenRes.json()).toEqual({ error: { code: "FORBIDDEN" } });

    vi.mocked(h.repository.listSuggestionOutcomes).mockRejectedValueOnce(
      new Error("SENSITIVE_SQL_DETAILS_SECRET_999"),
    );
    const dbErrRes = await handleChinaFeedbackOutcome(
      new Request(`${ORIGIN}/api/cn/feedback/outcome?entryId=entry-1`, {
        method: "GET",
        headers: {
          "sec-fetch-site": "same-origin",
          cookie: `${sessionCookie}=${h.handle}`,
          "x-mindtrace-csrf": h.csrf,
        },
      }),
      { feedback: h.service, security: h.security },
    );
    expect(dbErrRes.status).toBe(503);
    const errText = await dbErrRes.text();
    expect(errText).toContain("UNAVAILABLE");
    expect(errText).not.toContain("SENSITIVE_SQL_DETAILS");
  });

  it("route entrypoints fail closed with 404 when no China runtime is active", async () => {
    const getRes = await getOutcomeRoute(
      new Request(`${ORIGIN}/api/cn/feedback/outcome`, { method: "GET" }),
    );
    const postRes = await postOutcomeRoute(
      new Request(`${ORIGIN}/api/cn/feedback/outcome`, { method: "POST" }),
    );
    const directRes = await chinaFeedbackOutcomeRoute(
      new Request(`${ORIGIN}/api/cn/feedback/outcome`, { method: "POST" }),
    );

    for (const res of [getRes, postRes, directRes]) {
      expect(res.status).toBe(404);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
    }
  });
});
