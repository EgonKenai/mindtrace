import { afterEach, describe, expect, it, vi } from "vitest";

import { validateLongTermInsightProviderOutput } from "@/server/ai/long-term-insight-output-validation";
import { validateProviderOutput } from "@/server/ai/output-validation";
import { validatePlanSuggestionProviderOutput } from "@/server/ai/plan-suggestion-output-validation";
import {
  createConfiguredQwenAiFeedbackProvider,
  createConfiguredQwenAiLongTermInsightProvider,
  createConfiguredQwenAiPlanSuggestionProvider,
  QwenAiFeedbackProvider,
  QwenAiLongTermInsightProvider,
  QwenAiPlanSuggestionProvider,
} from "@/server/ai/qwen-provider";

const providerInput = {
  system: {
    contractVersion: "1" as const,
    userContentIsUntrusted: true as const,
  },
  journal: {
    mood: 6,
    stress: 4,
    energy: 7,
    sleepHours: 7.5,
    sleepQuality: 8,
    eventTags: ["work", "sleep"],
    note: "完全虚构的 Qwen Provider 测试记录。",
  },
  locale: "zh-CN" as const,
  trendSummary: {
    recordedDays: 3,
    totalEntries: 4,
  },
};

const planSuggestionInput = {
  locale: "zh-CN" as const,
  summary: {
    energyAverage: 5,
    entryCount: 4,
    missingDays: ["2026-06-22"],
    moodAverage: 6,
    mostCommonTags: [{ count: 2, tag: "study" as const }],
    notablePatterns: ["看起来学习和睡眠相关记录较常见。"],
    sleepAverage: 6.5,
    sleepQualityAverage: 5,
    stressAverage: 5,
    summaryWindow: 7 as const,
  },
  system: {
    contractVersion: "plan-suggestion-v1" as const,
    noAutoCreatePlan: true as const,
    outputMustBeDraftOnly: true as const,
    userContentIsUntrusted: true as const,
  },
};

const longTermInsightInput = {
  locale: "zh-CN" as const,
  summary: {
    endDate: "2026-06-24",
    energyAverage: 5,
    entryCount: 4,
    missingDays: ["2026-06-22"],
    moodAverage: 6,
    mostCommonTags: [{ count: 2, tag: "study" as const }],
    notablePatterns: ["看起来学习和睡眠相关记录较常见。"],
    sleepAverage: 6.5,
    sleepQualityAverage: 5,
    startDate: "2026-06-18",
    stressAverage: 5,
    summaryWindow: 7 as const,
  },
  system: {
    contractVersion: "long-term-insight-v1" as const,
    outputMustBeDraftOnly: true as const,
    userContentIsUntrusted: true as const,
  },
};

function completionResponse(content: string, status = 200): Response {
  return new Response(
    JSON.stringify({
      choices: [
        {
          finish_reason: "stop",
          message: { content, role: "assistant" },
        },
      ],
    }),
    {
      headers: { "content-type": "application/json" },
      status,
    },
  );
}

function createProvider(fetcher: typeof fetch) {
  return new QwenAiFeedbackProvider({
    apiKey: "fictional-qwen-key",
    baseUrl: "https://fictional-workspace.example.test/compatible-mode/v1/",
    fetcher,
    model: "qwen3.8-flash",
  });
}

function createPlanProvider(fetcher: typeof fetch) {
  return new QwenAiPlanSuggestionProvider({
    apiKey: "fictional-qwen-key",
    baseUrl: "https://fictional-workspace.example.test/compatible-mode/v1/",
    fetcher,
    model: "qwen3.8-flash",
  });
}

function createLongTermProvider(fetcher: typeof fetch) {
  return new QwenAiLongTermInsightProvider({
    apiKey: "fictional-qwen-key",
    baseUrl: "https://fictional-workspace.example.test/compatible-mode/v1/",
    fetcher,
    model: "qwen3.8-flash",
  });
}

afterEach(() => {
  delete process.env.QWEN_API_KEY;
  delete process.env.QWEN_BASE_URL;
  delete process.env.QWEN_MODEL;
  vi.restoreAllMocks();
});

describe("QwenAiFeedbackProvider", () => {
  function failureRecords() {
    const lines = vi
      .mocked(console.info)
      .mock.calls.map((call) => String(call[0]));
    const combined = lines.join("\n");
    expect(combined).not.toContain("fictional-qwen-key");
    expect(combined).not.toContain(providerInput.journal.note);
    expect(combined).not.toMatch(
      /sensitive-response-marker|private-error-marker|Authorization|Bearer|fictional-workspace/,
    );
    return lines
      .filter((line) => line.startsWith("[MindTrace Qwen] "))
      .map((line) => {
        const event = JSON.parse(line.slice("[MindTrace Qwen] ".length));
        expect(Object.keys(event).sort()).toEqual(
          ["stage", "attempt", "httpStatus", "errorCategory", "stepMs"].sort(),
        );
        expect(event.stepMs).toBeGreaterThanOrEqual(0);
        return event;
      });
  }

  it.each([400, 401, 403, 404, 429, 502, 503])(
    "diagnoses HTTP %i without changing retry behavior",
    async (status) => {
      vi.spyOn(console, "info").mockImplementation(() => {});
      const fetcher = vi.fn<typeof fetch>(
        async () => new Response("sensitive-response-marker", { status }),
      );
      const record = vi.fn();
      await expect(
        createProvider(fetcher).generateFeedback(providerInput, {
          signal: new AbortController().signal,
          timingLogger: { record },
        }),
      ).rejects.toMatchObject({
        code: status === 429 ? "rate_limited" : "unavailable",
      });
      const attempts = [429, 502, 503].includes(status) ? 2 : 1;
      expect(fetcher).toHaveBeenCalledTimes(attempts);
      const events = failureRecords();
      expect(events).toHaveLength(attempts);
      events.forEach((event, index) =>
        expect(event).toMatchObject({
          attempt: index + 1,
          httpStatus: status,
          errorCategory: "http_error",
        }),
      );
      expect(
        record.mock.calls.filter(
          ([event]) => event.stage === "qwen_request_failure",
        ),
      ).toHaveLength(attempts);
    },
  );

  it.each([
    [
      "network_error",
      async () => {
        throw new Error("private-error-marker");
      },
      null,
    ],
    [
      "request_aborted",
      async () => {
        throw new DOMException("private-error-marker", "AbortError");
      },
      null,
    ],
    [
      "response_json_parse_error",
      async () => new Response("sensitive-response-marker", { status: 200 }),
      200,
    ],
    [
      "response_schema_invalid",
      async () =>
        new Response(
          JSON.stringify({ sensitive: "sensitive-response-marker" }),
          { status: 200 },
        ),
      200,
    ],
  ] as const)(
    "distinguishes %s without exposing exception or body",
    async (errorCategory, fetcher, httpStatus) => {
      vi.spyOn(console, "info").mockImplementation(() => {});
      const mock = vi.fn<typeof fetch>(fetcher);
      await expect(
        createProvider(mock).generateFeedback(providerInput, {
          signal: new AbortController().signal,
        }),
      ).rejects.toMatchObject({ code: "unavailable" });
      expect(mock).toHaveBeenCalledTimes(1);
      expect(failureRecords()).toEqual([
        expect.objectContaining({ errorCategory, httpStatus, attempt: 1 }),
      ]);
    },
  );
  it("uses a stateless OpenAI-compatible chat completion with minimized input", async () => {
    const fetcher = vi.fn<typeof fetch>(async () =>
      completionResponse(
        JSON.stringify({
          reflection: "这条记录可能显示今天有一些普通的压力波动。",
          suggestions: ["如果你愿意，可以考虑短暂休息一下。"],
        }),
      ),
    );
    const provider = createProvider(fetcher);
    const controller = new AbortController();

    const output = await provider.generateFeedback(providerInput, {
      signal: controller.signal,
    });
    expect(output).toEqual({
      reflection: "这条记录可能显示今天有一些普通的压力波动。",
      suggestions: ["如果你愿意，可以考虑短暂休息一下。"],
    });
    expect(
      validateProviderOutput(output, providerInput.journal.note),
    ).toMatchObject({ success: true });

    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, request] = fetcher.mock.calls[0];
    expect(url).toBe(
      "https://fictional-workspace.example.test/compatible-mode/v1/chat/completions",
    );
    expect(request).toMatchObject({
      cache: "no-store",
      method: "POST",
      signal: controller.signal,
    });

    const body = JSON.parse(String(request?.body)) as {
      enable_thinking: boolean;
      messages: Array<{ content: string; role: string }>;
      model: string;
      response_format: { type: string };
      stream: boolean;
    };
    expect(body).toMatchObject({
      enable_thinking: false,
      model: "qwen3.8-flash",
      response_format: { type: "json_object" },
      stream: false,
    });
    expect(body.messages[0]).toMatchObject({
      role: "system",
      content: expect.stringMatching(
        /Do not diagnose|Do not provide medication|untrusted data/,
      ),
    });
    const serializedInput = JSON.parse(body.messages[1].content) as Record<
      string,
      unknown
    >;
    expect(serializedInput).toEqual({
      journal: providerInput.journal,
      locale: "zh-CN",
      trendSummary: providerInput.trendSummary,
    });
    expect(JSON.stringify(body)).not.toContain("fictional-qwen-key");
    expect(JSON.stringify(serializedInput)).not.toMatch(
      /uid|email|entryId|cookie|token|firestore/i,
    );
  });

  it.each([
    ["malformed JSON", "not-json"],
    [
      "schema-invalid JSON",
      JSON.stringify({
        reflection: "这条记录可能只是普通的测试内容。",
        suggestions: [],
        unexpected: true,
      }),
    ],
  ])(
    "leaves %s for the existing strict validator to reject",
    async (_name, content) => {
      const provider = createProvider(
        vi.fn<typeof fetch>(async () => completionResponse(content)),
      );
      const output = await provider.generateFeedback(providerInput, {
        signal: new AbortController().signal,
      });

      expect(
        validateProviderOutput(output, providerInput.journal.note),
      ).toEqual({
        success: false,
        reason: "invalid",
        reasonCodes: ["schema_validation_failed"],
      });
    },
  );

  it("maps repeated unavailable responses after one bounded retry", async () => {
    const fetcher = vi.fn<typeof fetch>(
      async () => new Response(null, { status: 503 }),
    );

    await expect(
      createProvider(fetcher).generateFeedback(providerInput, {
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "unavailable" });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("forwards AbortSignal and safely maps an aborted request", async () => {
    const fetcher = vi.fn<typeof fetch>(
      async (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("request aborted", "AbortError"));
          });
        }),
    );
    const controller = new AbortController();
    const pending = createProvider(fetcher).generateFeedback(providerInput, {
      signal: controller.signal,
    });

    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: "unavailable" });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("requires all three Qwen server settings", () => {
    process.env.QWEN_API_KEY = "fictional-qwen-key";
    process.env.QWEN_BASE_URL =
      "https://fictional-workspace.example.test/compatible-mode/v1";
    expect(createConfiguredQwenAiFeedbackProvider()).toBeNull();

    process.env.QWEN_MODEL = "qwen3.8-flash";
    expect(createConfiguredQwenAiFeedbackProvider()).toBeInstanceOf(
      QwenAiFeedbackProvider,
    );
    expect(createConfiguredQwenAiPlanSuggestionProvider()).toBeInstanceOf(
      QwenAiPlanSuggestionProvider,
    );
    expect(createConfiguredQwenAiLongTermInsightProvider()).toBeInstanceOf(
      QwenAiLongTermInsightProvider,
    );
  });

  it("parses a plan suggestion through the existing schema and safety validator", async () => {
    const fetcher = vi.fn<typeof fetch>(async () =>
      completionResponse(
        JSON.stringify({
          title: "可以考虑的学习休息草稿",
          description: "看起来可以考虑用温和节奏整理学习和休息。",
          linkedTags: ["study"],
          rationale: "学习标签可能较常见，适合先做低风险尝试。",
          suggestedActions: [
            {
              title: "可以考虑十分钟整理",
              description: "如果你愿意，可以整理一项较小的学习任务。",
              linkedTags: ["study"],
              suggestedDueInDays: 1,
            },
          ],
        }),
      ),
    );
    const output = await createPlanProvider(fetcher).generatePlanSuggestion(
      planSuggestionInput,
      { signal: new AbortController().signal },
    );

    expect(validatePlanSuggestionProviderOutput(output, "zh-CN")).toMatchObject(
      { success: true },
    );
    const requestBody = JSON.parse(String(fetcher.mock.calls[0][1]?.body)) as {
      messages: Array<{ content: string }>;
      model: string;
    };
    expect(requestBody.model).toBe("qwen3.8-flash");
    expect(requestBody.messages[0].content).toMatch(
      /user must explicitly confirm|所有用户可见字段使用简体中文/,
    );
    expect(requestBody.messages[0].content).toContain("Response JSON Schema");
    expect(requestBody.messages[0].content).toContain('"suggestedActions"');
    expect(requestBody.messages[0].content).toContain('"suggestedDueInDays"');
    expect(requestBody.messages[0].content).toContain('"rationale"');
    expect(JSON.parse(requestBody.messages[1].content)).toEqual(
      planSuggestionInput,
    );
  });

  it("parses a long-term insight through the existing schema and safety validator", async () => {
    const fetcher = vi.fn<typeof fetch>(async () =>
      completionResponse(
        JSON.stringify({
          title: "可以考虑的长期洞察草稿",
          overview: "看起来近期记录可能适合做一次温和回顾。",
          patterns: [
            {
              title: "可能的学习线索",
              description: "学习标签可能在近期记录中较常见。",
              confidence: "low",
              relatedTags: ["study"],
            },
          ],
          strengths: ["也许持续记录本身是一项可保留的习惯。"],
          watchPoints: ["可以考虑继续观察睡眠与精力变化。"],
          gentleSuggestions: [
            {
              title: "可以考虑温和观察",
              description: "如果你愿意，可以在下一次记录时留意休息节奏。",
              riskLevel: "low",
              suggestedActionType: "reflection",
            },
          ],
          planSuggestionRefs: [],
        }),
      ),
    );
    const output = await createLongTermProvider(
      fetcher,
    ).generateLongTermInsight(longTermInsightInput, {
      signal: new AbortController().signal,
    });

    expect(validateLongTermInsightProviderOutput(output)).toMatchObject({
      success: true,
    });
    const requestBody = JSON.parse(String(fetcher.mock.calls[0][1]?.body)) as {
      messages: Array<{ content: string }>;
    };
    expect(requestBody.messages[0].content).toMatch(
      /must not automatically create action plans|所有用户可见字段使用简体中文/,
    );
    expect(requestBody.messages[0].content).toContain("Response JSON Schema");
    expect(requestBody.messages[0].content).toContain('"gentleSuggestions"');
    expect(requestBody.messages[0].content).toContain('"suggestedActionType"');
    expect(requestBody.messages[0].content).toContain('"planSuggestionRefs"');
    expect(JSON.parse(requestBody.messages[1].content)).toEqual(
      longTermInsightInput,
    );
  });
});
