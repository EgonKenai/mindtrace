export const supportedLocales = ["zh-CN", "en", "ja", "es", "fr"] as const;

export type AppLocale = (typeof supportedLocales)[number];

export const defaultLocale: AppLocale = "zh-CN";

export const localeLabels: Record<AppLocale, string> = {
  "zh-CN": "\u4e2d\u6587",
  en: "English",
  ja: "\u65e5\u672c\u8a9e",
  es: "Espa\u00f1ol",
  fr: "Fran\u00e7ais",
};

export function isSupportedLocale(value: string): value is AppLocale {
  return supportedLocales.includes(value as AppLocale);
}
