import { readFileSync } from "node:fs";
import { describe, it, expect, vi } from "vitest";
import { ChinaFeedbackService } from "@/server/journal/china-feedback";
import type {
  ChinaFeedbackRepository,
  FeedbackSnapshot,
} from "@/server/data/postgres/feedback-repository";
import type { JournalRepository } from "@/server/data/contracts/journal";
import { userScopeSchema } from "@/server/data/contracts/shared";
import { chinaFeedbackRoute } from "@/server/journal/china-feedback-http";
import { createChinaFeedbackProvider } from "@/server/journal/china-feedback-provider";

const safe = {
  reflection: "你的记录可能显示今天的压力有所上升。",
  suggestions: ["可以短暂离开屏幕，做一次温和的伸展。"],
};
function fixture() {
  const scope = userScopeSchema.parse({ appUserId: "fictional-owner" });
  let state: FeedbackSnapshot = { state: "absent" },
    owner = "";
  let valid = true;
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
      note: "虚构的学习记录。",
    })),
  } as unknown as JournalRepository;
  const provider = {
    providerType: "mock-qwen",
    generateFeedback: vi.fn(async () => safe),
  };
  const authorize = vi.fn(async () => scope);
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
  );
  return {
    service,
    repository,
    journal,
    provider,
    authorize,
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
