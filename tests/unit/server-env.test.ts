import { afterEach, describe, expect, it } from "vitest";

import { getServerEnv } from "@/server/env";

const originalTimeout = process.env.GEMINI_PROVIDER_TIMEOUT_MS;
const originalAiProvider = process.env.AI_PROVIDER;
const originalQwenBaseUrl = process.env.QWEN_BASE_URL;

afterEach(() => {
  if (originalTimeout === undefined) {
    delete process.env.GEMINI_PROVIDER_TIMEOUT_MS;
  } else {
    process.env.GEMINI_PROVIDER_TIMEOUT_MS = originalTimeout;
  }

  if (originalAiProvider === undefined) {
    delete process.env.AI_PROVIDER;
  } else {
    process.env.AI_PROVIDER = originalAiProvider;
  }

  if (originalQwenBaseUrl === undefined) {
    delete process.env.QWEN_BASE_URL;
  } else {
    process.env.QWEN_BASE_URL = originalQwenBaseUrl;
  }
});

describe("server environment", () => {
  it("defaults Gemini provider timeout to 30 seconds for local demos", () => {
    delete process.env.GEMINI_PROVIDER_TIMEOUT_MS;

    expect(getServerEnv().GEMINI_PROVIDER_TIMEOUT_MS).toBe(30_000);
  });

  it("allows a bounded Gemini provider timeout override", () => {
    process.env.GEMINI_PROVIDER_TIMEOUT_MS = "45000";

    expect(getServerEnv().GEMINI_PROVIDER_TIMEOUT_MS).toBe(45_000);
  });

  it("rejects an unbounded Gemini provider timeout override", () => {
    process.env.GEMINI_PROVIDER_TIMEOUT_MS = "999999";

    expect(() => getServerEnv()).toThrow();
  });

  it("defaults single-entry feedback to Gemini", () => {
    delete process.env.AI_PROVIDER;

    expect(getServerEnv().AI_PROVIDER).toBe("gemini");
  });

  it("accepts Qwen with a valid OpenAI-compatible base URL", () => {
    process.env.AI_PROVIDER = "qwen";
    process.env.QWEN_BASE_URL =
      "https://fictional-workspace.example.test/compatible-mode/v1";

    expect(getServerEnv()).toMatchObject({
      AI_PROVIDER: "qwen",
      QWEN_BASE_URL:
        "https://fictional-workspace.example.test/compatible-mode/v1",
    });
  });

  it("rejects an invalid Qwen base URL", () => {
    process.env.QWEN_BASE_URL = "not-a-url";

    expect(() => getServerEnv()).toThrow();
  });
});
