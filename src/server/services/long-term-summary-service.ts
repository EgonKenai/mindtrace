import type {
  LongTermSummary,
  LongTermSummaryTag,
  LongTermSummaryWindow,
} from "@/features/long-term/model";
import type { JournalEventTagId } from "@/features/journal/model";
import type { AppLocale } from "@/i18n/config";
import { longTermSummaryQuerySchema } from "@/lib/validation/long-term";
import {
  listJournalSummaryRecords,
  type JournalSummaryRecord,
} from "@/server/repositories/journal-repository";
import { requireProductDataAccess } from "@/server/services/product-access-service";
import { buildRecentLocalDates } from "@/server/trends/aggregation";

const SUMMARY_SCHEMA_VERSION = 1;
const MAX_COMMON_TAGS = 5;
const NOTABLE_PATTERN_MESSAGES: Record<
  AppLocale,
  {
    default: string;
    highMood: string;
    highStress: string;
    manyMissingDays: string;
    shortSleep: string;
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

function averageMetric(
  records: JournalSummaryRecord[],
  metric: "energy" | "mood" | "sleepHours" | "sleepQuality" | "stress",
): number | null {
  if (records.length === 0) {
    return null;
  }

  return roundAverage(
    records.reduce((total, record) => total + record[metric], 0),
    records.length,
  );
}

function getMissingDays(
  localDates: string[],
  records: JournalSummaryRecord[],
): string[] {
  const recordedDates = new Set(records.map((record) => record.localDate));
  return localDates.filter((localDate) => !recordedDates.has(localDate));
}

function getMostCommonTags(
  records: JournalSummaryRecord[],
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
    .map(([tag, count]) => ({ count, tag }));
}

function buildNotablePatterns(input: {
  entryCount: number;
  locale: AppLocale;
  missingDays: string[];
  moodAverage: number | null;
  sleepAverage: number | null;
  stressAverage: number | null;
  summaryWindow: LongTermSummaryWindow;
}): string[] {
  if (input.entryCount === 0) {
    return [];
  }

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

export async function getLongTermSummary(
  userId: string | null | undefined,
  query: unknown,
  now = new Date(),
): Promise<LongTermSummary> {
  const context = await requireProductDataAccess(userId);
  const parsed = longTermSummaryQuerySchema.parse(query);
  const localDates = buildRecentLocalDates(
    now,
    context.timeZone,
    parsed.window,
  );
  const startDate = localDates[0];
  const endDate = localDates[localDates.length - 1];
  const records = await listJournalSummaryRecords(
    context.userId,
    startDate,
    endDate,
  );
  const entryCount = records.length;
  const missingDays = getMissingDays(localDates, records);
  const moodAverage = averageMetric(records, "mood");
  const stressAverage = averageMetric(records, "stress");
  const energyAverage = averageMetric(records, "energy");
  const sleepAverage = averageMetric(records, "sleepHours");
  const sleepQualityAverage = averageMetric(records, "sleepQuality");

  return {
    endDate,
    energyAverage,
    entryCount,
    generatedAt: now.toISOString(),
    missingDays,
    moodAverage,
    mostCommonTags: getMostCommonTags(records),
    notablePatterns: buildNotablePatterns({
      entryCount,
      locale: parsed.locale,
      missingDays,
      moodAverage,
      sleepAverage,
      stressAverage,
      summaryWindow: parsed.window,
    }),
    schemaVersion: SUMMARY_SCHEMA_VERSION,
    sleepAverage,
    sleepQualityAverage,
    startDate,
    status: entryCount > 0 ? "ready" : "insufficient_data",
    stressAverage,
    summaryWindow: parsed.window,
    timeZone: context.timeZone,
  };
}
