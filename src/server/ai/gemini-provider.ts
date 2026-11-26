import "server-only";

import {
  ApiError,
  FinishReason,
  GoogleGenAI,
  HarmBlockThreshold,
  HarmCategory,
  type GenerateContentParameters,
  type GenerateContentResponse,
} from "@google/genai";

import {
  AiFeedbackProviderError,
  type AiFeedbackProvider,
  type AiFeedbackProviderInput,
  type AiFeedbackProviderOptions,
} from "@/server/ai/provider";
import {
  AI_FEEDBACK_RESPONSE_JSON_SCHEMA,
  AI_FEEDBACK_SYSTEM_INSTRUCTION,
  parseStructuredProviderText,
  serializeAiFeedbackProviderInput,
} from "@/server/ai/feedback-provider-contract";
import {
  AiLongTermInsightProviderError,
  type AiLongTermInsightProvider,
  type AiLongTermInsightProviderInput,
  type AiLongTermInsightProviderOptions,
} from "@/server/ai/long-term-insight-provider";
import {
  LONG_TERM_INSIGHT_RESPONSE_JSON_SCHEMA,
  LONG_TERM_INSIGHT_SYSTEM_INSTRUCTION,
  serializeLongTermInsightProviderInput,
} from "@/server/ai/long-term-insight-provider-contract";
import {
  AiPlanSuggestionProviderError,
  type AiPlanSuggestionProvider,
  type AiPlanSuggestionProviderInput,
  type AiPlanSuggestionProviderOptions,
} from "@/server/ai/plan-suggestion-provider";
import {
  getPlanSuggestionLanguageInstruction,
  PLAN_SUGGESTION_RESPONSE_JSON_SCHEMA,
  PLAN_SUGGESTION_SYSTEM_INSTRUCTION,
  serializePlanSuggestionProviderInput,
} from "@/server/ai/plan-suggestion-provider-contract";
import { getServerEnv } from "@/server/env";

export const GEMINI_STATE_POLICY = {
  api: "models.generateContent",
  background: false,
  previousInteractionId: false,
  store: false,
  tools: false,
} as const;

export const GEMINI_SAFETY_SETTINGS = [
  {
    category: HarmCategory.HARM_CATEGORY_HARASSMENT,
    threshold: HarmBlockThreshold.BLOCK_LOW_AND_ABOVE,
  },
  {
    category: HarmCategory.HARM_CATEGORY_HATE_SPEECH,
    threshold: HarmBlockThreshold.BLOCK_LOW_AND_ABOVE,
  },
  {
    category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT,
    threshold: HarmBlockThreshold.BLOCK_LOW_AND_ABOVE,
  },
  {
    category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT,
    threshold: HarmBlockThreshold.BLOCK_LOW_AND_ABOVE,
  },
] as const;

const BLOCKED_FINISH_REASONS = new Set<string>([
  FinishReason.SAFETY,
  FinishReason.BLOCKLIST,
  FinishReason.PROHIBITED_CONTENT,
  FinishReason.SPII,
  FinishReason.IMAGE_SAFETY,
]);

export interface GeminiModelsClient {
  generateContent(
    parameters: GenerateContentParameters,
  ): Promise<GenerateContentResponse>;
}

export interface GeminiAiFeedbackProviderOptions {
  apiKey: string;
  client?: GeminiModelsClient;
  model: string;
}

function getHttpStatus(error: unknown): number | null {
  if (error instanceof ApiError) {
    return error.status;
  }

  if (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    typeof error.status === "number"
  ) {
    return error.status;
  }

  return null;
}

function transientErrorCode(
  status: number | null,
): "rate_limited" | "unavailable" | null {
  if (status === 429) {
    return "rate_limited";
  }

  if (status === 502 || status === 503) {
    return "unavailable";
  }

  return null;
}

function extractResponseText(response: GenerateContentResponse): string | null {
  const candidate = response.candidates?.[0];

  if (
    response.promptFeedback?.blockReason ||
    (candidate?.finishReason &&
      BLOCKED_FINISH_REASONS.has(candidate.finishReason))
  ) {
    throw new AiFeedbackProviderError("blocked");
  }

  if (!candidate) {
    return null;
  }

  const text = candidate.content?.parts
    ?.map((part) => ("text" in part ? part.text : undefined))
    .filter((part): part is string => typeof part === "string")
    .join("");

  return text?.trim() || null;
}

function createRequest(
  model: string,
  input: AiFeedbackProviderInput,
  signal: AbortSignal,
): GenerateContentParameters {
  return {
    model,
    contents: [
      {
        role: "user",
        parts: [
          {
            text: serializeAiFeedbackProviderInput(input),
          },
        ],
      },
    ],
    config: {
      abortSignal: signal,
      candidateCount: 1,
      maxOutputTokens: 512,
      responseJsonSchema: AI_FEEDBACK_RESPONSE_JSON_SCHEMA,
      responseMimeType: "application/json",
      safetySettings: [...GEMINI_SAFETY_SETTINGS],
      systemInstruction: AI_FEEDBACK_SYSTEM_INSTRUCTION,
      temperature: 0.2,
      topP: 0.8,
    },
  };
}

export class GeminiAiFeedbackProvider implements AiFeedbackProvider {
  readonly providerType = "google_gemini";
  private readonly client: GeminiModelsClient;

  constructor(private readonly options: GeminiAiFeedbackProviderOptions) {
    this.client =
      options.client ?? new GoogleGenAI({ apiKey: options.apiKey }).models;
  }

  async generateFeedback(
    input: AiFeedbackProviderInput,
    options: AiFeedbackProviderOptions,
  ): Promise<unknown> {
    const request = createRequest(this.options.model, input, options.signal);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const attemptNumber = attempt + 1;
      const apiStartedAt = performance.now();
      options.timingLogger?.record({
        attempt: attemptNumber,
        stage: "gemini_generate_content_started",
      });

      try {
        const response = await this.client.generateContent(request);
        options.timingLogger?.record({
          attempt: attemptNumber,
          stage: "gemini_generate_content_returned",
          stepMs: performance.now() - apiStartedAt,
        });

        const parseStartedAt = performance.now();
        const text = extractResponseText(response);

        if (!text) {
          options.timingLogger?.record({
            attempt: attemptNumber,
            stage: "gemini_response_empty",
            stepMs: performance.now() - parseStartedAt,
          });
          return null;
        }

        const parsed = parseStructuredProviderText(text);
        options.timingLogger?.record({
          attempt: attemptNumber,
          stage: "gemini_response_parsed",
          stepMs: performance.now() - parseStartedAt,
        });
        return parsed;
      } catch (error) {
        if (error instanceof AiFeedbackProviderError) {
          options.timingLogger?.record({
            attempt: attemptNumber,
            providerErrorCode: error.code,
            stage: "gemini_generate_content_failed",
            stepMs: performance.now() - apiStartedAt,
          });
          throw error;
        }

        const code = transientErrorCode(getHttpStatus(error));
        if (code && attempt === 0 && !options.signal.aborted) {
          options.timingLogger?.record({
            attempt: attemptNumber,
            providerErrorCode: code,
            stage: "gemini_generate_content_retry_scheduled",
            stepMs: performance.now() - apiStartedAt,
          });
          continue;
        }

        options.timingLogger?.record({
          attempt: attemptNumber,
          providerErrorCode: code ?? "unavailable",
          stage: "gemini_generate_content_failed",
          stepMs: performance.now() - apiStartedAt,
        });
        throw new AiFeedbackProviderError(code ?? "unavailable");
      }
    }

    throw new AiFeedbackProviderError("unavailable");
  }
}

export function createConfiguredAiFeedbackProvider(): GeminiAiFeedbackProvider | null {
  const { GEMINI_API_KEY, GEMINI_MODEL } = getServerEnv();

  if (!GEMINI_API_KEY || !GEMINI_MODEL) {
    return null;
  }

  return new GeminiAiFeedbackProvider({
    apiKey: GEMINI_API_KEY,
    model: GEMINI_MODEL,
  });
}

function createPlanSuggestionRequest(
  model: string,
  input: AiPlanSuggestionProviderInput,
  signal: AbortSignal,
): GenerateContentParameters {
  return {
    model,
    contents: [
      {
        role: "user",
        parts: [
          {
            text: serializePlanSuggestionProviderInput(input),
          },
        ],
      },
    ],
    config: {
      abortSignal: signal,
      candidateCount: 1,
      maxOutputTokens: 1024,
      responseJsonSchema: PLAN_SUGGESTION_RESPONSE_JSON_SCHEMA,
      responseMimeType: "application/json",
      safetySettings: [...GEMINI_SAFETY_SETTINGS],
      systemInstruction: [
        PLAN_SUGGESTION_SYSTEM_INSTRUCTION,
        getPlanSuggestionLanguageInstruction(input.locale),
      ].join("\n"),
      temperature: 0.2,
      topP: 0.8,
    },
  };
}

export class GeminiAiPlanSuggestionProvider implements AiPlanSuggestionProvider {
  readonly providerType = "google_gemini";
  private readonly client: GeminiModelsClient;

  constructor(private readonly options: GeminiAiFeedbackProviderOptions) {
    this.client =
      options.client ?? new GoogleGenAI({ apiKey: options.apiKey }).models;
  }

  async generatePlanSuggestion(
    input: AiPlanSuggestionProviderInput,
    options: AiPlanSuggestionProviderOptions,
  ): Promise<unknown> {
    const request = createPlanSuggestionRequest(
      this.options.model,
      input,
      options.signal,
    );

    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const response = await this.client.generateContent(request);
        const text = extractResponseText(response);

        return text ? parseStructuredProviderText(text) : null;
      } catch (error) {
        if (error instanceof AiFeedbackProviderError) {
          throw new AiPlanSuggestionProviderError("blocked");
        }

        const code = transientErrorCode(getHttpStatus(error));
        if (code && attempt === 0 && !options.signal.aborted) {
          continue;
        }

        throw new AiPlanSuggestionProviderError(code ?? "unavailable");
      }
    }

    throw new AiPlanSuggestionProviderError("unavailable");
  }
}

export function createConfiguredAiPlanSuggestionProvider(): GeminiAiPlanSuggestionProvider | null {
  const { GEMINI_API_KEY, GEMINI_MODEL } = getServerEnv();

  if (!GEMINI_API_KEY || !GEMINI_MODEL) {
    return null;
  }

  return new GeminiAiPlanSuggestionProvider({
    apiKey: GEMINI_API_KEY,
    model: GEMINI_MODEL,
  });
}

function createLongTermInsightRequest(
  model: string,
  input: AiLongTermInsightProviderInput,
  signal: AbortSignal,
): GenerateContentParameters {
  return {
    model,
    contents: [
      {
        role: "user",
        parts: [
          {
            text: serializeLongTermInsightProviderInput(input),
          },
        ],
      },
    ],
    config: {
      abortSignal: signal,
      candidateCount: 1,
      maxOutputTokens: 1536,
      responseJsonSchema: LONG_TERM_INSIGHT_RESPONSE_JSON_SCHEMA,
      responseMimeType: "application/json",
      safetySettings: [...GEMINI_SAFETY_SETTINGS],
      systemInstruction: LONG_TERM_INSIGHT_SYSTEM_INSTRUCTION,
      temperature: 0.2,
      topP: 0.8,
    },
  };
}

export class GeminiAiLongTermInsightProvider implements AiLongTermInsightProvider {
  readonly providerType = "google_gemini";
  private readonly client: GeminiModelsClient;

  constructor(private readonly options: GeminiAiFeedbackProviderOptions) {
    this.client =
      options.client ?? new GoogleGenAI({ apiKey: options.apiKey }).models;
  }

  async generateLongTermInsight(
    input: AiLongTermInsightProviderInput,
    options: AiLongTermInsightProviderOptions,
  ): Promise<unknown> {
    const request = createLongTermInsightRequest(
      this.options.model,
      input,
      options.signal,
    );

    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const response = await this.client.generateContent(request);
        const text = extractResponseText(response);

        return text ? parseStructuredProviderText(text) : null;
      } catch (error) {
        if (error instanceof AiFeedbackProviderError) {
          throw new AiLongTermInsightProviderError("blocked");
        }

        const code = transientErrorCode(getHttpStatus(error));
        if (code && attempt === 0 && !options.signal.aborted) {
          continue;
        }

        throw new AiLongTermInsightProviderError(code ?? "unavailable");
      }
    }

    throw new AiLongTermInsightProviderError("unavailable");
  }
}

export function createConfiguredAiLongTermInsightProvider(): GeminiAiLongTermInsightProvider | null {
  const { GEMINI_API_KEY, GEMINI_MODEL } = getServerEnv();

  if (!GEMINI_API_KEY || !GEMINI_MODEL) {
    return null;
  }

  return new GeminiAiLongTermInsightProvider({
    apiKey: GEMINI_API_KEY,
    model: GEMINI_MODEL,
  });
}
