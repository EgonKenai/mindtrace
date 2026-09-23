import { afterEach, describe, expect, it, vi } from "vitest";

import { validateProviderOutput } from "@/server/ai/output-validation";
import {
  createConfiguredQwenAiFeedbackProvider,
  QwenAiFeedbackProvider,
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

afterEach(() => {
  delete process.env.QWEN_API_KEY;
  delete process.env.QWEN_BASE_URL;
  delete process.env.QWEN_MODEL;
  vi.restoreAllMocks();
});

describe("QwenAiFeedbackProvider", () => {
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
  });
});
