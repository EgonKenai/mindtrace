import "server-only";

import type { JournalEventTagId } from "@/features/journal/model";
import {
  CHINA_CORRELATION_PAIR_KEYS,
  CHINA_REPORT_MIN_CORRELATION_SAMPLES,
  CHINA_REPORT_MIN_ENTRY_DAYS,
  CHINA_REPORT_WINDOW_DAYS,
  chinaMonthlyReportStatisticsSchema,
  type ChinaCorrelationPairKey,
  type ChinaMonthlyReportStatistics,
  type ChinaReportCorrelationStat,
  type ChinaReportMethodOutcomeStat,
} from "@/lib/validation/china-reports-billing";
import type {
  JournalRepository,
  JournalSummaryRecord,
} from "@/server/data/contracts/journal";
import {
  localDateSchema,
  timeZoneSchema,
  userScopeSchema,
  type UserScope,
} from "@/server/data/contracts/shared";
import type { JournalContext } from "@/server/journal/china-service";
import { buildRecentLocalDates } from "@/server/trends/aggregation";

export interface MonthlyReportOutcomeInput {
  readonly suggestionKey: string;
  readonly attempted: boolean;
  readonly helpfulnessRating: number | null;
}

export interface MonthlyReportOutcomesReader {
  listOutcomesForWindow(
    scope: UserScope,
    periodStart: string,
    periodEnd: string,
  ): Promise<readonly MonthlyReportOutcomeInput[]>;
}

export interface ComputeMonthlyReportStatsOptions {
  readonly periodEnd?: string;
  readonly now?: Date;
}

export interface MonthlyReportStatsComputation {
  readonly statistics: ChinaMonthlyReportStatistics;
  readonly meetsMinimumDays: boolean;
  readonly requiredDays: typeof CHINA_REPORT_MIN_ENTRY_DAYS;
  readonly remainingDaysNeeded: number;
}

const MAX_STRESS_TAGS = 5;
const MAX_METHOD_OUTCOMES = 10;
const MIN_METHOD_TRIED_EVIDENCE = 2;

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function shiftLocalDate(localDate: string, days: number): string {
  const [year, month, day] = localDate.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function build30DayWindow(
  timeZone: string,
  options?: ComputeMonthlyReportStatsOptions,
): string[] {
  if (options?.periodEnd) {
    const endDate = localDateSchema.parse(options.periodEnd);
    return Array.from({ length: CHINA_REPORT_WINDOW_DAYS }, (_, index) =>
      shiftLocalDate(endDate, index - CHINA_REPORT_WINDOW_DAYS + 1),
    );
  }
  return buildRecentLocalDates(
    options?.now ?? new Date(),
    timeZone,
    CHINA_REPORT_WINDOW_DAYS,
  );
}

function averageMetric(
  records: readonly JournalSummaryRecord[],
  metric: "mood" | "stress" | "energy" | "sleepHours" | "sleepQuality",
): number | null {
  if (records.length === 0) return null;
  const total = records.reduce((sum, item) => sum + item[metric], 0);
  return round2(total / records.length);
}

interface DailyMetricPoint {
  readonly localDate: string;
  readonly mood: number;
  readonly stress: number;
  readonly energy: number;
  readonly sleepHours: number;
  readonly sleepQuality: number;
}

function buildDailyMetricPoints(
  records: readonly JournalSummaryRecord[],
): DailyMetricPoint[] {
  const grouped = new Map<string, JournalSummaryRecord[]>();
  for (const record of records) {
    const bucket = grouped.get(record.localDate);
    if (bucket) {
      bucket.push(record);
    } else {
      grouped.set(record.localDate, [record]);
    }
  }

  return [...grouped.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([localDate, items]) => ({
      localDate,
      mood: averageMetric(items, "mood") as number,
      stress: averageMetric(items, "stress") as number,
      energy: averageMetric(items, "energy") as number,
      sleepHours: averageMetric(items, "sleepHours") as number,
      sleepQuality: averageMetric(items, "sleepQuality") as number,
    }));
}

function computeTopStressTags(
  records: readonly JournalSummaryRecord[],
): ChinaMonthlyReportStatistics["topStressTags"] {
  const stats = new Map<
    JournalEventTagId,
    { count: number; totalStress: number }
  >();

  for (const record of records) {
    for (const tag of record.eventTags) {
      const current = stats.get(tag) ?? { count: 0, totalStress: 0 };
      current.count += 1;
      current.totalStress += record.stress;
      stats.set(tag, current);
    }
  }

  return [...stats.entries()]
    .map(([tag, value]) => ({
      tag,
      count: value.count,
      avgStress: round2(value.totalStress / value.count),
    }))
    .sort((left, right) => {
      if (right.avgStress !== left.avgStress) {
        return right.avgStress - left.avgStress;
      }
      if (right.count !== left.count) {
        return right.count - left.count;
      }
      return left.tag.localeCompare(right.tag);
    })
    .slice(0, MAX_STRESS_TAGS);
}

function computePearsonCorrelation(
  xs: readonly number[],
  ys: readonly number[],
): number | null {
  const n = xs.length;
  if (n < CHINA_REPORT_MIN_CORRELATION_SAMPLES || n !== ys.length) {
    return null;
  }

  const meanX = xs.reduce((sum, x) => sum + x, 0) / n;
  const meanY = ys.reduce((sum, y) => sum + y, 0) / n;

  let cov = 0;
  let varX = 0;
  let varY = 0;
  for (let i = 0; i < n; i += 1) {
    const dx = xs[i] - meanX;
    const dy = ys[i] - meanY;
    cov += dx * dy;
    varX += dx * dx;
    varY += dy * dy;
  }

  if (varX <= 1e-9 || varY <= 1e-9) {
    return null;
  }
  return cov / Math.sqrt(varX * varY);
}

const CORRELATION_EXTRACTORS: Readonly<
  Record<
    ChinaCorrelationPairKey,
    readonly [
      (point: DailyMetricPoint) => number,
      (point: DailyMetricPoint) => number,
    ]
  >
> = {
  sleep_hours_vs_mood: [(p) => p.sleepHours, (p) => p.mood],
  sleep_hours_vs_stress: [(p) => p.sleepHours, (p) => p.stress],
  sleep_quality_vs_mood: [(p) => p.sleepQuality, (p) => p.mood],
  sleep_quality_vs_energy: [(p) => p.sleepQuality, (p) => p.energy],
  stress_vs_mood: [(p) => p.stress, (p) => p.mood],
  stress_vs_energy: [(p) => p.stress, (p) => p.energy],
};

function computeCorrelations(
  dailyPoints: readonly DailyMetricPoint[],
): ChinaReportCorrelationStat[] {
  const sampleCount = dailyPoints.length;

  return CHINA_CORRELATION_PAIR_KEYS.map((pairKey) => {
    if (sampleCount < CHINA_REPORT_MIN_CORRELATION_SAMPLES) {
      return {
        pairKey,
        sampleCount,
        direction: "insufficient",
        strength: "insufficient",
        nonCausalNote: `当前有效样本为 ${sampleCount} 天（少于 ${CHINA_REPORT_MIN_CORRELATION_SAMPLES} 天门槛），暂不推断统计关联，且相关性不代表因果关系。`,
      };
    }

    const [getX, getY] = CORRELATION_EXTRACTORS[pairKey];
    const r = computePearsonCorrelation(
      dailyPoints.map(getX),
      dailyPoints.map(getY),
    );

    if (r === null) {
      return {
        pairKey,
        sampleCount,
        direction: "insufficient",
        strength: "insufficient",
        nonCausalNote: `样本数为 ${sampleCount} 天，但记录数值波动不足以计算关联，且相关性不代表因果关系。`,
      };
    }

    const absR = Math.abs(r);
    if (absR < 0.2) {
      return {
        pairKey,
        sampleCount,
        direction: "mixed",
        strength: "weak",
        nonCausalNote: `样本数为 ${sampleCount} 天，记录未呈现单一方向共变；相关性不代表因果关系。`,
      };
    }

    return {
      pairKey,
      sampleCount,
      direction: r > 0 ? "positive" : "negative",
      strength: absR >= 0.45 ? "moderate" : "weak",
      nonCausalNote: `样本数为 ${sampleCount} 天，仅反映记录中可能一起变化；相关性不代表因果关系。`,
    };
  });
}

function aggregateMethodOutcomes(
  outcomes: readonly MonthlyReportOutcomeInput[],
): ChinaReportMethodOutcomeStat[] {
  const buckets = new Map<
    string,
    {
      triedCount: number;
      skippedCount: number;
      ratingSum: number;
      ratingCount: number;
    }
  >();

  for (const outcome of outcomes) {
    const key = outcome.suggestionKey.trim();
    if (!key) continue;
    const current = buckets.get(key) ?? {
      triedCount: 0,
      skippedCount: 0,
      ratingSum: 0,
      ratingCount: 0,
    };
    if (outcome.attempted) {
      current.triedCount += 1;
      if (
        typeof outcome.helpfulnessRating === "number" &&
        Number.isFinite(outcome.helpfulnessRating) &&
        outcome.helpfulnessRating >= 1 &&
        outcome.helpfulnessRating <= 5
      ) {
        current.ratingSum += outcome.helpfulnessRating;
        current.ratingCount += 1;
      }
    } else {
      current.skippedCount += 1;
    }
    buckets.set(key, current);
  }

  return [...buckets.entries()]
    .map(([suggestionKey, value]): ChinaReportMethodOutcomeStat => {
      const avgHelpfulness =
        value.triedCount > 0 && value.ratingCount > 0
          ? round2(value.ratingSum / value.ratingCount)
          : null;

      let evidenceLevel: ChinaReportMethodOutcomeStat["evidenceLevel"] =
        "insufficient";
      if (
        value.triedCount >= MIN_METHOD_TRIED_EVIDENCE &&
        avgHelpfulness !== null
      ) {
        if (avgHelpfulness >= 3.8) {
          evidenceLevel = "helpful";
        } else if (avgHelpfulness <= 2.4) {
          evidenceLevel = "unhelpful";
        } else {
          evidenceLevel = "mixed";
        }
      }

      return {
        suggestionKey,
        triedCount: value.triedCount,
        skippedCount: value.skippedCount,
        avgHelpfulness,
        evidenceLevel,
      };
    })
    .sort((left, right) => {
      if (right.triedCount !== left.triedCount) {
        return right.triedCount - left.triedCount;
      }
      if (right.skippedCount !== left.skippedCount) {
        return right.skippedCount - left.skippedCount;
      }
      return left.suggestionKey.localeCompare(right.suggestionKey);
    })
    .slice(0, MAX_METHOD_OUTCOMES);
}

/**
 * Deterministic 30-day statistics aggregator for China PostgreSQL monthly reports.
 * Strictly reads summary metrics & optional structured outcomes; never reads journal notes.
 */
export async function computeChinaMonthlyReportStatistics(
  journalRepository: Pick<JournalRepository, "listSummaryRecords">,
  trusted: JournalContext,
  options?: ComputeMonthlyReportStatsOptions,
  outcomesReader?: MonthlyReportOutcomesReader,
): Promise<MonthlyReportStatsComputation> {
  const scope = userScopeSchema.parse(trusted.scope);
  const timeZone = timeZoneSchema.parse(trusted.timeZone);
  const localDates = build30DayWindow(timeZone, options);
  const periodStart = localDates[0];
  const periodEnd = localDates[localDates.length - 1];

  const [records, outcomes] = await Promise.all([
    journalRepository.listSummaryRecords(scope, periodStart, periodEnd),
    outcomesReader
      ? outcomesReader.listOutcomesForWindow(scope, periodStart, periodEnd)
      : Promise.resolve([]),
  ]);

  const inWindowRecords = records.filter(
    (record) =>
      record.localDate >= periodStart && record.localDate <= periodEnd,
  );
  const dailyPoints = buildDailyMetricPoints(inWindowRecords);
  const entryDayCount = dailyPoints.length;
  const entryCount = inWindowRecords.length;
  const missingDayCount = CHINA_REPORT_WINDOW_DAYS - entryDayCount;

  const statistics = chinaMonthlyReportStatisticsSchema.parse({
    windowDays: CHINA_REPORT_WINDOW_DAYS,
    periodStart,
    periodEnd,
    timeZone,
    entryDayCount,
    entryCount,
    missingDayCount,
    averages: {
      mood: averageMetric(inWindowRecords, "mood"),
      stress: averageMetric(inWindowRecords, "stress"),
      energy: averageMetric(inWindowRecords, "energy"),
      sleepHours: averageMetric(inWindowRecords, "sleepHours"),
      sleepQuality: averageMetric(inWindowRecords, "sleepQuality"),
    },
    topStressTags: computeTopStressTags(inWindowRecords),
    correlations: computeCorrelations(dailyPoints),
    methodOutcomes: aggregateMethodOutcomes(outcomes),
  });

  const meetsMinimumDays = entryDayCount >= CHINA_REPORT_MIN_ENTRY_DAYS;
  const remainingDaysNeeded = Math.max(
    0,
    CHINA_REPORT_MIN_ENTRY_DAYS - entryDayCount,
  );

  return {
    statistics,
    meetsMinimumDays,
    requiredDays: CHINA_REPORT_MIN_ENTRY_DAYS,
    remainingDaysNeeded,
  };
}
