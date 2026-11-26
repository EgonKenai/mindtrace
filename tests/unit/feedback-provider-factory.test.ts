import { afterEach, describe, expect, it } from "vitest";

import {
  createConfiguredFeedbackProvider,
  createConfiguredLongTermInsightProvider,
  createConfiguredPlanSuggestionProvider,
} from "@/server/ai/feedback-provider-factory";
import {
  GeminiAiFeedbackProvider,
  GeminiAiLongTermInsightProvider,
  GeminiAiPlanSuggestionProvider,
} from "@/server/ai/gemini-provider";
import {
  QwenAiFeedbackProvider,
  QwenAiLongTermInsightProvider,
  QwenAiPlanSuggestionProvider,
} from "@/server/ai/qwen-provider";

const variableNames = [
  "AI_PROVIDER",
  "GEMINI_API_KEY",
  "GEMINI_MODEL",
  "QWEN_API_KEY",
  "QWEN_BASE_URL",
  "QWEN_MODEL",
] as const;

afterEach(() => {
  for (const name of variableNames) {
    delete process.env[name];
  }
});

describe("AI feedback provider selection", () => {
  it("keeps Gemini as the default when AI_PROVIDER is absent", async () => {
    process.env.GEMINI_API_KEY = "fictional-gemini-key";
    process.env.GEMINI_MODEL = "gemini-fictional-model";

    await expect(createConfiguredFeedbackProvider()).resolves.toBeInstanceOf(
      GeminiAiFeedbackProvider,
    );
    await expect(
      createConfiguredPlanSuggestionProvider(),
    ).resolves.toBeInstanceOf(GeminiAiPlanSuggestionProvider);
    await expect(
      createConfiguredLongTermInsightProvider(),
    ).resolves.toBeInstanceOf(GeminiAiLongTermInsightProvider);
  });

  it("selects Qwen only when explicitly configured", async () => {
    process.env.AI_PROVIDER = "qwen";
    process.env.QWEN_API_KEY = "fictional-qwen-key";
    process.env.QWEN_BASE_URL =
      "https://fictional-workspace.example.test/compatible-mode/v1";
    process.env.QWEN_MODEL = "qwen3.8-flash";

    await expect(createConfiguredFeedbackProvider()).resolves.toBeInstanceOf(
      QwenAiFeedbackProvider,
    );
    await expect(
      createConfiguredPlanSuggestionProvider(),
    ).resolves.toBeInstanceOf(QwenAiPlanSuggestionProvider);
    await expect(
      createConfiguredLongTermInsightProvider(),
    ).resolves.toBeInstanceOf(QwenAiLongTermInsightProvider);
  });

  it("returns unconfigured when the selected Qwen settings are incomplete", async () => {
    process.env.AI_PROVIDER = "qwen";
    process.env.GEMINI_API_KEY = "fictional-gemini-key";
    process.env.GEMINI_MODEL = "gemini-fictional-model";
    process.env.QWEN_API_KEY = "fictional-qwen-key";

    await expect(createConfiguredFeedbackProvider()).resolves.toBeNull();
    await expect(createConfiguredPlanSuggestionProvider()).resolves.toBeNull();
    await expect(createConfiguredLongTermInsightProvider()).resolves.toBeNull();
  });
});
