import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  CONSENT_VERSIONS,
  CURRENT_AI_PROCESSING_CONSENT_ID,
  CURRENT_PRODUCT_CONSENT_ID,
} from "@/server/consent/constants";
import { evaluateConsentAccess } from "@/server/data/contracts/account";
import { type ExternalIdentity } from "@/server/data/contracts/identity";
import { userScopeSchema } from "@/server/data/contracts/shared";
import { PostgresAccountRepository } from "@/server/data/postgres/account-repository";
import { PostgresIdentityRepository } from "@/server/data/postgres/identity-repository";
import { validatePostgresConfig } from "@/server/data/postgres/config";
import {
  PostgresPool,
  type DatabaseResult,
  type DatabaseRow,
  type DriverPool,
} from "@/server/data/postgres/connection";

const scope = userScopeSchema.parse({ appUserId: "fictional-a" });
const defaults = { locale: "zh-CN" as const, timeZone: "Asia/Shanghai" };
const identity = {
  provider: "firebase" as const,
  issuer: "fictional-project",
  subject: "fictional-a",
};
const consent = {
  adultConfirmed: true as const,
  privacyAccepted: true as const,
  productBoundaryAccepted: true as const,
  aiProcessingAccepted: false,
  ...defaults,
};

it("keeps real repository tests gated, isolated and without retries", () => {
  const source = readFileSync(
    "tests/postgres/repositories.integration.test.ts",
    "utf8",
  );
  expect(source.indexOf("MINDTRACE_PG_TEST_AUTHORIZATION")).toBeLessThan(
    source.indexOf("new Pool("),
  );
  for (const marker of [
    "LOCAL_ONLY",
    "127.0.0.1",
    "55432",
    "mindtrace_schema_test",
    "mindtrace_local_app_test",
    "mindtrace_local_identity_test",
    "same-identity",
    "23505",
  ])
    expect(source).toContain(marker);
  expect(source).not.toMatch(/\.skip\(|dotenv|pgpass|firebase-admin/);
  const config = readFileSync("vitest.postgres-repositories.config.ts", "utf8");
  expect(config).toMatch(/retry:\s*0/);
  expect(config).toContain('reporters: ["default"]');
});
function mappingRow(
  value: ExternalIdentity = identity,
  id = "fictional-a",
): DatabaseRow {
  return {
    app_user_id: id,
    ...value,
    created_at_seconds: "1782259200",
    created_at_nanoseconds: 123456789,
  };
}
function accountRow(overrides: DatabaseRow = {}): DatabaseRow {
  return {
    app_user_id: scope.appUserId,
    locale: "zh-CN",
    time_zone: "Asia/Shanghai",
    status: "active",
    display_name: null,
    safety_region: null,
    adult_confirmed_at_seconds: null,
    adult_confirmed_at_nanoseconds: null,
    created_at_seconds: "1782259200",
    created_at_nanoseconds: 123456789,
    updated_at_seconds: "1782259201",
    updated_at_nanoseconds: 987654321,
    ...overrides,
  };
}
type Step =
  | DatabaseRow[]
  | { error: unknown }
  | ((sql: string, values: unknown[]) => DatabaseRow[]);
function fixture(
  role: "application" | "identity",
  plans: Step[][],
  commitError?: unknown,
) {
  const calls: { client: number; sql: string; values: unknown[] }[] = [];
  const releases = vi.fn();
  const logger = vi.fn();
  let next = 0;
  const driver: DriverPool = {
    async connect() {
      const number = next++;
      const steps = [...(plans[number] ?? [])];
      return {
        async query(
          sql: string,
          values: unknown[] = [],
        ): Promise<DatabaseResult> {
          calls.push({ client: number, sql, values });
          if (sql.includes("AS allowed"))
            return { rows: [{ allowed: true }], rowCount: 1 };
          if (sql === "COMMIT" && commitError) throw commitError;
          if (
            ["BEGIN", "COMMIT", "ROLLBACK"].includes(sql) ||
            sql.includes("set_local_user")
          )
            return { rows: [], rowCount: 0 };
          if (!steps.length) throw new Error("UNEXPECTED_OFFLINE_SQL");
          const step = steps.shift()!;
          if (!Array.isArray(step) && typeof step !== "function")
            throw step.error;
          const rows = typeof step === "function" ? step(sql, values) : step;
          return { rows, rowCount: rows.length };
        },
        release(destroy?: boolean) {
          releases(number, destroy);
        },
      };
    },
    end: vi.fn(async () => {}),
  };
  const pool = new PostgresPool(
    validatePostgresConfig({
      role,
      host: "127.0.0.1",
      port: 55432,
      database: "mindtrace_schema_test",
      user: "fictional-login",
      password: "synthetic-private",
      tls: false,
    }),
    driver,
    logger,
  );
  return {
    pool,
    calls,
    releases,
    logger,
    connections: () => next,
    business: () =>
      calls.filter(
        (call) =>
          !call.sql.includes("AS allowed") &&
          !call.sql.includes("set_local_user") &&
          !["BEGIN", "COMMIT", "ROLLBACK"].includes(call.sql),
      ),
  };
}

describe("PostgreSQL identity adapter offline contract", () => {
  it("resolves only the complete exact identity tuple", async () => {
    const f = fixture("identity", [[[mappingRow()]]]);
    const repo = new PostgresIdentityRepository(f.pool);
    const mapped = await repo.resolve(identity);
    expect(mapped?.appUserId).toBe("fictional-a");
    expect(mapped?.createdAt.nanoseconds).toBe(123456789);
    expect(f.business()[0].values).toEqual([
      identity.provider,
      identity.issuer,
      identity.subject,
    ]);
    expect(f.business()[0].sql).toContain(
      "provider=$1 AND issuer=$2 AND subject=$3",
    );
    expect(f.calls.some((call) => call.sql.includes("set_local_user"))).toBe(
      false,
    );
  });
  it("returns null for an unmapped identity", async () => {
    const f = fixture("identity", [[[]]]);
    expect(
      await new PostgresIdentityRepository(f.pool).resolve(identity),
    ).toBeNull();
  });
  it("preserves Firebase UID and atomically inserts account plus identity", async () => {
    const f = fixture("identity", [[[], [], [mappingRow()]]]);
    await new PostgresIdentityRepository(f.pool).registerLegacyFirebase(
      identity,
      defaults,
    );
    expect(f.business()[1].values).toEqual([
      identity.subject,
      "zh-CN",
      "Asia/Shanghai",
    ]);
    expect(f.business()[1].sql).not.toMatch(/RETURNING|ON CONFLICT/);
    expect(f.business()[2].values).toEqual([
      identity.subject,
      identity.provider,
      identity.issuer,
      identity.subject,
    ]);
    expect(f.connections()).toBe(1);
    expect(f.calls.at(-1)?.sql).toBe("COMMIT");
  });
  it("idempotently returns an existing mapping without changing account preferences", async () => {
    const f = fixture("identity", [[[mappingRow()]]]);
    await new PostgresIdentityRepository(f.pool).registerLegacyFirebase(
      identity,
      { locale: "en", timeZone: "UTC" },
    );
    expect(f.business()).toHaveLength(1);
  });
  it("generates cn_UUID server-side without using external subject as owner", async () => {
    const external = {
      provider: "cloudbase" as const,
      issuer: "fictional-environment",
      subject: "opaque-subject",
    };
    let generated: unknown;
    const f = fixture("identity", [
      [
        [],
        (_sql, values) => {
          generated = values[0];
          return [];
        },
        (_sql, values) => [mappingRow(external, String(values[0]))],
      ],
    ]);
    const result = await new PostgresIdentityRepository(f.pool).provisionChina(
      external,
      defaults,
    );
    expect(generated).toMatch(
      /^cn_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(result.appUserId).toBe(generated);
    expect(result.appUserId).not.toBe(external.subject);
  });
  it.each(["account", "identity"])(
    "recovers a concurrent %s unique conflict only after rollback",
    async (location) => {
      const steps: Step[] =
        location === "account"
          ? [[], { error: { code: "23505", detail: "private" } }]
          : [[], [], { error: { code: "23505", detail: "private" } }];
      const f = fixture("identity", [steps, [[mappingRow()]]]);
      const result = await new PostgresIdentityRepository(
        f.pool,
      ).registerLegacyFirebase(identity, defaults);
      expect(result.appUserId).toBe(identity.subject);
      const rollback = f.calls.findIndex((call) => call.sql === "ROLLBACK");
      const fresh = f.calls.findIndex(
        (call) => call.client === 1 && call.sql === "BEGIN",
      );
      expect(rollback).toBeGreaterThan(-1);
      expect(fresh).toBeGreaterThan(rollback);
      expect(
        f
          .business()
          .filter((call) => call.client === 1)
          .every((call) => call.sql.startsWith("SELECT")),
      ).toBe(true);
      expect(f.releases).toHaveBeenCalledWith(0, false);
      expect(JSON.stringify(f.logger.mock.calls)).not.toContain("private");
    },
  );
  it("does not claim an existing UID belonging to a different issuer", async () => {
    const f = fixture("identity", [[[], { error: { code: "23505" } }], [[]]]);
    await expect(
      new PostgresIdentityRepository(f.pool).registerLegacyFirebase(
        { ...identity, issuer: "other-fictional-project" },
        defaults,
      ),
    ).rejects.toMatchObject({ code: "IDENTITY_CONFLICT" });
    expect(
      f.business().some((call) => /UPDATE|ON CONFLICT/.test(call.sql)),
    ).toBe(false);
  });
  it("returns the winning China mapping after a unique conflict, without retrying allocation", async () => {
    const external = {
      provider: "cloudbase" as const,
      issuer: "fictional-cn",
      subject: "same-subject",
    };
    const winner = "cn_00000000-0000-4000-8000-000000000001";
    const f = fixture("identity", [
      [[], [], { error: { code: "23505" } }],
      [[mappingRow(external, winner)]],
    ]);
    const result = await new PostgresIdentityRepository(f.pool).provisionChina(
      external,
      defaults,
    );
    expect(result.appUserId).toBe(winner);
    expect(
      f
        .business()
        .filter((call) =>
          call.sql.startsWith("INSERT INTO mindtrace.accounts"),
        ),
    ).toHaveLength(1);
    expect(f.calls.filter((call) => call.sql === "ROLLBACK")).toHaveLength(1);
  });
  it.each(["40001", "40P01", "23503", "42501", "ECONNRESET"])(
    "does not convert %s into automatic identity recovery",
    async (code) => {
      const f = fixture("identity", [
        [[], { error: { code, message: "private" } }],
      ]);
      await expect(
        new PostgresIdentityRepository(f.pool).registerLegacyFirebase(
          identity,
          defaults,
        ),
      ).rejects.toBeInstanceOf(Error);
      expect(f.connections()).toBe(1);
    },
  );
  it("never replays a write after uncertain commit", async () => {
    const f = fixture("identity", [[[], [], [mappingRow()]]], {
      code: "ECONNRESET",
    });
    await expect(
      new PostgresIdentityRepository(f.pool).registerLegacyFirebase(
        identity,
        defaults,
      ),
    ).rejects.toMatchObject({ category: "outcome_unknown" });
    expect(f.connections()).toBe(1);
  });
  it("rolls back malformed identity output rather than returning a different owner", async () => {
    const f = fixture("identity", [
      [[], [], [mappingRow(identity, "fictional-other")]],
    ]);
    await expect(
      new PostgresIdentityRepository(f.pool).registerLegacyFirebase(
        identity,
        defaults,
      ),
    ).rejects.toMatchObject({ category: "invalid_data" });
    expect(f.calls.at(-1)?.sql).toBe("ROLLBACK");
  });
  it.each([
    { ...identity, appUserId: "injected" },
    { ...identity, email: "fictional@example.invalid" },
    { ...identity, issuer: "bad\0issuer" },
    { ...identity, subject: "bad\ud800" },
  ])(
    "rejects invalid/unrepresentable or extra identity fields before borrowing",
    async (value) => {
      const f = fixture("identity", []);
      const repo = new PostgresIdentityRepository(f.pool);
      await expect(
        Promise.resolve().then(() => repo.resolve(value)),
      ).rejects.toMatchObject({ category: "invalid_data" });
      expect(f.connections()).toBe(0);
    },
  );
  it("preserves opaque identity Unicode without normalization", async () => {
    const external = { ...identity, subject: "fictional-\u{1f331}-e\u0301" };
    const f = fixture("identity", [[[mappingRow(external, external.subject)]]]);
    const result = await new PostgresIdentityRepository(f.pool).resolve(
      external,
    );
    expect(result?.identity.subject).toBe(external.subject);
  });
  it("requires identity pool and rejects wrong provider provisioning methods", async () => {
    expect(
      () => new PostgresIdentityRepository(fixture("application", []).pool),
    ).toThrow("POSTGRES_PERMISSION");
    const f = fixture("identity", []);
    const repo = new PostgresIdentityRepository(f.pool);
    await expect(
      Promise.resolve().then(() =>
        repo.provisionChina(identity as never, defaults),
      ),
    ).rejects.toMatchObject({ category: "invalid_data" });
    expect(f.connections()).toBe(0);
  });
});

describe("PostgreSQL account/consent adapter offline contract", () => {
  it("whitelists account fields and preserves canonical nanoseconds", async () => {
    const f = fixture("application", [
      [[accountRow({ unexpected_secret: "not-returned" })]],
    ]);
    const result = await new PostgresAccountRepository(f.pool).get(scope);
    expect(result?.createdAt?.nanoseconds).toBe(123456789);
    expect(result?.updatedAt?.nanoseconds).toBe(987654321);
    expect(result).not.toHaveProperty("appUserId");
    expect(result).not.toHaveProperty("unexpected_secret");
    expect(f.business()[0].values).toEqual([scope.appUserId]);
  });
  it.each([
    { rows: [] },
    { rows: [accountRow({ app_user_id: "fictional-b" })] },
  ])("does not disclose missing or cross-owner rows", async ({ rows }) => {
    const f = fixture("application", [[rows]]);
    expect(await new PostgresAccountRepository(f.pool).get(scope)).toBeNull();
  });
  it("ensures only absent accounts with DO NOTHING and no preference reset", async () => {
    const f = fixture("application", [[[], [], [accountRow()]]]);
    await new PostgresAccountRepository(f.pool).ensure(scope, defaults);
    expect(f.business()[1].sql).toContain(
      "ON CONFLICT(app_user_id) DO NOTHING",
    );
    expect(f.business()[1].sql).not.toContain("UPDATE");
  });
  it.each(["active", "deletion_requested"])(
    "ensure preserves existing %s account",
    async (status) => {
      const f = fixture("application", [
        [[accountRow({ status, locale: "en", time_zone: "UTC" })]],
      ]);
      const result = await new PostgresAccountRepository(f.pool).ensure(
        scope,
        defaults,
      );
      expect(result.status).toBe(status);
      expect(result.locale).toBe("en");
      expect(result.timeZone).toBe("UTC");
      expect(f.business()).toHaveLength(1);
    },
  );
  it("atomically writes adult confirmation and both server-versioned consent records", async () => {
    const f = fixture("application", [
      [[{ app_user_id: scope.appUserId }], [], []],
    ]);
    await new PostgresAccountRepository(f.pool).recordConsent(scope, consent);
    const sql = f.business();
    expect(sql).toHaveLength(3);
    expect(sql[0].sql).toContain("AND status='active'");
    expect(sql[0].sql.split("WHERE")[0]).not.toContain("status=");
    expect(sql[1].values).toEqual([
      scope.appUserId,
      CURRENT_PRODUCT_CONSENT_ID,
      true,
      CONSENT_VERSIONS.privacy,
      true,
      CONSENT_VERSIONS.productBoundary,
      "zh-CN",
    ]);
    expect(sql[2].values).toEqual([
      scope.appUserId,
      CURRENT_AI_PROCESSING_CONSENT_ID,
      false,
      CONSENT_VERSIONS.aiProcessing,
      "zh-CN",
    ]);
    expect(f.connections()).toBe(1);
    expect(f.calls.at(-1)?.sql).toBe("COMMIT");
  });
  it.each(["missing", "deletion_requested"])(
    "does not create consents or reactivate a %s account",
    async () => {
      const f = fixture("application", [[[]]]);
      await expect(
        new PostgresAccountRepository(f.pool).recordConsent(scope, consent),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(f.business()).toHaveLength(1);
    },
  );
  it("rolls back the full basic-consent transaction on AI consent write failure", async () => {
    const f = fixture("application", [
      [
        [{ app_user_id: scope.appUserId }],
        [],
        { error: { code: "23514", detail: "private email token" } },
      ],
    ]);
    await expect(
      new PostgresAccountRepository(f.pool).recordConsent(scope, consent),
    ).rejects.toMatchObject({ category: "invalid_data" });
    expect(f.calls.at(-1)?.sql).toBe("ROLLBACK");
    expect(f.calls.some((call) => call.sql === "COMMIT")).toBe(false);
    expect(JSON.stringify(f.logger.mock.calls)).not.toMatch(
      /email|token|private/,
    );
  });
  it.each([true, false])(
    "persists independent AI decision %s without changing basic consent or preferences",
    async (accepted) => {
      const f = fixture("application", [
        [[{ app_user_id: scope.appUserId }], []],
      ]);
      await new PostgresAccountRepository(f.pool).recordAiProcessingConsent(
        scope,
        { accepted, locale: "en" },
      );
      expect(f.business()[0].sql).toContain("FOR UPDATE");
      expect(f.business()[1].values).toEqual([
        scope.appUserId,
        CURRENT_AI_PROCESSING_CONSENT_ID,
        accepted,
        CONSENT_VERSIONS.aiProcessing,
        "en",
      ]);
      expect(
        f
          .business()
          .some(
            (call) =>
              call.sql.includes("product_consents") ||
              call.sql.startsWith("UPDATE"),
          ),
      ).toBe(false);
    },
  );
  it("blocks independent AI consent on deleted/missing account", async () => {
    const f = fixture("application", [[[]]]);
    await expect(
      new PostgresAccountRepository(f.pool).recordAiProcessingConsent(scope, {
        accepted: true,
        locale: "en",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(f.business()).toHaveLength(1);
  });
  function snapshotRow(
    aiAccepted = false,
    privacyVersion: string = CONSENT_VERSIONS.privacy,
  ) {
    return accountRow({
      adult_confirmed_at_seconds: "1782259200",
      adult_confirmed_at_nanoseconds: 123456789,
      product_consent: {
        app_user_id: scope.appUserId,
        consent_id: CURRENT_PRODUCT_CONSENT_ID,
        privacy_accepted: true,
        privacy_version: privacyVersion,
        product_boundary_accepted: true,
        product_boundary_version: CONSENT_VERSIONS.productBoundary,
        locale: "zh-CN",
        accepted_at_seconds: "1782259200",
        accepted_at_nanoseconds: 123456789,
      },
      ai_consent: {
        app_user_id: scope.appUserId,
        consent_id: CURRENT_AI_PROCESSING_CONSENT_ID,
        accepted: aiAccepted,
        ai_processing_version: CONSENT_VERSIONS.aiProcessing,
        locale: "zh-CN",
        decided_at_seconds: "1782259200",
        decided_at_nanoseconds: 123456789,
      },
    });
  }
  it("reads one MVCC snapshot and keeps AI refusal independent of product access", async () => {
    const f = fixture("application", [[[snapshotRow()]]]);
    const snapshot = await new PostgresAccountRepository(
      f.pool,
    ).getAccessSnapshot(scope);
    expect(evaluateConsentAccess(snapshot)).toEqual({
      hasProductAccess: true,
      hasAiAccess: false,
    });
    expect(f.business()).toHaveLength(1);
    expect(f.business()[0].values).toEqual([
      scope.appUserId,
      CURRENT_PRODUCT_CONSENT_ID,
      CURRENT_AI_PROCESSING_CONSENT_ID,
    ]);
    expect(snapshot.aiConsent?.decidedAt.nanoseconds).toBe(123456789);
  });
  it("grants AI access only with current accepted consent and product access", async () => {
    const f = fixture("application", [[[snapshotRow(true)]]]);
    expect(
      evaluateConsentAccess(
        await new PostgresAccountRepository(f.pool).getAccessSnapshot(scope),
      ),
    ).toEqual({ hasProductAccess: true, hasAiAccess: true });
  });
  it("does not treat obsolete product versions as accepted current terms", async () => {
    const f = fixture("application", [
      [[snapshotRow(true, "obsolete-fictional-version")]],
    ]);
    expect(
      evaluateConsentAccess(
        await new PostgresAccountRepository(f.pool).getAccessSnapshot(scope),
      ),
    ).toEqual({ hasProductAccess: false, hasAiAccess: false });
  });
  it("does not return another owner's consent even from a defective row source", async () => {
    const row = snapshotRow();
    (row.product_consent as DatabaseRow).app_user_id = "fictional-b";
    const f = fixture("application", [[[row]]]);
    expect(
      (await new PostgresAccountRepository(f.pool).getAccessSnapshot(scope))
        .productConsent,
    ).toBeNull();
  });
  it("returns an entirely empty snapshot for missing account", async () => {
    const f = fixture("application", [[[]]]);
    expect(
      await new PostgresAccountRepository(f.pool).getAccessSnapshot(scope),
    ).toEqual({ account: null, productConsent: null, aiConsent: null });
  });
  it("rejects malformed database times without leaking row contents", async () => {
    const f = fixture("application", [
      [[accountRow({ created_at_seconds: "secret" })]],
    ]);
    await expect(
      new PostgresAccountRepository(f.pool).get(scope),
    ).rejects.toThrow("POSTGRES_INVALID_DATA");
  });
  it.each([
    { ...consent, ownerId: "injected" },
    { ...consent, privacyVersion: "injected" },
    { ...consent, adultConfirmed: false },
    { ...consent, timeZone: "Invalid/Zone" },
    { ...consent, locale: "invalid" },
  ])("rejects invalid consent before borrowing", async (value) => {
    const f = fixture("application", []);
    await expect(
      new PostgresAccountRepository(f.pool).recordConsent(
        scope,
        value as never,
      ),
    ).rejects.toMatchObject({ category: "invalid_data" });
    expect(f.connections()).toBe(0);
  });
  it("requires application pool and rejects owner injection in defaults/scope", async () => {
    expect(
      () => new PostgresAccountRepository(fixture("identity", []).pool),
    ).toThrow("POSTGRES_PERMISSION");
    const f = fixture("application", []);
    const repo = new PostgresAccountRepository(f.pool);
    const injectedDefaults = { ...defaults, uid: "other" };
    await expect(repo.ensure(scope, injectedDefaults)).rejects.toMatchObject({
      category: "invalid_data",
    });
    const injectedScope = { ...scope, uid: "other" };
    await expect(
      Promise.resolve().then(() => repo.get(injectedScope)),
    ).rejects.toMatchObject({ category: "invalid_data" });
    expect(f.connections()).toBe(0);
  });
  it("reads the actual winner after ensure loses an account creation race", async () => {
    const f = fixture("application", [
      [
        [],
        [],
        [
          accountRow({
            status: "deletion_requested",
            locale: "en",
            time_zone: "UTC",
          }),
        ],
      ],
    ]);
    const result = await new PostgresAccountRepository(f.pool).ensure(
      scope,
      defaults,
    );
    expect(result.status).toBe("deletion_requested");
    expect(result.locale).toBe("en");
    expect(f.business().some((call) => call.sql.startsWith("UPDATE"))).toBe(
      false,
    );
  });
  it.each([
    { adult_confirmed_at_seconds: null, adult_confirmed_at_nanoseconds: null },
    { status: "deletion_requested" },
  ])(
    "does not grant product or AI access to ineligible account",
    async (overrides) => {
      const f = fixture("application", [
        [[{ ...snapshotRow(true), ...overrides }]],
      ]);
      expect(
        evaluateConsentAccess(
          await new PostgresAccountRepository(f.pool).getAccessSnapshot(scope),
        ),
      ).toEqual({ hasProductAccess: false, hasAiAccess: false });
    },
  );
  it("does not grant AI access to obsolete AI consent versions", async () => {
    const row = snapshotRow(true);
    (row.ai_consent as DatabaseRow).ai_processing_version =
      "obsolete-fictional-version";
    const f = fixture("application", [[[row]]]);
    expect(
      evaluateConsentAccess(
        await new PostgresAccountRepository(f.pool).getAccessSnapshot(scope),
      ),
    ).toEqual({ hasProductAccess: true, hasAiAccess: false });
  });
  it("does not invent missing consent decisions", async () => {
    const f = fixture("application", [
      [[accountRow({ product_consent: null, ai_consent: null })]],
    ]);
    const snapshot = await new PostgresAccountRepository(
      f.pool,
    ).getAccessSnapshot(scope);
    expect(snapshot.productConsent).toBeNull();
    expect(snapshot.aiConsent).toBeNull();
    expect(evaluateConsentAccess(snapshot)).toEqual({
      hasProductAccess: false,
      hasAiAccess: false,
    });
  });
  it("does not expose consents if the entire account row has the wrong owner", async () => {
    const f = fixture("application", [
      [[{ ...snapshotRow(true), app_user_id: "fictional-other" }]],
    ]);
    expect(
      await new PostgresAccountRepository(f.pool).getAccessSnapshot(scope),
    ).toEqual({ account: null, productConsent: null, aiConsent: null });
  });
  it("rejects incomplete adult timestamp pairs", async () => {
    const f = fixture("application", [
      [
        [
          accountRow({
            adult_confirmed_at_seconds: "1782259200",
            adult_confirmed_at_nanoseconds: null,
          }),
        ],
      ],
    ]);
    await expect(
      new PostgresAccountRepository(f.pool).get(scope),
    ).rejects.toMatchObject({ category: "invalid_data" });
  });
  it("rejects extra fields in independent AI consent before borrowing", async () => {
    const f = fixture("application", []);
    const extra = {
      accepted: false,
      locale: "en" as const,
      appUserId: "injected",
    };
    await expect(
      new PostgresAccountRepository(f.pool).recordAiProcessingConsent(
        scope,
        extra,
      ),
    ).rejects.toMatchObject({ category: "invalid_data" });
    expect(f.connections()).toBe(0);
  });
});
