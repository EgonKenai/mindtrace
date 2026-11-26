import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createCloudFunction,
  openAdminProbe,
} from "../../scripts/cloudbase-firestore-readonly";
import { HISTORICAL_DIAGNOSTIC_IDS } from "../../scripts/firestore-readonly-runner";

const sdk = vi.hoisted(() => ({
  token: vi.fn(),
  get: vi.fn(),
  doc: vi.fn(),
  terminate: vi.fn(),
  deleteApp: vi.fn(),
  initializeApp: vi.fn(),
  cert: vi.fn(),
}));
vi.mock("firebase-admin/app", () => ({
  cert: sdk.cert,
  initializeApp: sdk.initializeApp,
  deleteApp: sdk.deleteApp,
}));
vi.mock("firebase-admin/firestore", () => ({
  getFirestore: () => ({ doc: sdk.doc, terminate: sdk.terminate }),
}));
const liveEvent = {
  mode: "live-readonly",
  authorizeRead: true,
  confirmProject: "mindtrace-prod",
};
const env = {
  FIREBASE_PROJECT_ID: "mindtrace-prod",
  FIREBASE_CLIENT_EMAIL: "fictional@example.invalid",
  FIREBASE_PRIVATE_KEY: "synthetic-secret",
  MINDTRACE_FIRESTORE_DIAGNOSTIC_ENABLED: "true",
  MINDTRACE_DIAGNOSTIC_REGION: "ap-shanghai",
};
function fixture(overrides = {}) {
  const probe = {
    getAccessToken: vi.fn(async () => {}),
    readExists: vi.fn(async () => false),
  };
  const close = vi.fn(async () => {});
  const open = vi.fn(async () => ({ probe, close }));
  const log = vi.fn();
  return {
    probe,
    close,
    open,
    log,
    handler: createCloudFunction({ env, open, log, ...overrides }),
  };
}
afterEach(() => vi.clearAllMocks());
describe("administrator event-only readonly function", () => {
  it.each([undefined, {}, { mode: "offline" }])(
    "defaults to simulation without loading credentials: %j",
    async (event) => {
      const f = fixture();
      expect(await f.handler(event)).toMatchObject({
        mode: "offline",
        success: true,
      });
      expect(f.open).not.toHaveBeenCalled();
    },
  );
  it("performs one OAuth check and two fixed reads, then closes transport", async () => {
    const f = fixture();
    expect(await f.handler(liveEvent)).toMatchObject({
      mode: "live",
      success: true,
    });
    expect(f.open).toHaveBeenCalledTimes(1);
    expect(f.probe.getAccessToken).toHaveBeenCalledTimes(1);
    expect(f.probe.readExists.mock.calls).toEqual(
      HISTORICAL_DIAGNOSTIC_IDS.map((id) => [`_mindtraceDiagnostics/${id}`]),
    );
    expect(f.close).toHaveBeenCalledTimes(1);
  });
  it.each([
    { ...liveEvent, collection: "accounts" },
    { ...liveEvent, authorizeRead: false },
    { httpMethod: "POST", body: JSON.stringify(liveEvent) },
    { ...liveEvent, confirmProject: "other" },
  ])(
    "rejects unapproved events without SDK initialization: %j",
    async (event) => {
      const f = fixture();
      expect((await f.handler(event)).success).toBe(false);
      expect(f.open).not.toHaveBeenCalled();
    },
  );
  it.each([
    { MINDTRACE_FIRESTORE_DIAGNOSTIC_ENABLED: "false" },
    { MINDTRACE_DIAGNOSTIC_REGION: "ap-beijing" },
    { SCF_REGION: "ap-beijing" },
    { FIREBASE_PRIVATE_KEY: "" },
    { FIREBASE_PROJECT_ID: "other" },
    { FIRESTORE_EMULATOR_HOST: "localhost:8080" },
    { CI: "true" },
  ])("fails closed for unsafe configuration: %j", async (change) => {
    const f = fixture({ env: { ...env, ...change } });
    expect((await f.handler(liveEvent)).success).toBe(false);
    expect(f.open).not.toHaveBeenCalled();
  });
  it("reports OAuth failure without reads, raw errors or thrown invocation failure", async () => {
    const f = fixture();
    f.probe.getAccessToken.mockRejectedValue({
      code: 16,
      message: "synthetic-secret private-token",
    });
    const result = await f.handler(liveEvent);
    expect(result.success).toBe(false);
    expect(result.records[0].errorCategory).toBe("oauth_unauthenticated");
    expect(f.probe.readExists).not.toHaveBeenCalled();
    expect(f.close).toHaveBeenCalledOnce();
    expect(JSON.stringify([result, f.log.mock.calls])).not.toMatch(
      /synthetic-secret|private-token|fictional@/,
    );
  });
  it.each([7, 14])(
    "preserves gRPC category %i and does not retry",
    async (code) => {
      const f = fixture();
      f.probe.readExists.mockRejectedValue({
        code,
        message: "sensitive-response",
      });
      const result = await f.handler(liveEvent);
      expect(result.success).toBe(false);
      expect(result.records[1].statusCode).toBe(code);
      expect(f.probe.readExists).toHaveBeenCalledOnce();
      expect(f.close).toHaveBeenCalledOnce();
      expect(JSON.stringify(result)).not.toContain("sensitive-response");
    },
  );
  it("bounds a stalled read and closes resources without claiming absence", async () => {
    const f = fixture({ stepMs: 5 });
    f.probe.readExists.mockImplementation(() => new Promise(() => {}));
    const result = await f.handler(liveEvent);
    expect(result.records.at(-1)).toMatchObject({
      documentExists: null,
      statusCode: 4,
    });
    expect(f.probe.readExists).toHaveBeenCalledOnce();
    expect(f.close).toHaveBeenCalledOnce();
  });
  it("sanitizes initialization and cleanup errors", async () => {
    const f = fixture();
    f.open.mockRejectedValueOnce(new Error("synthetic-secret"));
    expect((await f.handler(liveEvent)).records[0].errorCategory).toBe(
      "preflight_failed",
    );
    f.close.mockRejectedValueOnce(new Error("private body"));
    const result = await f.handler(liveEvent);
    expect(result.success).toBe(false);
    expect(result.records.at(-1)?.errorCategory).toBe(
      "transport_cleanup_unconfirmed",
    );
    expect(JSON.stringify(f.log.mock.calls)).not.toMatch(
      /synthetic-secret|private body/,
    );
  });
  it("the real adapter only reads exists on allowlisted paths", async () => {
    sdk.cert.mockReturnValue({ getAccessToken: sdk.token });
    sdk.doc.mockReturnValue({ get: sdk.get });
    sdk.get.mockResolvedValue({
      exists: false,
      data: () => {
        throw new Error("must not read body");
      },
    });
    const resource = await openAdminProbe(env);
    await resource.probe.getAccessToken();
    await expect(resource.probe.readExists("accounts/user")).rejects.toEqual({
      code: 7,
    });
    expect(sdk.doc).not.toHaveBeenCalled();
    await expect(
      resource.probe.readExists(
        `_mindtraceDiagnostics/${HISTORICAL_DIAGNOSTIC_IDS[0]}`,
      ),
    ).resolves.toBe(false);
    await resource.close();
    expect(sdk.get).toHaveBeenCalledOnce();
    expect(sdk.terminate).toHaveBeenCalledOnce();
    expect(sdk.deleteApp).toHaveBeenCalledOnce();
  });
});
