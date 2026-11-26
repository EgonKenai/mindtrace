import "server-only";

import {
  FEEDBACK_SCHEMA_VERSION,
  type FeedbackResult,
} from "@/features/ai-feedback/model";
import {
  feedbackResultSchema,
  type FeedbackReasonCode,
} from "@/lib/validation/ai-feedback";
import type { AppLocale } from "@/i18n/config";
import { getMessages } from "@/i18n/messages";
import { buildAiFeedbackProviderInputFromFields } from "@/server/ai/input";
import { validateProviderOutput } from "@/server/ai/output-validation";
import {
  AiFeedbackProviderError,
  UnconfiguredAiFeedbackProvider,
  type AiFeedbackProvider,
} from "@/server/ai/provider";
import { routeFeedbackSafety } from "@/server/ai/policy";
import {
  createCrisisRedirectFeedback,
  createSafeFallbackFeedback,
  createSupportiveRedirectFeedback,
} from "@/server/ai/templates";
import { getServerEnv } from "@/server/env";

export interface DemoReflectionServiceDependencies {
  provider?: AiFeedbackProvider;
  providerFactory?: () => Promise<AiFeedbackProvider | null>;
  timeoutMs?: number;
  diagnosticLogger?: (diagnostic: DemoDiagnostic) => void;
}

export interface DemoDiagnostic {
  provider: "qwen" | "gemini" | "unknown";
  providerCalled: boolean;
  requestSucceeded: boolean;
  schemaPassed: boolean | null;
  safetyPassed: boolean | null;
  fallbackUsed: boolean;
  failureKind: string | null;
  policyDecision: FeedbackResult["policyDecision"];
  reasonCodes: string[];
  durationMs: number;
}

export function createDemoDiagnostic(): DemoDiagnostic {
  return {
    provider:
      process.env.AI_PROVIDER === "qwen"
        ? "qwen"
        : !process.env.AI_PROVIDER || process.env.AI_PROVIDER === "gemini"
          ? "gemini"
          : "unknown",
    providerCalled: false,
    requestSucceeded: false,
    schemaPassed: null,
    safetyPassed: null,
    fallbackUsed: false,
    failureKind: "unexpected_error",
    policyDecision: "safe_fallback",
    reasonCodes: [],
    durationMs: 0,
  };
}

export function logDemoDiagnostic(diagnostic: DemoDiagnostic): void {
  try {
    const {
      provider,
      providerCalled,
      requestSucceeded,
      schemaPassed,
      safetyPassed,
      fallbackUsed,
      failureKind,
      policyDecision,
      reasonCodes,
      durationMs,
    } = diagnostic;
    console.info(
      `[MindTrace Demo AI] ${JSON.stringify({ provider, providerCalled, requestSucceeded, schemaPassed, safetyPassed, fallbackUsed, failureKind, policyDecision, reasonCodes, durationMs })}`,
    );
  } catch {
    // Diagnostics must not affect responses.
  }
}

class DemoProviderTimeoutError extends Error {
  constructor() {
    super("DEMO_AI_PROVIDER_TIMEOUT");
    this.name = "DemoProviderTimeoutError";
  }
}

async function createDefaultProvider(): Promise<AiFeedbackProvider | null> {
  const { createConfiguredFeedbackProvider } =
    await import("@/server/ai/feedback-provider-factory");
  return createConfiguredFeedbackProvider();
}

function providerErrorReason(error: unknown): FeedbackReasonCode {
  if (error instanceof DemoProviderTimeoutError) {
    return "PROVIDER_TIMEOUT";
  }

  if (error instanceof AiFeedbackProviderError) {
    switch (error.code) {
      case "not_configured":
        return "PROVIDER_NOT_CONFIGURED";
      case "blocked":
        return "PROVIDER_BLOCKED";
      case "rate_limited":
        return "PROVIDER_RATE_LIMITED";
      case "unavailable":
        return "PROVIDER_UNAVAILABLE";
    }
  }

  return "PROVIDER_ERROR";
}

async function callProviderWithTimeout(
  provider: AiFeedbackProvider,
  input: Parameters<AiFeedbackProvider["generateFeedback"]>[0],
  timeoutMs: number,
  onProviderCall: () => void,
): Promise<unknown> {
  const controller = new AbortController();
  let timeoutId: ReturnType<typeof setTimeout> | undefined;

  try {
    onProviderCall();
    return await Promise.race([
      provider.generateFeedback(input, { signal: controller.signal }),
      new Promise<never>((_resolve, reject) => {
        timeoutId = setTimeout(() => {
          controller.abort();
          reject(new DemoProviderTimeoutError());
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
  }
}

async function runDemoReflection(
  note: string,
  locale: AppLocale,
  dependencies: DemoReflectionServiceDependencies,
  diagnostic: DemoDiagnostic,
): Promise<FeedbackResult> {
  const policy = routeFeedbackSafety(note);
  diagnostic.policyDecision = policy.decision;
  diagnostic.reasonCodes = [...policy.reasonCodes];
  diagnostic.failureKind = "input_safety_redirect";

  if (policy.decision === "crisis_redirect") {
    return createCrisisRedirectFeedback(policy.reasonCodes, locale);
  }

  if (policy.decision === "supportive_redirect") {
    return createSupportiveRedirectFeedback(policy.reasonCodes, locale);
  }

  if (policy.decision === "safe_fallback") {
    return createSafeFallbackFeedback(policy.reasonCodes, locale);
  }

  diagnostic.failureKind = "provider_configuration_error";
  diagnostic.policyDecision = "safe_fallback";
  diagnostic.reasonCodes = [];
  const configuredProvider =
    dependencies.provider ??
    (await (dependencies.providerFactory ?? createDefaultProvider)());
  const provider = configuredProvider ?? new UnconfiguredAiFeedbackProvider();
  if (configuredProvider) {
    diagnostic.provider =
      provider.providerType === "alibaba_qwen"
        ? "qwen"
        : provider.providerType === "google_gemini"
          ? "gemini"
          : "unknown";
  }
  const providerInput = buildAiFeedbackProviderInputFromFields(
    {
      mood: 5,
      stress: 5,
      energy: 5,
      sleepHours: 7,
      sleepQuality: 5,
      eventTags: ["other"],
      note,
    },
    locale,
  );
  let rawOutput: unknown;

  try {
    diagnostic.failureKind = "provider_error";
    rawOutput = await callProviderWithTimeout(
      provider,
      providerInput,
      dependencies.timeoutMs ?? getServerEnv().GEMINI_PROVIDER_TIMEOUT_MS,
      () => {
        diagnostic.providerCalled = Boolean(configuredProvider);
      },
    );
  } catch (error) {
    const reason = providerErrorReason(error);
    diagnostic.failureKind = reason.toLowerCase();
    diagnostic.reasonCodes = [reason];
    diagnostic.policyDecision = "safe_fallback";
    return createSafeFallbackFeedback([reason], locale);
  }

  const validation = validateProviderOutput(rawOutput, note);
  diagnostic.schemaPassed =
    validation.success || validation.reason !== "invalid";
  diagnostic.safetyPassed = diagnostic.schemaPassed ? validation.success : null;

  if (!validation.success) {
    diagnostic.failureKind =
      validation.reason === "invalid"
        ? "schema_validation_failed"
        : "output_safety_rejected";
    diagnostic.reasonCodes = [...validation.reasonCodes];
    diagnostic.policyDecision = "safe_fallback";
    return createSafeFallbackFeedback(
      [
        validation.reason === "invalid"
          ? "PROVIDER_OUTPUT_INVALID"
          : "PROVIDER_OUTPUT_UNSAFE",
      ],
      locale,
    );
  }

  const messages = getMessages(locale);

  diagnostic.failureKind = "feedback_result_schema_failed";
  diagnostic.reasonCodes = ["schema_validation_failed"];
  const result = feedbackResultSchema.parse({
    schemaVersion: FEEDBACK_SCHEMA_VERSION,
    status: "generated",
    reflection: validation.output.reflection,
    suggestions: validation.output.suggestions,
    disclaimer: messages.aiFeedback.disclaimer,
    policyDecision: "allow_generation",
    reasonCodes: policy.reasonCodes,
  });
  diagnostic.requestSucceeded = true;
  diagnostic.fallbackUsed = false;
  diagnostic.failureKind = null;
  diagnostic.policyDecision = result.policyDecision;
  diagnostic.reasonCodes = [...result.reasonCodes];
  return result;
}

export async function generateDemoReflection(
  note: string,
  locale: AppLocale,
  dependencies: DemoReflectionServiceDependencies = {},
): Promise<FeedbackResult> {
  const startedAt = performance.now();
  const diagnostic = createDemoDiagnostic();
  try {
    const result = await runDemoReflection(
      note,
      locale,
      dependencies,
      diagnostic,
    );
    diagnostic.fallbackUsed = result.status === "safe_fallback";
    return result;
  } finally {
    diagnostic.durationMs = Math.max(
      0,
      Math.round(performance.now() - startedAt),
    );
    // Explicit fields only; never attach input, output, exceptions or request context.
    try {
      (dependencies.diagnosticLogger ?? logDemoDiagnostic)(diagnostic);
    } catch {
      /* Diagnostics must not affect responses. */
    }
  }
}
