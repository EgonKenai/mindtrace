import "server-only";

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
