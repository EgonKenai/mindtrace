import type { AppLocale } from "@/i18n/config";

export const appMarkets = ["global", "cn"] as const;

export type AppMarket = (typeof appMarkets)[number];

export const feedbackSurveyUrl = "https://example.com/mindtrace-feedback";

const marketConfig = {
  global: {
    defaultLocale: "en",
    defaultTimeZone: "UTC",
    feedbackSurveyEnabled: false,
  },
  cn: {
    defaultLocale: "zh-CN",
    defaultTimeZone: "Asia/Shanghai",
    feedbackSurveyEnabled: true,
  },
} as const satisfies Record<
  AppMarket,
  {
    defaultLocale: AppLocale;
    defaultTimeZone: string;
    feedbackSurveyEnabled: boolean;
  }
>;

export function resolveAppMarket(value = process.env.APP_MARKET): AppMarket {
  if (value === undefined || value === "") {
    return "cn";
  }

  if (value === "global" || value === "cn") {
    return value;
  }

  throw new Error("APP_MARKET must be either global or cn.");
}

export function getMarketConfig(value = process.env.APP_MARKET) {
  const market = resolveAppMarket(value);

  return {
    market,
    ...marketConfig[market],
  };
}
