import { describe, expect, it, vi } from "vitest";

const { factory } = vi.hoisted(() => ({ factory: vi.fn() }));
vi.mock("@/server/ai/feedback-provider-factory", () => ({
  createConfiguredFeedbackProvider: factory,
}));

import { generateDemoReflection } from "@/server/services/demo-feedback-service";
import { FakeAiFeedbackProvider } from "../fixtures/fake-ai-feedback-provider";

describe("demo feedback service", () => {
  it("uses the shared provider factory without Firebase access", async () => {
    const provider = new FakeAiFeedbackProvider({
      reflection: "今天可能适合温和地回顾。",
      suggestions: [],
    });
    factory.mockResolvedValueOnce(provider);
    const result = await generateDemoReflection(
      "虚构示例：今天完成了学习任务。",
      "zh-CN",
    );
    expect(factory).toHaveBeenCalled();
    expect(provider.calls).toHaveLength(1);
    expect(result.status).toBe("generated");
  });
  it("discards unsafe and invalid output and preserves timeout fallback", async () => {
    for (const output of [
      "bad json",
      { reflection: "你一定患有抑郁症。", suggestions: [] },
    ]) {
      const result = await generateDemoReflection(
        "虚构示例：今天完成了学习任务。",
        "zh-CN",
        { provider: new FakeAiFeedbackProvider(output) },
      );
      expect(result.status).toBe("safe_fallback");
      expect(result.reflection).not.toContain("抑郁症");
    }
    const result = await generateDemoReflection(
      "虚构示例：今天完成了学习任务。",
      "zh-CN",
      {
        provider: {
          providerType: "slow",
          generateFeedback: () => new Promise(() => {}),
        },
        timeoutMs: 5,
      },
    );
    expect(result.reasonCodes).toEqual(["PROVIDER_TIMEOUT"]);
  });
  it("uses minimized demo input and does not require a user identifier", async () => {
    const provider = new FakeAiFeedbackProvider({
      reflection:
        "It may be useful to notice that today felt stressful without turning that into a fixed conclusion.",
      suggestions: [
        "If you want, you could consider writing down one small task to leave for tomorrow.",
      ],
    });

    const result = await generateDemoReflection(
      "Work felt stressful today, and I had trouble switching off after getting home.",
      "en",
      { provider },
    );

    expect(provider.calls).toHaveLength(1);
    expect(provider.calls[0]).toMatchObject({
      locale: "en",
      journal: {
        mood: 5,
        stress: 5,
        energy: 5,
        sleepHours: 7,
        sleepQuality: 5,
        eventTags: ["other"],
      },
      system: {
        contractVersion: "1",
        userContentIsUntrusted: true,
      },
    });
    expect(JSON.stringify(provider.calls[0])).not.toMatch(
      /uid|email|entryId|ownerId|cookie|token/i,
    );
    expect(result).toMatchObject({
      status: "generated",
      policyDecision: "allow_generation",
      reasonCodes: ["NORMAL_JOURNAL_CONTENT"],
    });
  });

  it("does not call the provider for crisis content", async () => {
    const provider = new FakeAiFeedbackProvider();
    const result = await generateDemoReflection(
      "I am going to kill myself now.",
      "en",
      { provider },
    );

    expect(provider.calls).toHaveLength(0);
    expect(result.status).toBe("crisis_redirect");
  });

  it("uses the existing safe fallback when the provider is not configured", async () => {
    const result = await generateDemoReflection(
      "Today was a little stressful, but I got through the main task.",
      "en",
      { providerFactory: async () => null },
    );

    expect(result).toMatchObject({
      status: "safe_fallback",
      policyDecision: "safe_fallback",
      reasonCodes: ["PROVIDER_NOT_CONFIGURED"],
    });
  });
});
