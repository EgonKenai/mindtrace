import { readFileSync } from "node:fs";
import { describe, expect, expectTypeOf, it } from "vitest";

import type { JournalEntry } from "@/features/journal/model";
import {
  aiProcessingConsentSchema,
  consentSubmissionSchema,
} from "@/lib/validation/consent";
import {
  createJournalEntryInputSchema,
  getLocalDateForTimeZone,
  updateJournalEntryInputSchema,
} from "@/lib/validation/journal";
import {
  CONSENT_VERSIONS,
  CURRENT_AI_PROCESSING_CONSENT_ID,
  CURRENT_PRODUCT_CONSENT_ID,
} from "@/server/consent/constants";
import {
  accountDataSchema,
  accountDefaultsSchema,
  evaluateConsentAccess,
  type AccountAccessSnapshot,
  type AccountDefaults,
} from "@/server/data/contracts/account";
import {
  chinaAppUserIdFromUuid,
  cloudBaseIdentitySchema,
  externalIdentitySchema,
  identityKey,
  identityMappingSchema,
  legacyFirebaseAppUserId,
  matchesIdentity,
  type CloudBaseIdentity,
  type ExternalIdentity,
  type FirebaseIdentity,
  type IdentityMapping,
  type IdentityRepository,
} from "@/server/data/contracts/identity";
import {
  createJournalRecordSchema,
  journalCursorSchema,
  journalListQuerySchema,
  journalRecordSchema,
  JOURNAL_SORT_ORDER,
  updateJournalRecordSchema,
  validateCursorScope,
  type JournalApiEntry,
  type JournalCursor,
  type JournalRecord,
  type JournalRepository,
} from "@/server/data/contracts/journal";
import {
  appUserIdSchema,
  assertRowOwner,
  compareInstants,
  DataContractError,
  localDateSchema,
  preciseInstantSchema,
  timeZoneSchema,
  userScopeSchema,
  type AppUserId,
  type UserScope,
} from "@/server/data/contracts/shared";

const instant = { seconds: 1782259200, nanoseconds: 123456789 };
const defaults: AccountDefaults = {
  locale: "zh-CN",
  timeZone: "Asia/Shanghai",
};
const identity: FirebaseIdentity = {
  provider: "firebase",
  issuer: "fictional-firebase-project",
  subject: "fictional-user-a",
};
const scopeA = userScopeSchema.parse({ appUserId: "fictional-user-a" });
const scopeB = userScopeSchema.parse({ appUserId: "fictional-user-b" });
const draft = {
  mood: 5,
  stress: 4,
  energy: 6,
  sleepHours: 6.5,
  sleepQuality: 7,
  eventTags: ["study", "sleep"],
  note: "Fictional journal fixture only.",
  occurredAt: instant,
  localDate: "2026-06-24",
  timeZone: "Asia/Shanghai",
};
function entry(
  id = "fictional-entry",
  overrides: Partial<JournalRecord> = {},
): JournalRecord {
  return journalRecordSchema.parse({
    ...draft,
    id,
    createdAt: instant,
    updatedAt: instant,
    revision: 1,
    ...overrides,
  });
}
function accessSnapshot(): AccountAccessSnapshot {
  return {
    account: accountDataSchema.parse({
      ...defaults,
      status: "active",
      adultConfirmedAt: instant,
    }),
    productConsent: {
      consentId: CURRENT_PRODUCT_CONSENT_ID,
      locale: "zh-CN",
      acceptedAt: instant,
      privacyAccepted: true,
      privacyVersion: CONSENT_VERSIONS.privacy,
      productBoundaryAccepted: true,
      productBoundaryVersion: CONSENT_VERSIONS.productBoundary,
    },
    aiConsent: {
      consentId: CURRENT_AI_PROCESSING_CONSENT_ID,
      accepted: true,
      aiProcessingVersion: CONSENT_VERSIONS.aiProcessing,
      decidedAt: instant,
      locale: "zh-CN",
    },
  };
}

// Illustrative memory fixture, not an auth verifier, SQL adapter or proof of DB atomicity.
class MemoryIdentities implements IdentityRepository {
  private readonly mappings = new Map<string, IdentityMapping>();
  private readonly owners = new Map<AppUserId, string>();
  private nextId = 1;
  async resolve(value: ExternalIdentity) {
    return this.mappings.get(identityKey(value)) ?? null;
  }
  private register(
    value: ExternalIdentity,
    id: AppUserId,
    initial: AccountDefaults,
  ) {
    accountDefaultsSchema.parse(initial);
    const key = identityKey(value);
    const existing = this.mappings.get(key);
    if (existing) return existing;
    if (this.owners.has(id)) throw new DataContractError("IDENTITY_CONFLICT");
    const mapping = identityMappingSchema.parse({
      identity: value,
      appUserId: id,
      createdAt: instant,
    });
    this.mappings.set(key, mapping);
    this.owners.set(id, key);
    return mapping;
  }
  async registerLegacyFirebase(
    value: FirebaseIdentity,
    initial: AccountDefaults,
  ) {
    return this.register(value, legacyFirebaseAppUserId(value), initial);
  }
  async provisionChina(value: CloudBaseIdentity, initial: AccountDefaults) {
    const parsed = cloudBaseIdentitySchema.parse(value);
    const existing = await this.resolve(parsed);
    if (existing) return existing;
    const uuid = `00000000-0000-4000-8000-${String(this.nextId++).padStart(12, "0")}`;
    return this.register(parsed, chinaAppUserIdFromUuid(uuid), initial);
  }
}

function memoryJournal() {
  const rows = new Map<string, JournalRecord>();
  const key = (scope: UserScope, id: string) =>
    JSON.stringify([scope.appUserId, id]);
  const repository = {
    async get(scope, id) {
      return rows.get(key(scope, id)) ?? null;
    },
    async update(scope, id, input) {
      const previous = rows.get(key(scope, id));
      if (!previous) return null;
      const updated = journalRecordSchema.parse({
        ...previous,
        ...updateJournalRecordSchema.parse(input),
        revision: previous.revision + 1,
      });
      rows.set(key(scope, id), updated);
      return updated;
    },
    async delete(scope, id) {
      return rows.delete(key(scope, id));
    },
  } satisfies Pick<JournalRepository, "get" | "update" | "delete">;
  return {
    repository,
    seed(scope: UserScope, value: JournalRecord) {
      rows.set(key(scope, value.id), value);
    },
  };
}

describe("provider-neutral identity contracts", () => {
  it("preserves an authorized legacy Firebase UID without rewriting storage paths", () => {
    expect(legacyFirebaseAppUserId(identity)).toBe(identity.subject);
    expect(
      legacyFirebaseAppUserId({ ...identity, subject: " CaseSensitive-UID " }),
    ).toBe(" CaseSensitive-UID ");
  });
  it("reserves server-generated cn UUID identifiers without accepting arbitrary UIDs", () => {
    expect(chinaAppUserIdFromUuid("ABCDEFAB-0000-4000-8000-000000000001")).toBe(
      "cn_abcdefab-0000-4000-8000-000000000001",
    );
    expect(() => chinaAppUserIdFromUuid(identity.subject)).toThrow();
    expect(() =>
      chinaAppUserIdFromUuid("00000000-0000-1000-8000-000000000001"),
    ).toThrow();
  });
  it.each(["", "x".repeat(129)])(
    "rejects invalid application identifiers",
    (value) => {
      expect(appUserIdSchema.safeParse(value).success).toBe(false);
    },
  );
  it("uses the full namespace and does not collide on delimiter characters", () => {
    const values: ExternalIdentity[] = [
      identity,
      { ...identity, provider: "cloudbase" },
      { ...identity, issuer: "other-project" },
      { ...identity, issuer: "a:b", subject: "c" },
      { ...identity, issuer: "a", subject: "b:c" },
    ];
    expect(new Set(values.map(identityKey)).size).toBe(values.length);
  });
  it.each(["email", "uid", "appUserId", "ownerId"])(
    "does not accept client identity-link field %s",
    (field) => {
      expect(
        externalIdentitySchema.safeParse({
          ...identity,
          [field]: "fictional@example.invalid",
        }).success,
      ).toBe(false);
    },
  );
  it("resolves only the complete verified identity tuple, never a matching bare subject", async () => {
    const repository = new MemoryIdentities();
    const mapping = await repository.registerLegacyFirebase(identity, defaults);
    expect(await repository.resolve(identity)).toEqual(mapping);
    expect(
      await repository.resolve({ ...identity, provider: "cloudbase" }),
    ).toBeNull();
    expect(
      await repository.resolve({ ...identity, issuer: "other-project" }),
    ).toBeNull();
    expect(
      matchesIdentity({ ...identity, issuer: "other-project" }, mapping),
    ).toBe(false);
  });
  it("registers the same identity idempotently and rejects UID collisions instead of merging", async () => {
    const repository = new MemoryIdentities();
    const first = await repository.registerLegacyFirebase(identity, defaults);
    expect(await repository.registerLegacyFirebase(identity, defaults)).toEqual(
      first,
    );
    await expect(
      repository.registerLegacyFirebase(
        { ...identity, issuer: "other-project" },
        defaults,
      ),
    ).rejects.toThrow("IDENTITY_CONFLICT");
  });
  it("keeps a China identity separate even if its subject equals a Firebase UID", async () => {
    const repository = new MemoryIdentities();
    const legacy = await repository.registerLegacyFirebase(identity, defaults);
    const china = await repository.provisionChina(
      { ...identity, provider: "cloudbase" },
      defaults,
    );
    expect(china.appUserId).toMatch(/^cn_/);
    expect(china.appUserId).not.toBe(legacy.appUserId);
    expect(
      await repository.provisionChina(
        { ...identity, provider: "cloudbase" },
        defaults,
      ),
    ).toEqual(china);
  });
});

describe("user isolation and existing journal validation", () => {
  it("keeps the public response type identical to the current API model", () => {
    expectTypeOf<JournalApiEntry>().toEqualTypeOf<JournalEntry>();
    expectTypeOf<JournalRecord["occurredAt"]>().not.toEqualTypeOf<Date>();
  });
  it("rejects extra owner claims and produces the same not-found error for owner mismatch", () => {
    expect(
      userScopeSchema.safeParse({ ...scopeA, uid: scopeB.appUserId }).success,
    ).toBe(false);
    expect(() => assertRowOwner(scopeA, scopeB.appUserId)).toThrow("NOT_FOUND");
    expect(() => assertRowOwner(scopeA, scopeA.appUserId)).not.toThrow();
  });
  it("uses scoped keys for reads, edits and deletes with identical entry IDs", async () => {
    const { repository, seed } = memoryJournal();
    seed(scopeB, entry());
    expect(await repository.get(scopeA, "fictional-entry")).toBeNull();
    expect(
      await repository.update(scopeA, "fictional-entry", { mood: 8 }),
    ).toBeNull();
    expect(await repository.delete(scopeA, "fictional-entry")).toBe(false);
    expect(await repository.get(scopeB, "fictional-entry")).not.toBeNull();
    expect(await repository.get(scopeA, "missing-entry")).toBeNull();
    seed(scopeA, entry());
    expect(
      (await repository.update(scopeA, "fictional-entry", { mood: 8 }))
        ?.revision,
    ).toBe(2);
    expect(
      (await repository.update(scopeA, "fictional-entry", { stress: 3 }))
        ?.revision,
    ).toBe(3);
    expect((await repository.get(scopeB, "fictional-entry"))?.revision).toBe(1);
    expect(await repository.delete(scopeA, "fictional-entry")).toBe(true);
  });
  for (const field of ["mood", "stress", "energy", "sleepQuality"] as const) {
    it.each([1, 10])(`accepts ${field} numeric boundary %s`, (value) => {
      expect(
        createJournalRecordSchema.safeParse({ ...draft, [field]: value })
          .success,
      ).toBe(true);
    });
    it.each([0, 11, 5.5])(`rejects ${field} invalid score %s`, (value) => {
      expect(
        createJournalRecordSchema.safeParse({ ...draft, [field]: value })
          .success,
      ).toBe(false);
    });
  }
  it.each([0, 24, 6.5, 6.123456])(
    "preserves decimal sleep hours %s without a new scale",
    (value) => {
      expect(
        createJournalRecordSchema.parse({ ...draft, sleepHours: value })
          .sleepHours,
      ).toBe(value);
    },
  );
  it.each([-0.1, 24.1, NaN, Infinity])(
    "rejects invalid sleep hours %s",
    (value) => {
      expect(
        createJournalRecordSchema.safeParse({ ...draft, sleepHours: value })
          .success,
      ).toBe(false);
    },
  );
  it.each([
    { eventTags: [] },
    { eventTags: ["unknown"] },
    { eventTags: ["sleep", "sleep"] },
    { eventTags: ["work", "study", "sleep", "family", "finance", "travel"] },
  ])("preserves controlled unique tag rules: %j", ({ eventTags }) => {
    expect(
      createJournalRecordSchema.safeParse({ ...draft, eventTags }).success,
    ).toBe(false);
  });
  it("counts Unicode code points, not UTF-16 units, without trimming the note", () => {
    const note = "\u{1f600}".repeat(5000);
    expect(createJournalRecordSchema.parse({ ...draft, note }).note).toBe(note);
    expect(
      createJournalRecordSchema.safeParse({ ...draft, note: note + "x" })
        .success,
    ).toBe(false);
    expect(createJournalRecordSchema.parse({ ...draft, note: "  " }).note).toBe(
      "  ",
    );
  });
  it.each([
    "uid",
    "ownerId",
    "createdAt",
    "updatedAt",
    "revision",
    "expectedRevision",
  ])("rejects client managed field %s", (field) => {
    const client = {
      mood: draft.mood,
      stress: draft.stress,
      energy: draft.energy,
      sleepHours: draft.sleepHours,
      sleepQuality: draft.sleepQuality,
      eventTags: draft.eventTags,
      note: draft.note,
      occurredAt: "2026-06-24T00:00:00.000Z",
    };
    expect(
      createJournalEntryInputSchema.safeParse({ ...client, [field]: 1 })
        .success,
    ).toBe(false);
    expect(
      updateJournalEntryInputSchema.safeParse({ mood: 6, [field]: 1 }).success,
    ).toBe(false);
    expect(
      updateJournalRecordSchema.safeParse({ mood: 6, [field]: 1 }).success,
    ).toBe(false);
  });
  it("rejects empty edits and standalone snapshot changes but allows an atomic date snapshot", () => {
    expect(updateJournalRecordSchema.safeParse({}).success).toBe(false);
    expect(
      updateJournalRecordSchema.safeParse({ localDate: "2026-06-25" }).success,
    ).toBe(false);
    expect(
      updateJournalRecordSchema.safeParse({ occurredAt: instant }).success,
    ).toBe(false);
    expect(
      updateJournalRecordSchema.safeParse({
        occurredAt: instant,
        localDate: "2026-06-24",
        timeZone: "Asia/Shanghai",
      }).success,
    ).toBe(true);
  });
});

describe("basic consent and optional AI boundaries", () => {
  it("allows old account records without optional timestamps and never adds email", () => {
    expect(
      accountDataSchema.safeParse({ ...defaults, status: "active" }).success,
    ).toBe(true);
    expect(
      accountDataSchema.safeParse({
        ...defaults,
        status: "active",
        email: "fictional@example.invalid",
      }).success,
    ).toBe(false);
  });
  it("requires adult confirmation plus both current product and privacy decisions", () => {
    const snapshot = accessSnapshot();
    expect(evaluateConsentAccess(snapshot)).toEqual({
      hasProductAccess: true,
      hasAiAccess: true,
    });
    const withoutAdult = { ...snapshot.account!, adultConfirmedAt: undefined };
    expect(
      evaluateConsentAccess({ ...snapshot, account: withoutAdult })
        .hasProductAccess,
    ).toBe(false);
    expect(
      evaluateConsentAccess({ ...snapshot, account: null }).hasProductAccess,
    ).toBe(false);
    expect(
      evaluateConsentAccess({ ...snapshot, productConsent: null })
        .hasProductAccess,
    ).toBe(false);
    expect(
      evaluateConsentAccess({
        ...snapshot,
        account: { ...snapshot.account!, status: "deletion_requested" },
      }).hasAiAccess,
    ).toBe(false);
  });
  it.each(["privacyVersion", "productBoundaryVersion", "consentId"] as const)(
    "rejects a stale product decision field %s",
    (field) => {
      const snapshot = accessSnapshot();
      expect(
        evaluateConsentAccess({
          ...snapshot,
          productConsent: {
            ...snapshot.productConsent!,
            [field]: "old-version",
          },
        }).hasProductAccess,
      ).toBe(false);
    },
  );
  it.each(["privacyAccepted", "productBoundaryAccepted"] as const)(
    "requires %s",
    (field) => {
      const snapshot = accessSnapshot();
      expect(
        evaluateConsentAccess({
          ...snapshot,
          productConsent: { ...snapshot.productConsent!, [field]: false },
        }).hasProductAccess,
      ).toBe(false);
    },
  );
  it("keeps journal access when AI consent is absent, rejected or outdated", () => {
    const snapshot = accessSnapshot();
    for (const aiConsent of [
      null,
      { ...snapshot.aiConsent!, accepted: false },
      { ...snapshot.aiConsent!, aiProcessingVersion: "old-version" },
      { ...snapshot.aiConsent!, consentId: "other-id" },
    ]) {
      expect(evaluateConsentAccess({ ...snapshot, aiConsent })).toEqual({
        hasProductAccess: true,
        hasAiAccess: false,
      });
    }
  });
  it("uses existing bilingual submission schemas with explicitly optional AI acceptance", () => {
    for (const locale of ["zh-CN", "en"] as const) {
      const input = {
        adultConfirmed: true,
        privacyAccepted: true,
        productBoundaryAccepted: true,
        aiProcessingAccepted: false,
        locale,
        timeZone: "Asia/Shanghai",
      };
      expect(consentSubmissionSchema.safeParse(input).success).toBe(true);
      expect(
        consentSubmissionSchema.safeParse({ ...input, adultConfirmed: false })
          .success,
      ).toBe(false);
      expect(
        aiProcessingConsentSchema.parse({ accepted: false, locale }).accepted,
      ).toBe(false);
    }
  });
});

describe("calendar, precision and stable pagination contracts", () => {
  it.each([
    "2026-02-29",
    "2026-04-31",
    "2026-13-01",
    "0000-01-01",
    "2026-6-01",
  ])("rejects invalid calendar date %s", (value) => {
    expect(localDateSchema.safeParse(value).success).toBe(false);
  });
  it("accepts leap dates and preserves saved local dates across later timezone changes", () => {
    expect(localDateSchema.parse("2024-02-29")).toBe("2024-02-29");
    const saved = entry("fictional-midnight", {
      localDate: "2026-06-25",
      timeZone: "Asia/Shanghai",
    });
    expect(
      updateJournalRecordSchema.parse({ note: "Fictional edit." }),
    ).not.toHaveProperty("localDate");
    expect(saved.localDate).toBe("2026-06-25");
    const date = new Date("2026-06-24T16:30:00.000Z");
    expect(getLocalDateForTimeZone(date, "Asia/Shanghai")).toBe("2026-06-25");
    expect(getLocalDateForTimeZone(date, "America/Los_Angeles")).toBe(
      "2026-06-24",
    );
    expect(timeZoneSchema.safeParse("Not/A_Zone").success).toBe(false);
  });
  it.each([
    "2026-03-08T06:59:59Z",
    "2026-03-08T07:00:00Z",
    "2026-11-01T05:59:59Z",
    "2026-11-01T06:00:00Z",
  ])("keeps DST transition date boundaries: %s", (value) => {
    expect(getLocalDateForTimeZone(new Date(value), "America/New_York")).toBe(
      value.slice(0, 10),
    );
  });
  it("preserves nanoseconds rather than truncating SQL migration sorting keys", () => {
    expect(preciseInstantSchema.parse(instant)).toEqual(instant);
    expect(
      compareInstants(
        { ...instant, nanoseconds: 1 },
        { ...instant, nanoseconds: 2 },
      ),
    ).toBe(-1);
    expect(
      compareInstants(
        { seconds: -1, nanoseconds: 999999999 },
        { seconds: 0, nanoseconds: 0 },
      ),
    ).toBe(-1);
  });
  it.each([
    { ...instant, nanoseconds: -1 },
    { ...instant, nanoseconds: 1000000000 },
    { ...instant, seconds: 0.5 },
    { ...instant, nanoseconds: 0.5 },
    { seconds: 253402300800, nanoseconds: 0 },
  ])("rejects an invalid precise timestamp %j", (value) => {
    expect(preciseInstantSchema.safeParse(value).success).toBe(false);
  });
  it("keeps page defaults, limits and the complete stable ordering", () => {
    expect(journalListQuerySchema.parse({}).limit).toBe(20);
    expect(journalListQuerySchema.parse({ limit: "50" }).limit).toBe(50);
    expect(journalListQuerySchema.safeParse({ limit: 51 }).success).toBe(false);
    expect(
      journalListQuerySchema.safeParse({ uid: scopeB.appUserId }).success,
    ).toBe(false);
    expect(
      journalListQuerySchema.safeParse({ cursor: "x".repeat(2049) }).success,
    ).toBe(false);
    expect(JOURNAL_SORT_ORDER).toEqual([
      "occurredAt:desc",
      "createdAt:desc",
      "id:desc",
    ]);
  });
  const cursor: JournalCursor = {
    version: 3,
    backend: "postgres",
    ownerScope: "a".repeat(32),
    entryId: "fictional-entry",
    occurredAt: instant,
    createdAt: instant,
  };
  const expected = { backend: "postgres" as const, ownerScope: "a".repeat(32) };
  it("retains all tie-breaker keys in a strict owner/backend-bound cursor", () => {
    expect(validateCursorScope(cursor, expected)).toEqual(cursor);
    expect(
      journalCursorSchema.safeParse({ ...cursor, note: "synthetic-only" })
        .success,
    ).toBe(false);
  });
  it.each([
    { ...cursor, ownerScope: "b".repeat(32) },
    { ...cursor, backend: "firestore" },
    { ...cursor, version: 2 },
    { ...cursor, createdAt: null },
    "synthetic-bad-cursor",
  ])(
    "rejects invalid or cross-scope cursors without leaking payloads",
    (value) => {
      expect(() => validateCursorScope(value, expected)).toThrow(
        "INVALID_CURSOR",
      );
    },
  );
  it("uses created time and then ID to break occurredAt ties without discarding records", () => {
    const rows = [
      entry("a"),
      entry("c"),
      entry("b", {
        createdAt: { ...instant, nanoseconds: instant.nanoseconds + 1 },
      }),
    ];
    const ordered = rows.sort(
      (a, b) =>
        compareInstants(b.occurredAt, a.occurredAt) ||
        compareInstants(b.createdAt, a.createdAt) ||
        (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
    );
    expect(ordered.map((row) => row.id)).toEqual(["b", "c", "a"]);
    const page1 = ordered.slice(0, 2);
    const page2 = ordered.slice(2, 4);
    expect([...page1, ...page2]).toHaveLength(3);
  });
  it("does not import a database SDK or raw environment in the new contracts", () => {
    for (const name of ["shared", "identity", "account", "journal"]) {
      const source = readFileSync(
        `src/server/data/contracts/${name}.ts`,
        "utf8",
      );
      expect(source).not.toMatch(
        /from\s+["'](?:firebase|@google-cloud|pg["']|postgres["'])/,
      );
      expect(source).not.toContain("process.env");
    }
  });
});
