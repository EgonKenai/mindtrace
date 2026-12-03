import type { AppLocale } from "@/i18n/config";

const commonTimeZones = [
  "Asia/Shanghai",
  "Asia/Hong_Kong",
  "Asia/Taipei",
  "Asia/Tokyo",
  "Asia/Singapore",
  "UTC",
] as const;

const knownLabels: Record<AppLocale, Record<string, string>> = {
  "zh-CN": {
    "Asia/Shanghai": "中国标准时间（UTC+8）",
    "Asia/Hong_Kong": "香港时间（UTC+8）",
    "Asia/Taipei": "台北时间（UTC+8）",
    "Asia/Tokyo": "日本标准时间（UTC+9）",
    "Asia/Singapore": "新加坡时间（UTC+8）",
    UTC: "协调世界时（UTC）",
  },
  en: {
    "Asia/Shanghai": "China Standard Time (UTC+8)",
    "Asia/Hong_Kong": "Hong Kong Time (UTC+8)",
    "Asia/Taipei": "Taipei Time (UTC+8)",
    "Asia/Tokyo": "Japan Standard Time (UTC+9)",
    "Asia/Singapore": "Singapore Time (UTC+8)",
    UTC: "Coordinated Universal Time (UTC)",
  },
  ja: {
    "Asia/Shanghai": "中国標準時（UTC+8）",
    "Asia/Hong_Kong": "香港時間（UTC+8）",
    "Asia/Taipei": "台北時間（UTC+8）",
    "Asia/Tokyo": "日本標準時（UTC+9）",
    "Asia/Singapore": "シンガポール標準時（UTC+8）",
    UTC: "協定世界時（UTC）",
  },
  es: {
    "Asia/Shanghai": "Hora estándar de China (UTC+8)",
    "Asia/Hong_Kong": "Hora de Hong Kong (UTC+8)",
    "Asia/Taipei": "Hora de Taipéi (UTC+8)",
    "Asia/Tokyo": "Hora estándar de Japón (UTC+9)",
    "Asia/Singapore": "Hora de Singapur (UTC+8)",
    UTC: "Tiempo universal coordinado (UTC)",
  },
  fr: {
    "Asia/Shanghai": "Heure normale de Chine (UTC+8)",
    "Asia/Hong_Kong": "Heure de Hong Kong (UTC+8)",
    "Asia/Taipei": "Heure de Taipei (UTC+8)",
    "Asia/Tokyo": "Heure normale du Japon (UTC+9)",
    "Asia/Singapore": "Heure de Singapour (UTC+8)",
    UTC: "Temps universel coordonné (UTC)",
  },
};

export function resolveInitialTimeZone(
  detectedTimeZone: string | undefined,
  fallbackTimeZone: string,
): string {
  return detectedTimeZone?.trim() || fallbackTimeZone;
}

export function getOnboardingTimeZones(initialTimeZone: string): string[] {
  return [...new Set([initialTimeZone, ...commonTimeZones])];
}

export function formatTimeZoneLabel(
  timeZone: string,
  locale: AppLocale,
): string {
  const knownLabel = knownLabels[locale][timeZone];

  if (knownLabel) {
    return knownLabel;
  }

  try {
    const timeZoneName = new Intl.DateTimeFormat(locale, {
      timeZone,
      timeZoneName: "long",
    })
      .formatToParts(new Date("2024-01-15T12:00:00Z"))
      .find((part) => part.type === "timeZoneName")?.value;

    return timeZoneName || timeZone;
  } catch {
    return timeZone;
  }
}
