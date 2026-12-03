import "server-only";

import type { JournalEventTagId } from "@/features/journal/model";
import type {
  LongTermEventAttribution,
  LongTermPatternDiscovery,
  LongTermProvenStrategies,
  LongTermProvenStrategyItem,
  LongTermSleepComparison,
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
  type UserScope,
} from "@/server/data/contracts/shared";
import type {
  ChinaSuggestionOutcomeDetailsReader,
  SuggestionOutcomeDetailRecord,
} from "@/server/data/postgres/feedback-repository";
import type { JournalContext } from "@/server/journal/china-service";
import { buildRecentLocalDates } from "@/server/trends/aggregation";

const SUMMARY_SCHEMA_VERSION = 1 as const;
const MAX_COMMON_TAGS = 5;
const MIN_EVENT_TAG_OCCURRENCES = 2;
const SLEEP_SUFFICIENT_THRESHOLD_HOURS = 7.5;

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
  ja: {
    default:
      "この期間のサマリーには明確な偏りはまだ見られません。低リスクな振り返りの参考としてご活用ください。",
    highMood:
      "最近の気分スコアは比較的安定しているか高めに見える傾向があります。",
    highStress:
      "最近のストレススコアがやや高めに見えます。今後の観察ポイントとして意識してみてください。",
    manyMissingDays:
      "この期間は未記録の日が多いため、大まかな振り返りとしてご覧ください。",
    shortSleep:
      "最近の睡眠時間がやや短めに見える傾向があります。日中の状態との関係を観察してみてください。",
  },
  es: {
    default:
      "Este resumen aún no muestra un patrón concentrado claro. Puedes usarlo como referencia reflexiva de bajo riesgo.",
    highMood:
      "Las puntuaciones recientes de ánimo parecen relativamente estables o altas.",
    highStress:
      "Las puntuaciones recientes de estrés parecen algo elevadas; puede servir como señal a observar.",
    manyMissingDays:
      "Esta ventana tiene varios días sin registro, por lo que el resumen es solo una referencia general.",
    shortSleep:
      "La duración reciente del sueño parece algo corta; puedes observar cómo se relaciona con tu día.",
  },
  fr: {
    default:
      "Ce bilan ne montre pas encore de tendance marquée. Vous pouvez l'utiliser comme repère de réflexion à faible risque.",
    highMood:
      "Les notes d'humeur récentes semblent relativement stables ou plutôt élevées.",
    highStress:
      "Les notes de stress récentes semblent plutôt élevées ; cela peut être un point à continuer d'observer.",
    manyMissingDays:
      "Cette période comporte de nombreux jours sans entrée ; ce bilan reste donc très approximatif.",
    shortSleep:
      "La durée de sommeil récente semble un peu courte ; vous pouvez observer son lien avec votre état en journée.",
  },
};

function roundAverage(total: number, count: number): number {
  return Math.round((total / count) * 100) / 100;
}

function roundOneDecimal(value: number): number {
  const rounded = Math.round(value * 10) / 10;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function finiteAverageOneDecimal(
  records: readonly JournalSummaryRecord[],
  metric: "energy" | "mood" | "stress",
): number | null {
  let total = 0;
  let count = 0;
  for (const record of records) {
    const val = record[metric];
    if (typeof val === "number" && Number.isFinite(val)) {
      total += val;
      count += 1;
    }
  }
  if (count === 0) return null;
  return roundOneDecimal(total / count);
}

export function buildChinaPatternDiscovery(
  records: readonly JournalSummaryRecord[],
): LongTermPatternDiscovery {
  const baseMood = finiteAverageOneDecimal(records, "mood");
  const baseStress = finiteAverageOneDecimal(records, "stress");
  const baseEnergy = finiteAverageOneDecimal(records, "energy");

  const eventAttributions: LongTermEventAttribution[] = [];
  if (baseMood !== null && baseStress !== null && baseEnergy !== null) {
    const buckets = new Map<JournalEventTagId, JournalSummaryRecord[]>();
    for (const record of records) {
      const uniqueTags = new Set(record.eventTags);
      for (const tag of uniqueTags) {
        const list = buckets.get(tag);
        if (list) list.push(record);
        else buckets.set(tag, [record]);
      }
    }

    for (const [tag, tagRecords] of buckets.entries()) {
      if (tagRecords.length < MIN_EVENT_TAG_OCCURRENCES) continue;
      const moodAverage = finiteAverageOneDecimal(tagRecords, "mood");
      const stressAverage = finiteAverageOneDecimal(tagRecords, "stress");
      const energyAverage = finiteAverageOneDecimal(tagRecords, "energy");
      if (
        moodAverage === null ||
        stressAverage === null ||
        energyAverage === null
      ) {
        continue;
      }
      eventAttributions.push({
        tag,
        count: tagRecords.length,
        moodAverage,
        moodDelta: roundOneDecimal(moodAverage - baseMood),
        stressAverage,
        stressDelta: roundOneDecimal(stressAverage - baseStress),
        energyAverage,
        energyDelta: roundOneDecimal(energyAverage - baseEnergy),
      });
    }

    eventAttributions.sort((left, right) => {
      if (right.count !== left.count) return right.count - left.count;
      const leftMaxDelta = Math.max(
        Math.abs(left.moodDelta),
        Math.abs(left.stressDelta),
        Math.abs(left.energyDelta),
      );
      const rightMaxDelta = Math.max(
        Math.abs(right.moodDelta),
        Math.abs(right.stressDelta),
        Math.abs(right.energyDelta),
      );
      if (rightMaxDelta !== leftMaxDelta) return rightMaxDelta - leftMaxDelta;
      return left.tag.localeCompare(right.tag);
    });
  }

  let sleepComparison: LongTermSleepComparison | null = null;
  const sufficientSleep: JournalSummaryRecord[] = [];
  const insufficientSleep: JournalSummaryRecord[] = [];
  for (const record of records) {
    const hours = record.sleepHours;
    if (
      typeof hours !== "number" ||
      !Number.isFinite(hours) ||
      hours < 0 ||
      hours > 24
    ) {
      continue;
    }
    if (hours >= SLEEP_SUFFICIENT_THRESHOLD_HOURS) {
      sufficientSleep.push(record);
    } else {
      insufficientSleep.push(record);
    }
  }

  if (sufficientSleep.length >= 1 && insufficientSleep.length >= 1) {
    const sufficientEnergyAverage = finiteAverageOneDecimal(
      sufficientSleep,
      "energy",
    );
    const insufficientEnergyAverage = finiteAverageOneDecimal(
      insufficientSleep,
      "energy",
    );
    const sufficientMoodAverage = finiteAverageOneDecimal(
      sufficientSleep,
      "mood",
    );
    const insufficientMoodAverage = finiteAverageOneDecimal(
      insufficientSleep,
      "mood",
    );
    if (
      sufficientEnergyAverage !== null &&
      insufficientEnergyAverage !== null &&
      sufficientMoodAverage !== null &&
      insufficientMoodAverage !== null
    ) {
      sleepComparison = {
        thresholdHours: SLEEP_SUFFICIENT_THRESHOLD_HOURS,
        sufficientCount: sufficientSleep.length,
        insufficientCount: insufficientSleep.length,
        sufficientEnergyAverage,
        insufficientEnergyAverage,
        energyDelta: roundOneDecimal(
          sufficientEnergyAverage - insufficientEnergyAverage,
        ),
        sufficientMoodAverage,
        insufficientMoodAverage,
        moodDelta: roundOneDecimal(
          sufficientMoodAverage - insufficientMoodAverage,
        ),
      };
    }
  }

  return {
    baseMood,
    baseStress,
    baseEnergy,
    eventAttributions,
    sleepComparison,
  };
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
    patternDiscovery: buildChinaPatternDiscovery(inWindowRecords),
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

const PROVEN_EFFECTIVE_MIN_RATING = 4;

function normalizeStrategyText(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

function compareProvenStrategyItems(
  left: LongTermProvenStrategyItem,
  right: LongTermProvenStrategyItem,
): number {
  if (right.averageRating !== left.averageRating) {
    return right.averageRating - left.averageRating;
  }
  if (right.latestUpdatedAt !== left.latestUpdatedAt) {
    return right.latestUpdatedAt.localeCompare(left.latestUpdatedAt);
  }
  if (right.attemptCount !== left.attemptCount) {
    return right.attemptCount - left.attemptCount;
  }
  return left.suggestion.localeCompare(right.suggestion);
}

/**
 * Aggregates a user's saved suggestion feedback outcomes into two groups:
 * - effective: average helpfulnessRating >= 4
 * - lessEffective: average helpfulnessRating < 4 (<= 3 for single ratings)
 * Duplicate suggestion texts are merged with attempt count and 1-decimal average rating.
 */
export function buildChinaProvenStrategies(
  records: readonly SuggestionOutcomeDetailRecord[],
): LongTermProvenStrategies {
  interface MutableBucket {
    suggestion: string;
    attemptCount: number;
    ratingSum: number;
    latestRating: number;
    latestEntryId: string;
    latestLocalDate: string;
    latestUpdatedAt: string;
    latestNote: string | null;
    latestNoteUpdatedAt: string;
  }

  const buckets = new Map<string, MutableBucket>();
  let totalEvaluated = 0;

  for (const record of records) {
    if (!record.attempted) continue;
    const rating = record.helpfulnessRating;
    if (
      typeof rating !== "number" ||
      !Number.isFinite(rating) ||
      rating < 1 ||
      rating > 5
    ) {
      continue;
    }
    const suggestion = normalizeStrategyText(record.suggestion);
    if (suggestion.length === 0) continue;

    totalEvaluated += 1;
    const trimmedNote =
      typeof record.note === "string" && record.note.trim().length > 0
        ? record.note.trim()
        : null;

    const existing = buckets.get(suggestion);
    if (!existing) {
      buckets.set(suggestion, {
        suggestion,
        attemptCount: 1,
        ratingSum: rating,
        latestRating: rating,
        latestEntryId: record.entryId,
        latestLocalDate: record.localDate,
        latestUpdatedAt: record.updatedAt,
        latestNote: trimmedNote,
        latestNoteUpdatedAt: trimmedNote ? record.updatedAt : "",
      });
      continue;
    }

    existing.attemptCount += 1;
    existing.ratingSum += rating;
    if (record.updatedAt > existing.latestUpdatedAt) {
      existing.latestRating = rating;
      existing.latestEntryId = record.entryId;
      existing.latestLocalDate = record.localDate;
      existing.latestUpdatedAt = record.updatedAt;
    }
    if (
      trimmedNote &&
      (existing.latestNote === null ||
        record.updatedAt > existing.latestNoteUpdatedAt)
    ) {
      existing.latestNote = trimmedNote;
      existing.latestNoteUpdatedAt = record.updatedAt;
    }
  }

  const effective: LongTermProvenStrategyItem[] = [];
  const lessEffective: LongTermProvenStrategyItem[] = [];

  for (const bucket of buckets.values()) {
    const averageRating = roundOneDecimal(
      bucket.ratingSum / bucket.attemptCount,
    );
    const item: LongTermProvenStrategyItem = {
      suggestion: bucket.suggestion,
      attemptCount: bucket.attemptCount,
      averageRating,
      latestRating: bucket.latestRating,
      latestEntryId: bucket.latestEntryId,
      latestLocalDate: bucket.latestLocalDate,
      latestUpdatedAt: bucket.latestUpdatedAt,
      latestNote: bucket.latestNote,
    };
    if (averageRating >= PROVEN_EFFECTIVE_MIN_RATING) {
      effective.push(item);
    } else {
      lessEffective.push(item);
    }
  }

  effective.sort(compareProvenStrategyItems);
  lessEffective.sort(compareProvenStrategyItems);

  return {
    effective,
    lessEffective,
    totalEvaluated,
  };
}

export async function getChinaProvenStrategies(
  repository: ChinaSuggestionOutcomeDetailsReader,
  scope: UserScope,
): Promise<LongTermProvenStrategies> {
  const verifiedScope = userScopeSchema.parse(scope);
  const records = await repository.listSuggestionOutcomeDetails(verifiedScope);
  return buildChinaProvenStrategies(records);
}
