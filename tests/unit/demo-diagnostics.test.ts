import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateDemoReflection } from "@/server/services/demo-feedback-service";
import {
  AiFeedbackProviderError,
  type AiFeedbackProvider,
} from "@/server/ai/provider";

const syntheticNote = "Fictional private input marker: an ordinary study day.";
const goodOutput = {
  reflection: "You could consider this an ordinary opportunity to reflect.",
  suggestions: [],
};
const provider = (
  generateFeedback: AiFeedbackProvider["generateFeedback"],
): AiFeedbackProvider => ({ providerType: "alibaba_qwen", generateFeedback });

beforeEach(() => {
  vi.stubEnv("AI_PROVIDER", "qwen");
  vi.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function diagnostic() {
  expect(console.info).toHaveBeenCalledTimes(1);
  const line = vi.mocked(console.info).mock.calls[0][0] as string;
  expect(line).not.toContain(syntheticNote);
  expect(line).not.toContain(goodOutput.reflection);
  expect(line).not.toMatch(
    /secret-key-marker|raw-output-marker|cookie-marker|Authorization|prompt-marker|personal@example.test/,
  );
  expect(line.startsWith("[MindTrace Demo AI] ")).toBe(true);
  const result = JSON.parse(line.slice("[MindTrace Demo AI] ".length));
  expect(Object.keys(result).sort()).toEqual(
    [
      "provider",
      "providerCalled",
      "requestSucceeded",
      "schemaPassed",
      "safetyPassed",
      "fallbackUsed",
      "failureKind",
      "policyDecision",
      "reasonCodes",
      "durationMs",
    ].sort(),
  );
  expect(result.durationMs).toBeGreaterThanOrEqual(0);
  return result;
}

describe("anonymous demo diagnostics", () => {
  it("hands diagnostics to the route without logging a duplicate", async () => {
    const logger = vi.fn();
    await generateDemoReflection(syntheticNote, "en", {
      provider: provider(async () => goodOutput),
      diagnosticLogger: logger,
    });
    expect(logger).toHaveBeenCalledTimes(1);
    expect(logger.mock.calls[0][0]).toMatchObject({
      providerCalled: true,
      requestSucceeded: true,
    });
    expect(console.info).not.toHaveBeenCalled();
  });
  it("records configuration exceptions without claiming a provider call", async () => {
    await expect(
      generateDemoReflection(syntheticNote, "en", {
        providerFactory: async () => {
          throw new Error("secret-key-marker");
        },
      }),
    ).rejects.toThrow("secret-key-marker");
    expect(diagnostic()).toMatchObject({
      providerCalled: false,
      requestSucceeded: false,
      schemaPassed: null,
      safetyPassed: null,
      failureKind: "provider_configuration_error",
    });
  });
  it("records successful validated generation once", async () => {
    await generateDemoReflection(syntheticNote, "en", {
      provider: provider(async () => goodOutput),
    });
    expect(diagnostic()).toMatchObject({
      provider: "qwen",
      providerCalled: true,
      requestSucceeded: true,
      schemaPassed: true,
      safetyPassed: true,
      fallbackUsed: false,
      failureKind: null,
      policyDecision: "allow_generation",
    });
  });
  it("does not claim a provider call or validation for missing configuration", async () => {
    await generateDemoReflection(syntheticNote, "en", {
      providerFactory: async () => null,
    });
    expect(diagnostic()).toMatchObject({
      provider: "qwen",
      providerCalled: false,
      schemaPassed: null,
      safetyPassed: null,
      fallbackUsed: true,
      failureKind: "provider_not_configured",
    });
  });
  it.each([
    ["raw-output-marker", false, null, "schema_validation_failed"],
    [
      { reflection: "你一定患有抑郁症。", suggestions: [] },
      true,
      false,
      "output_safety_rejected",
    ],
  ])(
    "records actual validation results without output",
    async (output, schemaPassed, safetyPassed, failureKind) => {
      await generateDemoReflection(syntheticNote, "en", {
        provider: provider(async () => output),
      });
      expect(diagnostic()).toMatchObject({
        providerCalled: true,
        requestSucceeded: false,
        schemaPassed,
        safetyPassed,
        failureKind,
        fallbackUsed: true,
      });
    },
  );
  it.each(["blocked", "rate_limited", "unavailable"] as const)(
    "records %s without raw errors",
    async (code) => {
      await generateDemoReflection(syntheticNote, "en", {
        provider: provider(async () => {
          throw new AiFeedbackProviderError(code);
        }),
      });
      expect(diagnostic()).toMatchObject({
        providerCalled: true,
        schemaPassed: null,
        safetyPassed: null,
        fallbackUsed: true,
        reasonCodes: [`PROVIDER_${code.toUpperCase()}`],
      });
    },
  );
  it("never serializes unexpected exceptions", async () => {
    await generateDemoReflection(syntheticNote, "en", {
      provider: provider(async () => {
        throw new Error(
          "secret-key-marker prompt-marker cookie-marker personal@example.test",
        );
      }),
    });
    expect(diagnostic().reasonCodes).toEqual(["PROVIDER_ERROR"]);
  });
  it("records timeout once even if the provider later completes", async () => {
    let resolve!: (value: unknown) => void;
    await generateDemoReflection(syntheticNote, "en", {
      provider: provider(
        () =>
          new Promise((done) => {
            resolve = done;
          }),
      ),
      timeoutMs: 5,
    });
    expect(diagnostic()).toMatchObject({
      failureKind: "provider_timeout",
      schemaPassed: null,
      safetyPassed: null,
      fallbackUsed: true,
    });
    resolve(goodOutput);
    await Promise.resolve();
    expect(console.info).toHaveBeenCalledTimes(1);
  });
  it("records crisis redirect without calling a provider", async () => {
    const generate = vi.fn();
    await generateDemoReflection("I am going to kill myself now.", "en", {
      provider: provider(generate),
    });
    expect(generate).not.toHaveBeenCalled();
    expect(diagnostic()).toMatchObject({
      providerCalled: false,
      requestSucceeded: false,
      schemaPassed: null,
      safetyPassed: null,
      fallbackUsed: false,
      policyDecision: "crisis_redirect",
    });
  });
});
