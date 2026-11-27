import "server-only";

import type { JournalEventTagId } from "@/features/journal/model";
import type {
  LongTermSummary,
  LongTermSummaryTag,
  LongTermSummaryWindow,
} from "@/features/long-term/model";
import type { AppLocale } from "@/i18n/config";
import {
  chinaLongTermSummarySnapshotSchema,
  longTermSummaryQuerySchema,
  type ChinaLongTermSummarySnapshot,
} from "@/lib/validation/china-long-term-plans";
import type {
  JournalRepository,
  JournalSummaryRecord,
} from "@/server/data/contracts/journal";
import {
  timeZoneSchema,
  userScopeSchema,
} from "@/server/data/contracts/shared";
import type { JournalContext } from "@/server/journal/china-service";
import { buildRecentLocalDates } from "@/server/trends/aggregation";

const SUMMARY_SCHEMA_VERSION = 1 as const;
const MAX_COMMON_TAGS = 5;

const NOTABLE_PATTERN_MESSAGES: Record<
  AppLocale,
  {
    readonly default: string;
    readonly highMood: string;
    readonly highStress: string;
    readonly manyMissingDays: string;
    readonly shortSleep: string;
  }
> = {
  "zh-CN": {
    default: "当前摘要没有显示明显集中趋势，可以把它作为低风险回顾参考。",
    highMood: "最近记录里的心情评分整体可能比较稳定或偏高。",
    highStress: "最近记录里的压力评分看起来偏高，可以作为后续观察的信号。",
    manyMissingDays: "这个窗口内缺失日期较多，摘要只适合作为很粗略的回顾。",
    shortSleep:
      "最近记录里的睡眠时长可能偏短，可以继续观察它和白天状态的关系。",
  },
  en: {
    default:
      "This summary does not show a clear concentrated pattern yet. You can use it as a low-risk reflection reference.",
    highMood:
      "Recent mood scores may look relatively stable or on the higher side.",
    highStress:
      "Recent stress scores may look on the higher side. You can keep observing this as a signal.",
    manyMissingDays:
      "This window has many missing dates, so the summary is best used as a very rough review.",
    shortSleep:
      "Recent sleep duration may be on the shorter side. You can keep observing how it relates to daytime state.",
  },
};

function roundAverage(total: number, count: number): number {
  return Math.round((total / count) * 100) / 100;
}

function averageMetric(
  records: readonly JournalSummaryRecord[],
  metric: "energy" | "mood" | "sleepHours" | "sleepQuality" | "stress",
): number | null {
  if (records.length === 0) return null;
  const total = records.reduce((sum, record) => sum + record[metric], 0);
  return roundAverage(total, records.length);
}

function getMissingDays(
  localDates: readonly string[],
  records: readonly JournalSummaryRecord[],
): string[] {
  const recordedDates = new Set(records.map((record) => record.localDate));
  return localDates.filter((localDate) => !recordedDates.has(localDate));
}

function getMostCommonTags(
  records: readonly JournalSummaryRecord[],
): LongTermSummaryTag[] {
  const counts = new Map<JournalEventTagId, number>();

  for (const record of records) {
    for (const tag of record.eventTags) {
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }

  return [...counts.entries()]
    .sort(([leftTag, leftCount], [rightTag, rightCount]) => {
      if (rightCount !== leftCount) {
        return rightCount - leftCount;
      }
      return leftTag.localeCompare(rightTag);
    })
    .slice(0, MAX_COMMON_TAGS)
    .map(([tag, count]) => ({ tag, count }));
}

function buildNotablePatterns(input: {
  readonly entryCount: number;
  readonly locale: AppLocale;
  readonly missingDays: readonly string[];
  readonly moodAverage: number | null;
  readonly sleepAverage: number | null;
  readonly stressAverage: number | null;
  readonly summaryWindow: LongTermSummaryWindow;
}): string[] {
  if (input.entryCount === 0) return [];

  const messages = NOTABLE_PATTERN_MESSAGES[input.locale];
  const patterns: string[] = [];

  if (input.stressAverage !== null && input.stressAverage >= 7) {
    patterns.push(messages.highStress);
  }
  if (input.moodAverage !== null && input.moodAverage >= 7) {
    patterns.push(messages.highMood);
  }
  if (input.sleepAverage !== null && input.sleepAverage < 6) {
    patterns.push(messages.shortSleep);
  }
  if (input.missingDays.length > Math.floor(input.summaryWindow / 2)) {
    patterns.push(messages.manyMissingDays);
  }
  if (patterns.length === 0) {
    patterns.push(messages.default);
  }

  return patterns;
}

/**
 * Deterministic 7/14/30-day long-term summary over China PostgreSQL journal summary records.
 * Uses only the account's IANA time zone and saved localDate; never reads journal note text.
 */
export async function getChinaLongTermSummary(
  repository: Pick<JournalRepository, "listSummaryRecords">,
  trusted: JournalContext,
  query: unknown,
  now = new Date(),
): Promise<LongTermSummary> {
  const scope = userScopeSchema.parse(trusted.scope);
  const timeZone = timeZoneSchema.parse(trusted.timeZone);
  const parsed = longTermSummaryQuerySchema.parse(query);

  const localDates = buildRecentLocalDates(now, timeZone, parsed.window);
  const startDate = localDates[0];
  const endDate = localDates[localDates.length - 1];

  const records = await repository.listSummaryRecords(
    scope,
    startDate,
    endDate,
  );
  const inWindowRecords = records.filter(
    (record) => record.localDate >= startDate && record.localDate <= endDate,
  );

  const entryCount = inWindowRecords.length;
  const missingDays = getMissingDays(localDates, inWindowRecords);
  const moodAverage = averageMetric(inWindowRecords, "mood");
  const stressAverage = averageMetric(inWindowRecords, "stress");
  const energyAverage = averageMetric(inWindowRecords, "energy");
  const sleepAverage = averageMetric(inWindowRecords, "sleepHours");
  const sleepQualityAverage = averageMetric(inWindowRecords, "sleepQuality");

  return {
    schemaVersion: SUMMARY_SCHEMA_VERSION,
    status: entryCount > 0 ? "ready" : "insufficient_data",
    summaryWindow: parsed.window,
    timeZone,
    startDate,
    endDate,
    generatedAt: now.toISOString(),
    entryCount,
    moodAverage,
    stressAverage,
    energyAverage,
    sleepAverage,
    sleepQualityAverage,
    mostCommonTags: getMostCommonTags(inWindowRecords),
    notablePatterns: buildNotablePatterns({
      entryCount,
      locale: parsed.locale,
      missingDays,
      moodAverage,
      sleepAverage,
      stressAverage,
      summaryWindow: parsed.window,
    }),
    missingDays,
  };
}

export function toChinaLongTermSummarySnapshot(
  summary: LongTermSummary,
): ChinaLongTermSummarySnapshot {
  return chinaLongTermSummarySnapshotSchema.parse({
    summaryWindow: summary.summaryWindow,
    startDate: summary.startDate,
    endDate: summary.endDate,
    entryCount: summary.entryCount,
    moodAverage: summary.moodAverage,
    stressAverage: summary.stressAverage,
    energyAverage: summary.energyAverage,
    sleepAverage: summary.sleepAverage,
    sleepQualityAverage: summary.sleepQualityAverage,
    mostCommonTags: summary.mostCommonTags,
    notablePatterns: summary.notablePatterns,
    missingDays: summary.missingDays,
  });
}
