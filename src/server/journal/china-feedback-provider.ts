import "server-only";
import { QwenAiFeedbackProvider } from "@/server/ai/qwen-provider";
// Explicit server composition only; never called by the closed mock browser runtime.
export function createChinaFeedbackProvider(config: {
  apiKey: string;
  baseUrl: string;
  model: string;
}) {
  return new QwenAiFeedbackProvider({ ...config, maxAttempts: 1 });
}
