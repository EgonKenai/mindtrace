import { createRequire } from "node:module";
import fs from "node:fs";
import { describe, it, expect, vi } from "vitest";
const require = createRequire(import.meta.url);
type Snapshot = ReturnType<typeof fixture>;
const plan = require("../../scripts/postgres-feedback-cleanup-plan.cjs") as {
  analyze: (s: Snapshot) => {
    digest: string;
    keyGraphValid: boolean;
    cleanupAuthorized: boolean;
  };
  capture: (
    c: { query: (q: string, p: unknown[]) => Promise<{ rows: unknown[] }> },
    run: string,
    counts: unknown,
  ) => Promise<Snapshot>;
  executeApprovedPlan: (
    a: Record<string, unknown>,
    approval: Record<string, unknown>,
  ) => Promise<{ state: string; retryAllowed?: boolean }>;
};
function fixture() {
  const accounts = Array.from({ length: 5 }, (_, i) => ({
    appUserId: `fictional-${i}`,
  }));
  const identities = accounts.map((a, i) => ({
    ...a,
    identityId: `identity-${i}`,
    provider: "cloudbase",
    issuer: "cloudbase:ap-shanghai:fictional-browser",
    matchesRun: true,
  }));
  const sessions = Array.from({ length: 7 }, (_, i) => ({
    ...accounts[i % 5],
    sessionId: `session-${i}`,
    identityId: identities[i % 5].identityId,
    provider: "cloudbase",
    issuer: "cloudbase:ap-shanghai:fictional-browser",
    environmentId: "fictional-browser",
    clientId: "fictional-browser-client",
  }));
  return {
    run: "eb18fb37-725e-4bf8-8554-a497b155750d",
    accounts,
    identities,
    productConsents: accounts.map((a) => ({ ...a, consentId: "product" })),
    aiConsents: accounts.map((a) => ({ ...a, consentId: "ai" })),
    journals: [{ appUserId: "fictional-0", entryId: "entry", revision: "1" }],
    sessions,
    credentials: sessions.slice(0, 2).map((s) => ({ sessionId: s.sessionId })),
    feedback: [] as { appUserId: string; entryId: string; revision: number }[],
    untouched: [
      "mindtrace.accounts",
      "mindtrace.auth_identities",
      "mindtrace.product_consents",
      "mindtrace.ai_processing_consents",
      "mindtrace.journal_entries",
      "mindtrace_auth.sessions",
      "mindtrace_auth.session_credentials",
      "mindtrace_feedback.entries",
      "mindtrace_auth.verification_challenges",
      "mindtrace_auth.rate_limit_buckets",
    ].map((table, i) => ({
      table,
      count: [6, 5, 5, 5, 1, 7, 2, 0, 16, 32][i],
    })),
  };
}
function adapter(mode = "success") {
  const snapshot = fixture(),
    rows = new Set(
      snapshot.accounts.map((a) => a.appUserId).concat("unrelated-owner"),
    );
  let before: string[] = [];
  const a = {
    beginFixedLocalTransaction: vi.fn(async () => {
      before = [...rows];
    }),
    verifyTargetHashesAndLock: vi.fn(async () => {}),
    readLockedKeyGraph: vi.fn(async () => snapshot),
    deleteExactAccounts: vi.fn(async (ids: string[]) => {
      for (const [i, id] of ids.entries()) {
        rows.delete(id);
        if (mode === "partial" && i === 1)
          throw new Error("PRIVATE_DATABASE_DETAIL");
      }
      return mode === "delete-count" ? 4 : 5;
    }),
    verifyTargetsAbsentAndUntouchedCounts: vi.fn(
      async () => mode !== "postcheck",
    ),
    rollback: vi.fn(async () => {
      rows.clear();
      before.forEach((id) => rows.add(id));
    }),
    commit: vi.fn(async () => {
      if (mode === "unknown") throw new Error("PRIVATE_COMMIT_DETAIL");
    }),
  };
  return {
    a,
    snapshot,
    rows,
    approval: {
      authorization: "EXACT_FICTIONAL_OWNER_CLEANUP",
      provenance: "independently_confirmed",
      digest: plan.analyze(snapshot).digest,
    },
  };
}
describe("exact fictional fixture cleanup design, mocked transaction only", () => {
  it("a complete candidate key graph is not automatic cleanup approval", () => {
    const value = plan.analyze(fixture());
    expect(value.keyGraphValid).toBe(true);
    expect(value.cleanupAuthorized).toBe(false);
    expect(JSON.stringify(value)).not.toContain("fictional-0");
  });
  it.each([
    "count",
    "duplicate",
    "foreign",
    "identity",
    "session",
    "credential",
    "extra",
  ])("rejects graph defect %s", (mode) => {
    const f = fixture();
    if (mode === "count") f.accounts.pop();
    if (mode === "duplicate")
      f.identities[1].identityId = f.identities[0].identityId;
    if (mode === "foreign") f.journals[0].appUserId = "unrelated-owner";
    if (mode === "identity") f.identities[0].matchesRun = false;
    if (mode === "session")
      f.sessions[0].identityId = f.identities[1].identityId;
    if (mode === "credential") f.credentials[0].sessionId = "unrelated-session";
    if (mode === "extra")
      Object.assign(f.journals[0], { note: "FORBIDDEN_PRIVATE_TEXT" });
    expect(() => plan.analyze(f)).toThrow(/^PLAN_/);
  });
  it("digest is stable under array ordering and changes when an exact key changes", () => {
    const a = fixture(),
      b = fixture();
    b.accounts.reverse();
    expect(plan.analyze(a).digest).toBe(plan.analyze(b).digest);
    b.journals[0].entryId = "other";
    expect(plan.analyze(a).digest).not.toBe(plan.analyze(b).digest);
  });
  it("requires independent provenance and explicit approval before any transaction", async () => {
    const f = adapter();
    await expect(
      plan.executeApprovedPlan(f.a, {
        ...f.approval,
        provenance: "candidate_only",
      }),
    ).rejects.toThrow("PLAN_EXPLICIT_APPROVAL_REQUIRED");
    expect(f.a.beginFixedLocalTransaction).not.toHaveBeenCalled();
  });
  it("whitelist mismatch rolls back without deletion", async () => {
    const f = adapter();
    expect(
      (
        await plan.executeApprovedPlan(f.a, {
          ...f.approval,
          digest: "0".repeat(64),
        })
      ).state,
    ).toBe("rolled_back");
    expect(f.a.deleteExactAccounts).not.toHaveBeenCalled();
    expect(f.a.rollback).toHaveBeenCalledOnce();
  });
  it("target/hash/lock failure never reaches deletion", async () => {
    const f = adapter();
    f.a.verifyTargetHashesAndLock.mockRejectedValue(
      new Error("PRIVATE_TARGET_DETAIL"),
    );
    expect((await plan.executeApprovedPlan(f.a, f.approval)).state).toBe(
      "rolled_back",
    );
    expect(f.a.deleteExactAccounts).not.toHaveBeenCalled();
  });
  it("FK mismatch at the locked reread prevents mutation", async () => {
    const f = adapter();
    f.snapshot.sessions[0].identityId = "wrong-identity";
    expect((await plan.executeApprovedPlan(f.a, f.approval)).state).toBe(
      "rolled_back",
    );
    expect(f.a.deleteExactAccounts).not.toHaveBeenCalled();
  });
  it("rollback failure is explicitly unconfirmed, not a successful rollback", async () => {
    const f = adapter("partial");
    f.a.rollback.mockRejectedValue(new Error("PRIVATE_ROLLBACK_DETAIL"));
    expect((await plan.executeApprovedPlan(f.a, f.approval)).state).toBe(
      "rollback_unconfirmed",
    );
    expect(f.a.commit).not.toHaveBeenCalled();
  });
  it.each(["partial", "delete-count", "postcheck"])(
    "rolls back the entire transaction after %s",
    async (mode) => {
      const f = adapter(mode);
      const result = await plan.executeApprovedPlan(f.a, f.approval);
      expect(result.state).toBe("rolled_back");
      expect(f.rows.size).toBe(6);
      expect(f.a.commit).not.toHaveBeenCalled();
    },
  );
  it("deletes only exact authorized keys and preserves unrelated records", async () => {
    const f = adapter();
    expect((await plan.executeApprovedPlan(f.a, f.approval)).state).toBe(
      "committed",
    );
    expect([...f.rows]).toEqual(["unrelated-owner"]);
    expect(f.snapshot.untouched).toEqual(fixture().untouched);
    expect(f.a.deleteExactAccounts).toHaveBeenCalledWith(
      f.snapshot.accounts.map((a) => a.appUserId),
    );
  });
  it("unknown commit never repeats deletion or claims rollback", async () => {
    const f = adapter("unknown");
    const result = await plan.executeApprovedPlan(f.a, f.approval);
    expect(result).toEqual({ state: "commit_unknown", retryAllowed: false });
    expect(f.a.deleteExactAccounts).toHaveBeenCalledOnce();
    expect(f.a.commit).toHaveBeenCalledOnce();
    expect(f.a.rollback).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain("PRIVATE");
  });
  it("collects only key and FK metadata, no content or authentication secrets", async () => {
    const queries: string[] = [];
    await plan.capture(
      {
        query: async (sql) => {
          queries.push(sql);
          return { rows: [] };
        },
      },
      fixture().run,
      {},
    );
    expect(queries).toHaveLength(8);
    for (const sql of queries) {
      expect(sql).toMatch(/^SELECT /);
      expect(sql).not.toMatch(
        /\b(note|reflection|ciphertext|handle_hash|token_fingerprint|nonce|auth_tag)\b/,
      );
    }
    expect(
      fs.readFileSync("scripts/postgres-feedback-cleanup-plan.cjs", "utf8"),
    ).not.toContain("require('pg')");
  });
});
