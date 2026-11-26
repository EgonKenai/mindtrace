import { afterEach, describe, expect, it, vi } from "vitest";
import {
  authorizeReadOnly,
  HISTORICAL_DIAGNOSTIC_IDS,
  OFFLINE_READ_IDS,
  probeReadOnly,
  type ReadOnlyRecord,
} from "../../scripts/firestore-readonly-runner";

afterEach(() => vi.restoreAllMocks());
describe("fixed-document read-only Firestore probe", () => {
  it("defaults to offline even if live credentials exist", () => {
    expect(
      authorizeReadOnly([], {
        FIREBASE_PROJECT_ID: "mindtrace-prod",
        FIREBASE_PRIVATE_KEY: "secret-marker",
      }),
    ).toBe("offline");
  });
  it("permits the fixed historical allowlist only with explicit project authorization", () => {
    expect(HISTORICAL_DIAGNOSTIC_IDS).toEqual([
      "c878d924-3006-4d17-aa9a-60edd1722acc",
      "81c8307f-0c8c-4704-9ac5-5f06199b9293",
    ]);
    expect(Object.isFrozen(HISTORICAL_DIAGNOSTIC_IDS)).toBe(true);
    expect(
      authorizeReadOnly(
        [
          "--live-readonly",
          "--authorize-firestore-read",
          "--confirm-project=mindtrace-prod",
        ],
        { FIREBASE_PROJECT_ID: "mindtrace-prod" },
      ),
    ).toBe("live");
  });
  it.each([
    { FIREBASE_PROJECT_ID: "wrong-project" },
    { FIREBASE_PROJECT_ID: "mindtrace-prod", CI: "true" },
    {
      FIREBASE_PROJECT_ID: "mindtrace-prod",
      FIRESTORE_EMULATOR_HOST: "localhost:8080",
    },
  ])("rejects unsafe runtime configuration without connecting", (env) => {
    expect(() =>
      authorizeReadOnly(
        [
          "--live-readonly",
          "--authorize-firestore-read",
          "--confirm-project=mindtrace-prod",
        ],
        env,
      ),
    ).toThrow("INVALID_CONFIGURATION");
  });
  it("uses exactly the historical paths with a mock-only client", async () => {
    const readExists = vi.fn(async () => false);
    expect(
      await probeReadOnly(
        { getAccessToken: async () => {}, readExists },
        HISTORICAL_DIAGNOSTIC_IDS,
        vi.fn(),
      ),
    ).toBe(true);
    expect(readExists.mock.calls).toEqual(
      HISTORICAL_DIAGNOSTIC_IDS.map((id) => [`_mindtraceDiagnostics/${id}`]),
    );
  });
  it.each([
    ["--live"],
    ["--live-readonly"],
    ["--collection=accounts"],
    ["--uid=other"],
    ["--document=accounts/other"],
  ])("rejects unsupported arguments %j", (arg) => {
    expect(() => authorizeReadOnly([arg], {})).toThrow();
  });
  it("fetches OAuth then only two isolated fixed documents, with no document bodies", async () => {
    const token = vi.fn(async () => ({ access_token: "private-token-marker" }));
    const read = vi
      .fn()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    const log = vi.fn<(event: ReadOnlyRecord) => void>();
    expect(
      await probeReadOnly(
        { getAccessToken: token, readExists: read },
        OFFLINE_READ_IDS,
        log,
      ),
    ).toBe(true);
    expect(token).toHaveBeenCalledTimes(1);
    expect(read.mock.calls).toEqual(
      OFFLINE_READ_IDS.map((id) => [`_mindtraceDiagnostics/${id}`]),
    );
    expect(log.mock.calls.map(([event]) => event.documentExists)).toEqual([
      null,
      false,
      true,
    ]);
    for (const [event] of log.mock.calls)
      expect(Object.keys(event).sort()).toEqual(
        ["elapsedMs", "errorCategory", "statusCode", "documentExists"].sort(),
      );
    expect(JSON.stringify(log.mock.calls)).not.toContain(
      "private-token-marker",
    );
  });
  it("does not read Firestore after OAuth failure and hides raw errors", async () => {
    const read = vi.fn();
    const log = vi.fn();
    expect(
      await probeReadOnly(
        {
          getAccessToken: async () => {
            throw { code: 16, message: "PRIVATE_KEY secret-user" };
          },
          readExists: read,
        },
        OFFLINE_READ_IDS,
        log,
      ),
    ).toBe(false);
    expect(read).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        errorCategory: "oauth_unauthenticated",
        statusCode: 16,
        documentExists: null,
      }),
    );
    expect(JSON.stringify(log.mock.calls)).not.toMatch(
      /PRIVATE_KEY|secret-user/,
    );
  });
  it("distinguishes gRPC deadline from OAuth success", async () => {
    const log = vi.fn();
    const read = vi.fn(async () => {
      throw { code: 4, details: "private response" };
    });
    expect(
      await probeReadOnly(
        { getAccessToken: async () => {}, readExists: read },
        OFFLINE_READ_IDS,
        log,
      ),
    ).toBe(false);
    expect(read).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[1][0]).toMatchObject({
      errorCategory: "grpc_read_deadline_exceeded",
      statusCode: 4,
      documentExists: null,
    });
    expect(JSON.stringify(log.mock.calls)).not.toContain("private response");
  });
  it("times out without claiming document absence", async () => {
    const log = vi.fn();
    expect(
      await probeReadOnly(
        {
          getAccessToken: async () => {},
          readExists: () => new Promise(() => {}),
        },
        OFFLINE_READ_IDS,
        log,
        5,
      ),
    ).toBe(false);
    expect(log.mock.calls.at(-1)?.[0]).toMatchObject({
      documentExists: null,
      statusCode: 4,
    });
  });
  it("rejects malformed or path-like IDs before invoking any client operation", async () => {
    const token = vi.fn();
    await expect(
      probeReadOnly(
        { getAccessToken: token, readExists: vi.fn() },
        ["accounts/user", OFFLINE_READ_IDS[1]],
        vi.fn(),
      ),
    ).rejects.toThrow();
    expect(token).not.toHaveBeenCalled();
  });
});
