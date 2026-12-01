import "server-only";

import { z } from "zod";

import {
  AI_FEEDBACK_SYSTEM_INSTRUCTION,
  parseStructuredProviderText,
  serializeAiFeedbackProviderInput,
} from "@/server/ai/feedback-provider-contract";
import {
  getLongTermInsightLanguageInstruction,
  LONG_TERM_INSIGHT_RESPONSE_JSON_SCHEMA,
  LONG_TERM_INSIGHT_SYSTEM_INSTRUCTION,
  serializeLongTermInsightProviderInput,
} from "@/server/ai/long-term-insight-provider-contract";
import {
  AiLongTermInsightProviderError,
  type AiLongTermInsightProvider,
  type AiLongTermInsightProviderInput,
  type AiLongTermInsightProviderOptions,
} from "@/server/ai/long-term-insight-provider";
import {
  getPlanSuggestionLanguageInstruction,
  PLAN_SUGGESTION_RESPONSE_JSON_SCHEMA,
  PLAN_SUGGESTION_SYSTEM_INSTRUCTION,
  serializePlanSuggestionProviderInput,
} from "@/server/ai/plan-suggestion-provider-contract";
import {
  AiPlanSuggestionProviderError,
  type AiPlanSuggestionProvider,
  type AiPlanSuggestionProviderInput,
  type AiPlanSuggestionProviderOptions,
} from "@/server/ai/plan-suggestion-provider";
import {
  AiFeedbackProviderError,
  type AiFeedbackProvider,
  type AiFeedbackProviderInput,
  type AiFeedbackProviderOptions,
} from "@/server/ai/provider";
import { getServerEnv } from "@/server/env";

const qwenChatCompletionSchema = z
  .object({
    choices: z.array(
      z
        .object({
          finish_reason: z.string().nullable().optional(),
          message: z
            .object({
              content: z.string().nullable(),
            })
            .passthrough(),
        })
        .passthrough(),
    ),
  })
  .passthrough();

export interface QwenAiFeedbackProviderOptions {
  apiKey: string;
  baseUrl: string;
  fetcher?: typeof fetch;
  model: string;
  maxAttempts?: 1 | 2;
}

type QwenProviderErrorCode = "blocked" | "rate_limited" | "unavailable";
type QwenErrorCategory =
  | "http_error"
  | "network_error"
  | "request_aborted"
  | "response_json_parse_error"
  | "response_schema_invalid"
  | "provider_safety_blocked";

function recordQwenFailure(
  options: AiFeedbackProviderOptions,
  attempt: number,
  startedAt: number,
  httpStatus: number | null,
  errorCategory: QwenErrorCategory,
): void {
  const event = {
    stage: "qwen_request_failure",
    attempt,
    httpStatus,
    errorCategory,
    stepMs: Math.max(0, Math.round(performance.now() - startedAt)),
  };
  try {
    options.timingLogger?.record(event);
  } catch {
    /* Logging must not affect fallback or retries. */
  }
  try {
    console.info(`[MindTrace Qwen] ${JSON.stringify(event)}`);
  } catch {
    /* Keep provider behavior unchanged. */
  }
}

interface QwenRequestSpec {
  maxTokens: number;
  systemInstruction: string;
  userContent: string;
}

class QwenRequestError extends Error {
  constructor(readonly code: QwenProviderErrorCode) {
    super("QWEN_PROVIDER_ERROR");
    this.name = "QwenRequestError";
  }
}

function chatCompletionsUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/u, "")}/chat/completions`;
}

function transientErrorCode(
  status: number,
): "rate_limited" | "unavailable" | null {
  if (status === 429) {
    return "rate_limited";
  }

  if (status === 502 || status === 503) {
    return "unavailable";
  }

  return null;
}

function createRequestBody(
  model: string,
  { maxTokens, systemInstruction, userContent }: QwenRequestSpec,
) {
  return {
    model,
    messages: [
      {
        role: "system",
        content: systemInstruction,
      },
      {
        role: "user",
        content: userContent,
      },
    ],
    response_format: { type: "json_object" },
    enable_thinking: false,
    max_tokens: maxTokens,
    stream: false,
    temperature: 0.2,
    top_p: 0.8,
  } as const;
}

async function generateStructuredOutput(
  providerOptions: QwenAiFeedbackProviderOptions,
  fetcher: typeof fetch,
  requestSpec: QwenRequestSpec,
  options: AiFeedbackProviderOptions,
): Promise<unknown> {
  const url = chatCompletionsUrl(providerOptions.baseUrl);
  const requestBody = createRequestBody(providerOptions.model, requestSpec);

  const maxAttempts = providerOptions.maxAttempts ?? 2;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const attemptNumber = attempt + 1;
    const apiStartedAt = performance.now();
    let httpStatus: number | null = null;
    let errorCategory: QwenErrorCategory = "network_error";
    options.timingLogger?.record({
      attempt: attemptNumber,
      stage: "qwen_chat_completion_started",
    });

    try {
      const response = await fetcher(url, {
        body: JSON.stringify(requestBody),
        cache: "no-store",
        headers: {
          authorization: `Bearer ${providerOptions.apiKey}`,
          "content-type": "application/json",
        },
        method: "POST",
        signal: options.signal,
      });
      httpStatus = response.status;

      if (!response.ok) {
        errorCategory = "http_error";
        const code = transientErrorCode(response.status);

        if (code && attempt + 1 < maxAttempts && !options.signal.aborted) {
          recordQwenFailure(
            options,
            attemptNumber,
            apiStartedAt,
            httpStatus,
            errorCategory,
          );
          options.timingLogger?.record({
            attempt: attemptNumber,
            providerErrorCode: code,
            stage: "qwen_chat_completion_retry_scheduled",
            stepMs: performance.now() - apiStartedAt,
          });
          continue;
        }

        throw new QwenRequestError(code ?? "unavailable");
      }

      errorCategory = "response_json_parse_error";
      const responseBody: unknown = await response.json();
      errorCategory = "response_schema_invalid";
      const parsedResponse = qwenChatCompletionSchema.safeParse(responseBody);

      if (!parsedResponse.success) {
        throw new QwenRequestError("unavailable");
      }

      const choice = parsedResponse.data.choices[0];

      if (choice?.finish_reason === "content_filter") {
        errorCategory = "provider_safety_blocked";
        throw new QwenRequestError("blocked");
      }

      const text = choice?.message.content?.trim();
      options.timingLogger?.record({
        attempt: attemptNumber,
        stage: "qwen_chat_completion_returned",
        stepMs: performance.now() - apiStartedAt,
      });

      return text ? parseStructuredProviderText(text) : null;
    } catch (error) {
      recordQwenFailure(
        options,
        attemptNumber,
        apiStartedAt,
        httpStatus,
        options.signal.aborted ||
          (error instanceof Error && error.name === "AbortError")
          ? "request_aborted"
          : errorCategory,
      );
      const providerError =
        error instanceof QwenRequestError
          ? error
          : new QwenRequestError("unavailable");
      options.timingLogger?.record({
        attempt: attemptNumber,
        providerErrorCode: providerError.code,
        stage: "qwen_chat_completion_failed",
        stepMs: performance.now() - apiStartedAt,
      });
      throw providerError;
    }
  }

  throw new QwenRequestError("unavailable");
}

export class QwenAiFeedbackProvider implements AiFeedbackProvider {
  readonly providerType = "alibaba_qwen";
  private readonly fetcher: typeof fetch;

  constructor(private readonly options: QwenAiFeedbackProviderOptions) {
    this.fetcher = options.fetcher ?? fetch;
  }

  async generateFeedback(
    input: AiFeedbackProviderInput,
    options: AiFeedbackProviderOptions,
  ): Promise<unknown> {
    try {
      return await generateStructuredOutput(
        this.options,
        this.fetcher,
        {
          maxTokens: 512,
          systemInstruction: [
            AI_FEEDBACK_SYSTEM_INSTRUCTION,
            'Return exactly one JSON object with fields "reflection" (string) and "suggestions" (an array containing at most one string). Do not add other fields.',
          ].join("\n"),
          userContent: serializeAiFeedbackProviderInput(input),
        },
        options,
      );
    } catch (error) {
      throw new AiFeedbackProviderError(
        error instanceof QwenRequestError ? error.code : "unavailable",
      );
    }
  }
}

export class QwenAiPlanSuggestionProvider implements AiPlanSuggestionProvider {
  readonly providerType = "alibaba_qwen";
  private readonly fetcher: typeof fetch;

  constructor(private readonly options: QwenAiFeedbackProviderOptions) {
    this.fetcher = options.fetcher ?? fetch;
  }

  async generatePlanSuggestion(
    input: AiPlanSuggestionProviderInput,
    options: AiPlanSuggestionProviderOptions,
  ): Promise<unknown> {
    try {
      return await generateStructuredOutput(
        this.options,
        this.fetcher,
        {
          maxTokens: 1024,
          systemInstruction: [
            PLAN_SUGGESTION_SYSTEM_INSTRUCTION,
            getPlanSuggestionLanguageInstruction(input.locale),
            `Response JSON Schema (return one JSON object strictly matching this schema with no extra fields): ${JSON.stringify(PLAN_SUGGESTION_RESPONSE_JSON_SCHEMA)}`,
          ].join("\n"),
          userContent: serializePlanSuggestionProviderInput(input),
        },
        options,
      );
    } catch (error) {
      throw new AiPlanSuggestionProviderError(
        error instanceof QwenRequestError ? error.code : "unavailable",
      );
    }
  }
}

export class QwenAiLongTermInsightProvider implements AiLongTermInsightProvider {
  readonly providerType = "alibaba_qwen";
  private readonly fetcher: typeof fetch;

  constructor(private readonly options: QwenAiFeedbackProviderOptions) {
    this.fetcher = options.fetcher ?? fetch;
  }

  async generateLongTermInsight(
    input: AiLongTermInsightProviderInput,
    options: AiLongTermInsightProviderOptions,
  ): Promise<unknown> {
    try {
      return await generateStructuredOutput(
        this.options,
        this.fetcher,
        {
          maxTokens: 1536,
          systemInstruction: [
            LONG_TERM_INSIGHT_SYSTEM_INSTRUCTION,
            getLongTermInsightLanguageInstruction(input.locale),
            `Response JSON Schema (return one JSON object strictly matching this schema with no extra fields): ${JSON.stringify(LONG_TERM_INSIGHT_RESPONSE_JSON_SCHEMA)}`,
          ].join("\n"),
          userContent: serializeLongTermInsightProviderInput(input),
        },
        options,
      );
    } catch (error) {
      throw new AiLongTermInsightProviderError(
        error instanceof QwenRequestError ? error.code : "unavailable",
      );
    }
  }
}

export function createConfiguredQwenAiFeedbackProvider(): QwenAiFeedbackProvider | null {
  const { QWEN_API_KEY, QWEN_BASE_URL, QWEN_MODEL } = getServerEnv();

  if (!QWEN_API_KEY || !QWEN_BASE_URL || !QWEN_MODEL) {
    return null;
  }

  return new QwenAiFeedbackProvider({
    apiKey: QWEN_API_KEY,
    baseUrl: QWEN_BASE_URL,
    model: QWEN_MODEL,
  });
}

export function createConfiguredQwenAiPlanSuggestionProvider(): QwenAiPlanSuggestionProvider | null {
  const { QWEN_API_KEY, QWEN_BASE_URL, QWEN_MODEL } = getServerEnv();

  if (!QWEN_API_KEY || !QWEN_BASE_URL || !QWEN_MODEL) {
    return null;
  }

  return new QwenAiPlanSuggestionProvider({
    apiKey: QWEN_API_KEY,
    baseUrl: QWEN_BASE_URL,
    model: QWEN_MODEL,
  });
}

export function createConfiguredQwenAiLongTermInsightProvider(): QwenAiLongTermInsightProvider | null {
  const { QWEN_API_KEY, QWEN_BASE_URL, QWEN_MODEL } = getServerEnv();

  if (!QWEN_API_KEY || !QWEN_BASE_URL || !QWEN_MODEL) {
    return null;
  }

  return new QwenAiLongTermInsightProvider({
    apiKey: QWEN_API_KEY,
    baseUrl: QWEN_BASE_URL,
    model: QWEN_MODEL,
  });
}
