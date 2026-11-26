import "server-only";
import { QwenAiFeedbackProvider } from "@/server/ai/qwen-provider";
import {
  QwenSafetyClassifier,
  UnconfiguredSafetyClassifier,
  type SafetyClassifier,
} from "@/server/ai/safety-classifier";

export interface ChinaSafetyClassifierConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
  timeoutMs?: number;
  fetcher?: typeof fetch;
}

export type ChinaSafetyClassifierFactory = (
  config: ChinaSafetyClassifierConfig,
) => SafetyClassifier;

// Explicit server composition only; never called by the closed mock browser runtime.
export function createChinaFeedbackProvider(config: {
  apiKey: string;
  baseUrl: string;
  model: string;
}) {
  return new QwenAiFeedbackProvider({ ...config, maxAttempts: 1 });
}

export function createChinaSafetyClassifier(
  config: ChinaSafetyClassifierConfig | null,
  factory?: ChinaSafetyClassifierFactory,
): SafetyClassifier {
  if (!config) {
    return new UnconfiguredSafetyClassifier();
  }
  if (factory) {
    return factory(config);
  }
  return new QwenSafetyClassifier({ ...config, maxAttempts: 1 });
}
