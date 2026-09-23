import "server-only";

import { z } from "zod";

import {
  AI_FEEDBACK_SYSTEM_INSTRUCTION,
  parseStructuredProviderText,
  serializeAiFeedbackProviderInput,
} from "@/server/ai/feedback-provider-contract";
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

function createRequestBody(model: string, input: AiFeedbackProviderInput) {
  return {
    model,
    messages: [
      {
        role: "system",
        content: [
          AI_FEEDBACK_SYSTEM_INSTRUCTION,
          'Return exactly one JSON object with fields "reflection" (string) and "suggestions" (an array containing at most one string). Do not add other fields.',
        ].join("\n"),
      },
      {
        role: "user",
        content: serializeAiFeedbackProviderInput(input),
      },
    ],
    response_format: { type: "json_object" },
    enable_thinking: false,
    max_tokens: 512,
    stream: false,
    temperature: 0.2,
    top_p: 0.8,
  } as const;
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
    const url = chatCompletionsUrl(this.options.baseUrl);
    const requestBody = createRequestBody(this.options.model, input);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const attemptNumber = attempt + 1;
      const apiStartedAt = performance.now();
      options.timingLogger?.record({
        attempt: attemptNumber,
        stage: "qwen_chat_completion_started",
      });

      try {
        const response = await this.fetcher(url, {
          body: JSON.stringify(requestBody),
          cache: "no-store",
          headers: {
            authorization: `Bearer ${this.options.apiKey}`,
            "content-type": "application/json",
          },
          method: "POST",
          signal: options.signal,
        });

        if (!response.ok) {
          const code = transientErrorCode(response.status);

          if (code && attempt === 0 && !options.signal.aborted) {
            options.timingLogger?.record({
              attempt: attemptNumber,
              providerErrorCode: code,
              stage: "qwen_chat_completion_retry_scheduled",
              stepMs: performance.now() - apiStartedAt,
            });
            continue;
          }

          throw new AiFeedbackProviderError(code ?? "unavailable");
        }

        const parsedResponse = qwenChatCompletionSchema.safeParse(
          await response.json(),
        );

        if (!parsedResponse.success) {
          throw new AiFeedbackProviderError("unavailable");
        }

        const choice = parsedResponse.data.choices[0];

        if (choice?.finish_reason === "content_filter") {
          throw new AiFeedbackProviderError("blocked");
        }

        const text = choice?.message.content?.trim();
        options.timingLogger?.record({
          attempt: attemptNumber,
          stage: "qwen_chat_completion_returned",
          stepMs: performance.now() - apiStartedAt,
        });

        return text ? parseStructuredProviderText(text) : null;
      } catch (error) {
        if (error instanceof AiFeedbackProviderError) {
          options.timingLogger?.record({
            attempt: attemptNumber,
            providerErrorCode: error.code,
            stage: "qwen_chat_completion_failed",
            stepMs: performance.now() - apiStartedAt,
          });
          throw error;
        }

        options.timingLogger?.record({
          attempt: attemptNumber,
          providerErrorCode: "unavailable",
          stage: "qwen_chat_completion_failed",
          stepMs: performance.now() - apiStartedAt,
        });
        throw new AiFeedbackProviderError("unavailable");
      }
    }

    throw new AiFeedbackProviderError("unavailable");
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
