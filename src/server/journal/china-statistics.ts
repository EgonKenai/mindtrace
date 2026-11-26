import "server-only";
import { z } from "zod";
import type { JournalRepository } from "@/server/data/contracts/journal";
import {
  userScopeSchema,
  timeZoneSchema,
} from "@/server/data/contracts/shared";
import type { JournalContext } from "./china-service";
import {
  aggregateJournalTrends,
  buildRecentLocalDates,
} from "@/server/trends/aggregation";
import { TREND_METRIC_IDS } from "@/features/trends/model";

const query = z
  .object({ days: z.union([z.literal(7), z.literal(30)]) })
  .strict();
export async function chinaStatistics(
  repository: JournalRepository,
  trusted: JournalContext,
  input: unknown,
  now = new Date(),
) {
  const { days } = query.parse(input);
  const scope = userScopeSchema.parse(trusted.scope);
  const timeZone = timeZoneSchema.parse(trusted.timeZone);
  const dates = buildRecentLocalDates(now, timeZone, days * 2);
  // Summary projection includes every trend metric, without journal text or timestamps.
  // One scoped read also avoids inconsistent trend/summary reads during concurrent edits.
  const records = await repository.listSummaryRecords(
    scope,
    dates[0],
    dates.at(-1)!,
  );
  const period = (localDates: string[]) => {
    const selected = records.filter((r) => localDates.includes(r.localDate));
    const averages = Object.fromEntries(
      TREND_METRIC_IDS.map((metric) => [
        metric,
        selected.length
          ? Math.round(
              (selected.reduce((sum, r) => sum + r[metric], 0) /
                selected.length) *
                100,
            ) / 100
          : null,
      ]),
    ) as Record<(typeof TREND_METRIC_IDS)[number], number | null>;
    const tags = new Map<string, number>();
    for (const record of selected)
      for (const tag of record.eventTags)
        tags.set(tag, (tags.get(tag) ?? 0) + 1);
    return {
      entryCount: selected.length,
      recordedDays: new Set(selected.map((r) => r.localDate)).size,
      averages,
      tags: [...tags]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([tag, count]) => ({ tag, count })),
    };
  };
  const currentDates = dates.slice(days);
  const current = period(currentDates),
    previous = period(dates.slice(0, days));
  const changes = Object.fromEntries(
    TREND_METRIC_IDS.map((metric) => {
      const a = current.averages[metric],
        b = previous.averages[metric];
      return [
        metric,
        a === null || b === null ? null : Math.round((a - b) * 100) / 100,
      ];
    }),
  ) as typeof current.averages;
  return {
    days,
    timeZone,
    startDate: currentDates[0],
    endDate: currentDates.at(-1)!,
    current,
    previous,
    changes,
    daily: aggregateJournalTrends(currentDates, records),
    status:
      current.entryCount === 0
        ? "empty"
        : current.recordedDays < 2
          ? "insufficient"
          : "ready",
  };
}
export type ChinaStatistics = Awaited<ReturnType<typeof chinaStatistics>>;
