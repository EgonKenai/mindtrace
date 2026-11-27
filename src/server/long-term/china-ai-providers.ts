import "server-only";

import type { ProviderLongTermInsightOutput } from "@/lib/validation/long-term-insights";
import type { ProviderPlanSuggestionOutput } from "@/lib/validation/plan-suggestions";
import {
  UnconfiguredAiLongTermInsightProvider,
  type AiLongTermInsightProvider,
  type AiLongTermInsightProviderInput,
  type AiLongTermInsightProviderOptions,
} from "@/server/ai/long-term-insight-provider";
import {
  UnconfiguredAiPlanSuggestionProvider,
  type AiPlanSuggestionProvider,
  type AiPlanSuggestionProviderInput,
  type AiPlanSuggestionProviderOptions,
} from "@/server/ai/plan-suggestion-provider";
import {
  QwenAiLongTermInsightProvider,
  QwenAiPlanSuggestionProvider,
} from "@/server/ai/qwen-provider";

export interface ChinaLongTermAiProviderConfig {
  readonly apiKey: string;
  readonly baseUrl: string;
  readonly model: string;
  readonly fetcher?: typeof fetch;
  readonly maxAttempts?: 1 | 2;
}

export interface ChinaPlanSuggestionProvider extends AiPlanSuggestionProvider {
  readonly modelVersion: string;
}

export interface ChinaLongTermInsightProvider extends AiLongTermInsightProvider {
  readonly modelVersion: string;
}

class ConfiguredChinaPlanSuggestionProvider implements ChinaPlanSuggestionProvider {
  readonly providerType: string;
  readonly modelVersion: string;
  private readonly inner: AiPlanSuggestionProvider;

  constructor(inner: AiPlanSuggestionProvider, modelVersion: string) {
    this.inner = inner;
    this.providerType = inner.providerType;
    this.modelVersion = modelVersion;
  }

  generatePlanSuggestion(
    input: AiPlanSuggestionProviderInput,
    options: AiPlanSuggestionProviderOptions,
  ): Promise<unknown> {
    return this.inner.generatePlanSuggestion(input, options);
  }
}

class ConfiguredChinaLongTermInsightProvider implements ChinaLongTermInsightProvider {
  readonly providerType: string;
  readonly modelVersion: string;
  private readonly inner: AiLongTermInsightProvider;

  constructor(inner: AiLongTermInsightProvider, modelVersion: string) {
    this.inner = inner;
    this.providerType = inner.providerType;
    this.modelVersion = modelVersion;
  }

  generateLongTermInsight(
    input: AiLongTermInsightProviderInput,
    options: AiLongTermInsightProviderOptions,
  ): Promise<unknown> {
    return this.inner.generateLongTermInsight(input, options);
  }
}

/**
 * Explicit server composition only; never performs network I/O when config is null
 * or when a fake/mock fetcher is injected for offline tests.
 */
export function createChinaPlanSuggestionProvider(
  config: ChinaLongTermAiProviderConfig | null,
): ChinaPlanSuggestionProvider {
  if (!config) {
    return new ConfiguredChinaPlanSuggestionProvider(
      new UnconfiguredAiPlanSuggestionProvider(),
      "unconfigured",
    );
  }

  return new ConfiguredChinaPlanSuggestionProvider(
    new QwenAiPlanSuggestionProvider({
      apiKey: config.apiKey,
      baseUrl: config.baseUrl,
      model: config.model,
      fetcher: config.fetcher,
      maxAttempts: config.maxAttempts ?? 1,
    }),
    config.model,
  );
}

/**
 * Explicit server composition only; never performs network I/O when config is null
 * or when a fake/mock fetcher is injected for offline tests.
 */
export function createChinaLongTermInsightProvider(
  config: ChinaLongTermAiProviderConfig | null,
): ChinaLongTermInsightProvider {
  if (!config) {
    return new ConfiguredChinaLongTermInsightProvider(
      new UnconfiguredAiLongTermInsightProvider(),
      "unconfigured",
    );
  }

  return new ConfiguredChinaLongTermInsightProvider(
    new QwenAiLongTermInsightProvider({
      apiKey: config.apiKey,
      baseUrl: config.baseUrl,
      model: config.model,
      fetcher: config.fetcher,
      maxAttempts: config.maxAttempts ?? 1,
    }),
    config.model,
  );
}

export class FakeChinaPlanSuggestionProvider implements ChinaPlanSuggestionProvider {
  readonly providerType = "fake_china_long_term";
  readonly modelVersion: string;
  private readonly handler?: (
    input: AiPlanSuggestionProviderInput,
    options: AiPlanSuggestionProviderOptions,
  ) => Promise<unknown> | unknown;

  constructor(options?: {
    readonly modelVersion?: string;
    readonly handler?: (
      input: AiPlanSuggestionProviderInput,
      options: AiPlanSuggestionProviderOptions,
    ) => Promise<unknown> | unknown;
  }) {
    this.modelVersion = options?.modelVersion ?? "fake-plan-suggestion-v1";
    this.handler = options?.handler;
  }

  async generatePlanSuggestion(
    input: AiPlanSuggestionProviderInput,
    options: AiPlanSuggestionProviderOptions,
  ): Promise<unknown> {
    if (this.handler) {
      return await this.handler(input, options);
    }

    const topTags = input.summary.mostCommonTags
      .slice(0, 2)
      .map((item) => item.tag);

    if (input.locale === "en") {
      const output: ProviderPlanSuggestionOutput = {
        title: "Gentle routine check-in draft",
        description:
          "Based on your recent aggregate summary, you could consider a light, optional routine over the next few days.",
        rationale:
          "Your recent summary may reflect shifts in daily rhythm; this draft is only an optional starting point.",
        linkedTags: topTags,
        suggestedActions: [
          {
            title: "Consider a 10-minute evening wind-down",
            description:
              "If you want, you might set aside a brief quiet moment before rest.",
            linkedTags: topTags.slice(0, 1),
            suggestedDueInDays: 2,
          },
        ],
      };
      return output;
    }

    const output: ProviderPlanSuggestionOutput = {
      title: "温和节奏调整草稿",
      description:
        "结合近期汇总数据，如果你愿意，可以考虑在接下来几天尝试一个低负担的小节奏。",
      rationale:
        "近期汇总看起来存在一定波动，这份草稿仅作为可选参考，不会自动生效。",
      linkedTags: topTags,
      suggestedActions: [
        {
          title: "睡前预留 10 分钟安静缓冲",
          description: "如果你愿意，可以考虑在休息前放下屏幕做短暂放松。",
          linkedTags: topTags.slice(0, 1),
          suggestedDueInDays: 2,
        },
      ],
    };
    return output;
  }
}

export class FakeChinaLongTermInsightProvider implements ChinaLongTermInsightProvider {
  readonly providerType = "fake_china_long_term";
  readonly modelVersion: string;
  private readonly handler?: (
    input: AiLongTermInsightProviderInput,
    options: AiLongTermInsightProviderOptions,
  ) => Promise<unknown> | unknown;

  constructor(options?: {
    readonly modelVersion?: string;
    readonly handler?: (
      input: AiLongTermInsightProviderInput,
      options: AiLongTermInsightProviderOptions,
    ) => Promise<unknown> | unknown;
  }) {
    this.modelVersion = options?.modelVersion ?? "fake-long-term-insight-v1";
    this.handler = options?.handler;
  }

  async generateLongTermInsight(
    input: AiLongTermInsightProviderInput,
    options: AiLongTermInsightProviderOptions,
  ): Promise<unknown> {
    if (this.handler) {
      return await this.handler(input, options);
    }

    const topTags = input.summary.mostCommonTags
      .slice(0, 2)
      .map((item) => item.tag);

    if (input.locale === "en") {
      const output: ProviderLongTermInsightOutput = {
        title: `${input.summary.summaryWindow}-day reflection summary draft`,
        overview:
          "This aggregate summary may help you notice gentle patterns across recent records without drawing conclusions.",
        patterns: [
          {
            title: "Recent recording rhythm",
            description:
              "Your recent entries could suggest recurring daily themes worth observing over time.",
            confidence: "low",
            relatedTags: topTags,
          },
        ],
        strengths: [
          "You kept recording consistently enough to build a multi-day overview.",
        ],
        watchPoints: [
          "Missing days may make short-window averages look more variable than usual.",
        ],
        gentleSuggestions: [
          {
            title: "Keep a brief check-in pace",
            description:
              "If you want, you might continue short low-effort check-ins to observe trends.",
            riskLevel: "low",
            suggestedActionType: "reflection",
          },
        ],
        planSuggestionRefs: [],
      };
      return output;
    }

    const output: ProviderLongTermInsightOutput = {
      title: `近 ${input.summary.summaryWindow} 天回顾洞察草稿`,
      overview:
        "这份基于汇总数据的回顾看起来能帮助你温和地观察近期变化，仅作自我记录参考。",
      patterns: [
        {
          title: "近期记录节奏观察",
          description:
            "近期汇总里出现了一些高频标签，也许可以作为后续继续观察的线索。",
          confidence: "low",
          relatedTags: topTags,
        },
      ],
      strengths: ["你持续完成了多日记录，这为阶段性回顾提供了基础。"],
      watchPoints: ["窗口内的空白日期可能会让均值看起来波动更明显。"],
      gentleSuggestions: [
        {
          title: "保持低负担记录节奏",
          description:
            "如果你愿意，可以考虑继续用简短方式记录日常状态，慢慢观察变化。",
          riskLevel: "low",
          suggestedActionType: "reflection",
        },
      ],
      planSuggestionRefs: [],
    };
    return output;
  }
}
