import { afterEach, describe, expect, it, vi } from "vitest";
import {
  configurationPresence,
  runQwenDiagnostics,
} from "../../scripts/diagnose-qwen-runner";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("local Qwen diagnostic tool", () => {
  it("defaults to offline and exercises ten classifications without real fetch", async () => {
    const network = vi.fn(() => {
      throw new Error("UNEXPECTED_NETWORK");
    });
    vi.stubGlobal("fetch", network);
    vi.spyOn(console, "info").mockImplementation(() => {});
    const report = await runQwenDiagnostics();
    expect(report).toMatchObject({ mode: "offline", passed: true });
    expect(report.results).toHaveLength(10);
    expect(network).not.toHaveBeenCalled();
    expect(JSON.stringify(report)).not.toMatch(
      /fictional-offline-key|Authorization|Bearer|choices|synthetic HTTP error/,
    );
  });
  it("reports only configuration presence", () => {
    vi.stubEnv("QWEN_API_KEY", "private-test-marker");
    expect(configurationPresence().QWEN_API_KEY).toBe(true);
    expect(JSON.stringify(configurationPresence())).not.toContain(
      "private-test-marker",
    );
  });
  it("refuses live requests with missing configuration", async () => {
    vi.stubEnv("CI", "");
    vi.stubEnv("QWEN_API_KEY", "");
    const network = vi.fn();
    expect(await runQwenDiagnostics(true, network)).toMatchObject({
      passed: false,
      errorCategory: "missing_configuration",
    });
    expect(network).not.toHaveBeenCalled();
  });
  it.each([429, 503])(
    "sends only one simulated live request for HTTP %i",
    async (status) => {
      vi.stubEnv("CI", "");
      vi.stubEnv("AI_PROVIDER", "qwen");
      vi.stubEnv("QWEN_API_KEY", "fictional-test-key");
      vi.stubEnv("QWEN_MODEL", "fictional-model");
      vi.stubEnv(
        "QWEN_BASE_URL",
        "https://offline.example.test/compatible-mode/v1",
      );
      vi.spyOn(console, "info").mockImplementation(() => {});
      const network = vi.fn<typeof fetch>(
        async () => new Response("private-response-marker", { status }),
      );
      const report = await runQwenDiagnostics(true, network);
      expect(report).toMatchObject({
        passed: false,
        results: [
          { httpStatus: status, attempts: 1, errorCategory: "http_error" },
        ],
      });
      expect(network).toHaveBeenCalledTimes(1);
      expect(network.mock.calls[0][1]?.redirect).toBe("error");
      expect(JSON.stringify(report)).not.toContain("private-response-marker");
    },
  );
});
