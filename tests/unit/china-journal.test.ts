import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  ChinaJournalService,
  ChinaJournalError,
  journalInstantIso,
  type JournalContext,
} from "@/server/journal/china-service";
import {
  chinaJournalRoute,
  handleChinaJournal,
} from "@/server/journal/china-http";
import {
  ChinaRequestSecurity,
  opaque,
  sessionCookie,
} from "@/server/auth/china/security";
import { userScopeSchema } from "@/server/data/contracts/shared";
import type {
  JournalRecord,
  JournalRepository,
} from "@/server/data/contracts/journal";
import { PostgresError } from "@/server/data/postgres/errors";
import { journalEntryToFormValues } from "@/features/journal/form-state";
import { chinaJournalFormInput } from "@/features/china-journal/form";
import { chinaStatistics } from "@/server/journal/china-statistics";

describe("China deterministic statistics", () => {
  it.each([7, 30])(
    "builds %s local days and null comparisons for empty data",
    async (days) => {
      const { repo } = fixture();
      const data = await chinaStatistics(
        repo,
        trusted,
        { days },
        new Date("2026-11-22T04:00:00Z"),
      );
      expect(data.daily).toHaveLength(days);
      expect(data.status).toBe("empty");
      expect(data.current.averages.mood).toBeNull();
      expect(data.changes.mood).toBeNull();
      expect(data.daily.at(-1)?.localDate).toBe("2026-11-22");
      expect(repo.listSummaryRecords).toHaveBeenCalledWith(
        trusted.scope,
        days === 7 ? "2026-11-09" : "2026-09-24",
        "2026-11-22",
      );
      expect(repo.get).not.toHaveBeenCalled();
    },
  );
  it("uses per-entry averages, sorted local dates, tags and previous-period differences", async () => {
    const { repo } = fixture();
    vi.mocked(repo.listSummaryRecords).mockResolvedValue([
      { ...record, localDate: "2026-11-22", mood: 8 },
      { ...record, localDate: "2026-11-22", mood: 4 },
      { ...record, localDate: "2026-11-21", mood: 3 },
      { ...record, localDate: "2026-11-15", mood: 2 },
    ]);
    const data = await chinaStatistics(
      repo,
      trusted,
      { days: 7 },
      new Date("2026-11-22T04:00:00Z"),
    );
    expect(data.current.entryCount).toBe(3);
    expect(data.current.averages.mood).toBe(5);
    expect(data.changes.mood).toBe(3);
    expect(data.current.tags).toEqual([{ tag: "study", count: 3 }]);
    expect(data.daily.at(-1)?.mood).toBe(6);
    expect(data.daily.map((d) => d.localDate)).toEqual(
      [...data.daily.map((d) => d.localDate)].sort(),
    );
    expect(data.status).toBe("ready");
  });
  it.each(["2026-03-08T10:00:00Z", "2026-11-01T09:00:00Z"])(
    "keeps calendar windows across DST %s",
    async (date) => {
      const { repo } = fixture();
      const data = await chinaStatistics(
        repo,
        { ...trusted, timeZone: "America/Los_Angeles" },
        { days: 7 },
        new Date(date),
      );
      expect(new Set(data.daily.map((d) => d.localDate)).size).toBe(7);
      expect(data.endDate).toBe(date.slice(0, 10));
    },
  );
  it("single record uses the saved localDate rather than rounding its precise timestamp", async () => {
    const { repo } = fixture();
    vi.mocked(repo.listSummaryRecords).mockResolvedValue([record]);
    const data = await chinaStatistics(
      repo,
      trusted,
      { days: 7 },
      new Date("2026-11-22T04:00:00Z"),
    );
    expect(data.status).toBe("insufficient");
    expect(data.daily.at(-1)?.entryCount).toBe(1);
    expect(record.occurredAt.nanoseconds).toBe(123456789);
  });
  it.each([{ days: 14 }, { days: 7, uid: "other" }, { days: "7" }])(
    "rejects untrusted query fields %j",
    async (input) => {
      const { repo } = fixture();
      await expect(chinaStatistics(repo, trusted, input)).rejects.toThrow();
      expect(repo.listSummaryRecords).not.toHaveBeenCalled();
    },
  );
});

const trusted: JournalContext = {
  scope: userScopeSchema.parse({ appUserId: "fictional-user-a" }),
  timeZone: "Asia/Shanghai",
};
const input = {
  mood: 5,
  stress: 4,
  energy: 6,
  sleepHours: 7.5,
  sleepQuality: 7,
  eventTags: ["study"] as const,
  note: "虚构日记🙂",
  occurredAt: "2026-11-21T16:30:00.123Z",
};
const record: JournalRecord = {
  ...input,
  eventTags: ["study"],
  id: "fictional-entry",
  revision: 1,
  occurredAt: { seconds: 1795278600, nanoseconds: 123456789 },
  localDate: "2026-11-22",
  timeZone: "Asia/Shanghai",
  createdAt: { seconds: 1795278600, nanoseconds: 111000 },
  updatedAt: { seconds: 1795278600, nanoseconds: 222000 },
};
function fixture() {
  const repo: JournalRepository = {
    create: vi.fn(async () => record),
    get: vi.fn(async () => record),
    list: vi.fn(async () => ({
      entries: [record],
      nextCursor: "opaque-v3-cursor",
    })),
    update: vi.fn(async () => ({ ...record, revision: 2 })),
    delete: vi.fn(async () => true),
    listTrendRecords: vi.fn(async () => []),
    listSummaryRecords: vi.fn(async () => []),
  };
  return { repo, service: new ChinaJournalService(repo) };
}
describe("China journal domain wiring", () => {
  it("creates with server-owned timezone and precise local snapshot", async () => {
    const { repo, service } = fixture();
    const result = await service.create(trusted, input);
    expect(repo.create).toHaveBeenCalledWith(
      trusted.scope,
      expect.objectContaining({
        timeZone: "Asia/Shanghai",
        localDate: "2026-11-22",
        occurredAt: {
          seconds: Math.floor(Date.parse(input.occurredAt) / 1000),
          nanoseconds: 123000000,
        },
      }),
    );
    expect(result).not.toHaveProperty("appUserId");
    expect(result.occurredAt).toMatch(/\.123456789Z$/);
    expect(result.createdAt).toMatch(/\.000111000Z$/);
  });
  it.each(["UTC", "America/Los_Angeles", "Pacific/Kiritimati"])(
    "uses account date semantics for %s",
    async (timeZone) => {
      const { repo, service } = fixture();
      await service.create({ ...trusted, timeZone }, input);
      const expected = new Intl.DateTimeFormat("en-CA", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date(input.occurredAt));
      expect(repo.create).toHaveBeenCalledWith(
        trusted.scope,
        expect.objectContaining({ localDate: expected, timeZone }),
      );
    },
  );
  it("ordinary edits do not recompute date or revision; explicit time edits do", async () => {
    const { repo, service } = fixture();
    await service.update(trusted, record.id, { note: "虚构修改" });
    expect(repo.update).toHaveBeenLastCalledWith(trusted.scope, record.id, {
      note: "虚构修改",
    });
    const result = await service.update(trusted, record.id, {
      occurredAt: input.occurredAt,
    });
    expect(repo.update).toHaveBeenLastCalledWith(
      trusted.scope,
      record.id,
      expect.objectContaining({
        localDate: "2026-11-22",
        timeZone: "Asia/Shanghai",
      }),
    );
    expect(result.revision).toBe(2);
  });
  it("passes only validated keyset query to repository without decoding Firestore cursors", async () => {
    const { repo, service } = fixture();
    const result = await service.list(trusted, {
      limit: 2,
      cursor: "opaque-v3-cursor",
    });
    expect(repo.list).toHaveBeenCalledWith(trusted.scope, {
      limit: 2,
      cursor: "opaque-v3-cursor",
    });
    expect(result.nextCursor).toBe("opaque-v3-cursor");
    await expect(
      service.list(trusted, { ownerId: "other", limit: 2 }),
    ).rejects.toThrow();
  });
  it.each([
    { uid: "other" },
    { appUserId: "other" },
    { ownerId: "other" },
    { revision: 999 },
    { mood: 0 },
    { sleepHours: 25 },
    { eventTags: [] },
    { eventTags: ["study", "study"] },
    { occurredAt: "2026-02-30T00:00:00Z" },
    { note: "\u0000" },
    { note: "\ud800" },
    { note: "🙂".repeat(5001) },
  ])(
    "rejects untrusted owner, scores, invalid dates or unsupported text",
    async (override) => {
      const { repo, service } = fixture();
      await expect(
        service.create(trusted, { ...input, ...override }),
      ).rejects.toThrow();
      expect(repo.create).not.toHaveBeenCalled();
    },
  );
  it("accepts exactly 5000 Unicode code points without text normalization", async () => {
    const { repo, service } = fixture();
    const note = "🙂".repeat(5000);
    await service.create(trusted, { ...input, note });
    expect(repo.create).toHaveBeenCalledWith(
      trusted.scope,
      expect.objectContaining({ note }),
    );
  });
  it("missing and other-user resources share NOT_FOUND without extra lookups", async () => {
    const { repo, service } = fixture();
    vi.mocked(repo.get).mockResolvedValue(null);
    vi.mocked(repo.update).mockResolvedValue(null);
    vi.mocked(repo.delete).mockResolvedValue(false);
    for (const operation of [
      () => service.get(trusted, "other"),
      () => service.update(trusted, "other", { note: "fictional" }),
      () => service.delete(trusted, "other"),
    ])
      await expect(operation()).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
  it("serializes pre-epoch fractional instants exactly", () => {
    expect(journalInstantIso({ seconds: -1, nanoseconds: 999999999 })).toBe(
      "1969-12-31T23:59:59.999999999Z",
    );
  });
  it("malformed database rows are a server failure, never exposed as a usable entry", async () => {
    const { repo, service } = fixture();
    vi.mocked(repo.get).mockResolvedValue({ ...record, revision: 0 });
    await expect(service.get(trusted, record.id)).rejects.toMatchObject({
      code: "UNAVAILABLE",
    });
  });
  it("editing text preserves original nanoseconds despite minute-resolution date input", async () => {
    const { service } = fixture(),
      entry = await service.get(trusted, record.id);
    const values = journalEntryToFormValues(entry);
    const result = chinaJournalFormInput(
      { ...values, note: "只修改虚构正文" },
      entry,
    );
    expect(result.success && result.data).not.toHaveProperty("occurredAt");
    const changed = chinaJournalFormInput(
      { ...values, occurredAt: "2026-11-20T12:30" },
      entry,
    );
    expect(changed.success && changed.data).toHaveProperty("occurredAt");
  });
});

function httpFixture() {
  const { repo } = fixture(),
    h = opaque(),
    origin = "https://127.0.0.1:9443";
  let now = 1000;
  const security = new ChinaRequestSecurity(
    origin,
    "fictional-deployment",
    new Uint8Array(32).fill(4),
    () => now,
  );
  const access = vi.fn(async () => trusted);
  const request = (value: unknown = {}, headers: Record<string, string> = {}) =>
    new Request(origin + "/api/cn/journal/list", {
      method: "POST",
      headers: {
        Origin: origin,
        Cookie: `${sessionCookie}=${h}`,
        "x-mindtrace-csrf": security.csrf(h, "session"),
        "Content-Type": "application/json",
        ...headers,
      },
      body: JSON.stringify(value),
    });
  return {
    repository: repo,
    repo,
    security,
    access,
    request,
    advance: () => {
      now += 601;
    },
  };
}
describe("China journal HTTP isolation", () => {
  it("statistics uses trusted scope and hides database errors", async () => {
    const f = httpFixture();
    expect(
      (await handleChinaJournal(f.request({ days: 7 }), "statistics", f))
        .status,
    ).toBe(200);
    expect(f.repo.listSummaryRecords).toHaveBeenCalledWith(
      trusted.scope,
      expect.any(String),
      expect.any(String),
    );
    vi.mocked(f.repo.listSummaryRecords).mockRejectedValue(
      new Error("PRIVATE_DATABASE_ERROR"),
    );
    const response = await handleChinaJournal(
      f.request({ days: 7 }),
      "statistics",
      f,
    );
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("PRIVATE_DATABASE_ERROR");
  });
  it.each(["UNAUTHENTICATED", "CONSENT_REQUIRED"] as const)(
    "statistics denies %s before storage",
    async (code) => {
      const f = httpFixture();
      f.access.mockRejectedValue(new ChinaJournalError(code));
      expect(
        (await handleChinaJournal(f.request({ days: 7 }), "statistics", f))
          .status,
      ).toBe(code === "UNAUTHENTICATED" ? 401 : 403);
      expect(f.repo.listSummaryRecords).not.toHaveBeenCalled();
    },
  );
  it("default deployment is closed before any authentication/database activity", async () => {
    expect(
      (await chinaJournalRoute(new Request("https://localhost"), "list"))
        .status,
    ).toBe(404);
  });
  it("uses session scope, never requires AI consent, and returns no-store white-list output", async () => {
    const f = httpFixture();
    const r = await handleChinaJournal(f.request({ limit: 2 }), "list", f);
    expect(r.status).toBe(200);
    expect(f.repo.list).toHaveBeenCalledWith(trusted.scope, { limit: 2 });
    expect(r.headers.get("Cache-Control")).toContain("no-store");
    expect(await r.text()).not.toContain("fictional-user-a");
  });
  it("preserves the existing entry response envelope and supports escaped surrogate pairs", async () => {
    const f = httpFixture();
    const template = f.request();
    const body = JSON.stringify({
      ...input,
      note: "🙂".repeat(5000),
    }).replaceAll("🙂", "\\ud83d\\ude42");
    const request = new Request(template.url, {
      method: "POST",
      headers: template.headers,
      body,
    });
    const result = await handleChinaJournal(request, "create", f);
    expect(result.status).toBe(201);
    expect((await result.json()).data.entry.id).toBe(record.id);
    expect(f.repo.create).toHaveBeenCalledWith(
      trusted.scope,
      expect.objectContaining({ note: "🙂".repeat(5000) }),
    );
  });
  it.each<Record<string, string>>([
    { Origin: "https://attacker.invalid" },
    { "x-mindtrace-csrf": "bad" },
    { Cookie: "__session=fake-firebase" },
  ])(
    "rejects Origin, CSRF and foreign cookie before business access %j",
    async (headers) => {
      const f = httpFixture();
      expect(
        (await handleChinaJournal(f.request({}, headers), "list", f)).status,
      ).toBe(400);
      expect(f.access).not.toHaveBeenCalled();
      expect(f.repo.list).not.toHaveBeenCalled();
    },
  );
  it("rejects expired CSRF", async () => {
    const f = httpFixture(),
      r = f.request();
    f.advance();
    expect((await handleChinaJournal(r, "list", f)).status).toBe(400);
  });
  it.each(["UNAUTHENTICATED", "CONSENT_REQUIRED"] as const)(
    "rejects %s before repository access",
    async (code) => {
      const f = httpFixture();
      f.access.mockRejectedValue(new ChinaJournalError(code));
      const result = await handleChinaJournal(f.request(), "list", f);
      expect(result.status).toBe(code === "UNAUTHENTICATED" ? 401 : 403);
      expect(f.repo.list).not.toHaveBeenCalled();
    },
  );
  it("returns indistinguishable missing-owner 404 for all resource operations", async () => {
    for (const action of ["get", "update", "delete"]) {
      const f = httpFixture();
      vi.mocked(f.repo.get).mockResolvedValue(null);
      vi.mocked(f.repo.update).mockResolvedValue(null);
      vi.mocked(f.repo.delete).mockResolvedValue(false);
      const r = await handleChinaJournal(
        f.request({
          entryId: "unknown",
          ...(action === "update" ? { input: { note: "fictional" } } : {}),
        }),
        action,
        f,
      );
      expect(r.status).toBe(404);
      expect(await r.json()).toEqual({ error: { code: "NOT_FOUND" } });
    }
  });
  it("database/network errors fail closed without internals or alternate-store calls", async () => {
    const f = httpFixture();
    vi.mocked(f.repo.list).mockRejectedValue(
      new Error("password=PRIVATE SQL path user@example.invalid"),
    );
    const r = await handleChinaJournal(f.request(), "list", f);
    expect(r.status).toBe(503);
    expect(await r.text()).toBe('{"error":{"code":"UNAVAILABLE"}}');
  });
  it("accepts a full emoji note but refuses oversized bodies and unknown owner fields", async () => {
    const f = httpFixture();
    expect(
      (
        await handleChinaJournal(
          f.request({ ...input, note: "🙂".repeat(5000) }),
          "create",
          f,
        )
      ).status,
    ).toBe(201);
    expect(
      (
        await handleChinaJournal(
          f.request({ ...input, note: "x".repeat(70000) }),
          "create",
          f,
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await handleChinaJournal(
          f.request({ entryId: "id", uid: "other" }),
          "get",
          f,
        )
      ).status,
    ).toBe(400);
    vi.mocked(f.repo.list).mockRejectedValue(new PostgresError("connection"));
    expect((await handleChinaJournal(f.request(), "list", f)).status).toBe(503);
    vi.mocked(f.repo.list).mockRejectedValue(new PostgresError("permission"));
    const frozen = await handleChinaJournal(f.request(), "list", f);
    expect(frozen.status).toBe(401);
    expect(await frozen.json()).toEqual({ error: { code: "UNAUTHENTICATED" } });
  });
  it("China files never import the legacy Firebase journal or AI paths", () => {
    for (const path of [
      "src/server/journal/china-service.ts",
      "src/server/journal/china-http.ts",
      "src/features/china-journal/panel.tsx",
    ]) {
      const source = readFileSync(path, "utf8");
      expect(source).not.toMatch(
        /firebase-admin|server\/repositories|services\/journal-service|api\/v1|console\./,
      );
    }
  });
});
