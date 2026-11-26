import "server-only";

import type { AiLongTermInsightProvider } from "@/server/ai/long-term-insight-provider";
import type { AiPlanSuggestionProvider } from "@/server/ai/plan-suggestion-provider";
import type { AiFeedbackProvider } from "@/server/ai/provider";
import { getServerEnv } from "@/server/env";

export async function createConfiguredFeedbackProvider(): Promise<AiFeedbackProvider | null> {
  const { AI_PROVIDER } = getServerEnv();

  if (AI_PROVIDER === "qwen") {
    const { createConfiguredQwenAiFeedbackProvider } =
      await import("@/server/ai/qwen-provider");
    return createConfiguredQwenAiFeedbackProvider();
  }

  const { createConfiguredAiFeedbackProvider } =
    await import("@/server/ai/gemini-provider");
  return createConfiguredAiFeedbackProvider();
}

export async function createConfiguredPlanSuggestionProvider(): Promise<AiPlanSuggestionProvider | null> {
  const { AI_PROVIDER } = getServerEnv();

  if (AI_PROVIDER === "qwen") {
    const { createConfiguredQwenAiPlanSuggestionProvider } =
      await import("@/server/ai/qwen-provider");
    return createConfiguredQwenAiPlanSuggestionProvider();
  }

  const { createConfiguredAiPlanSuggestionProvider } =
    await import("@/server/ai/gemini-provider");
  return createConfiguredAiPlanSuggestionProvider();
}

export async function createConfiguredLongTermInsightProvider(): Promise<AiLongTermInsightProvider | null> {
  const { AI_PROVIDER } = getServerEnv();

  if (AI_PROVIDER === "qwen") {
    const { createConfiguredQwenAiLongTermInsightProvider } =
      await import("@/server/ai/qwen-provider");
    return createConfiguredQwenAiLongTermInsightProvider();
  }

  const { createConfiguredAiLongTermInsightProvider } =
    await import("@/server/ai/gemini-provider");
  return createConfiguredAiLongTermInsightProvider();
}
