import { describe, expect, it, vi } from "vitest";

import { CHINA_REPORT_MIN_ENTRY_DAYS } from "@/lib/validation/china-reports-billing";
import type { JournalSummaryRecord } from "@/server/data/contracts/journal";
import { userScopeSchema } from "@/server/data/contracts/shared";
import { computeChinaMonthlyReportStatistics } from "@/server/reports/china-monthly-report-stats-service";

const scopeA = userScopeSchema.parse({ appUserId: "fictional-user-a" });

function makeSummaryRecord(
  localDate: string,
  overrides: Partial<JournalSummaryRecord> = {},
): JournalSummaryRecord {
  return {
    localDate,
    mood: 6,
    stress: 5,
    energy: 6,
    sleepHours: 7,
    sleepQuality: 6,
    eventTags: ["work"],
    ...overrides,
  };
}

function shiftDate(base: string, days: number): string {
  const [y, m, d] = base.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

describe("computeChinaMonthlyReportStatistics (offline)", () => {
  it("enforces the 14-day threshold, counts distinct local days, and excludes out-of-window records", async () => {
    // 13 distinct days inside window + 2nd entry on same day (14 entries total, still only 13 days) + 1 out-of-window record.
    const records: JournalSummaryRecord[] = [];
    for (let i = 0; i < 13; i += 1) {
      records.push(makeSummaryRecord(shiftDate("2026-10-29", i)));
    }
    records.push(makeSummaryRecord("2026-10-29", { mood: 8, stress: 3 }));
    records.push(makeSummaryRecord("2026-10-28", { mood: 9 })); // outside 30-day window

    const listSummaryRecords = vi.fn(async () => records);

    const result = await computeChinaMonthlyReportStatistics(
      { listSummaryRecords },
      { scope: scopeA, timeZone: "Asia/Shanghai" },
      { periodEnd: "2026-11-27" },
    );

    expect(listSummaryRecords).toHaveBeenCalledWith(
      scopeA,
      "2026-10-29",
      "2026-11-27",
    );
    expect(result.statistics.periodStart).toBe("2026-10-29");
    expect(result.statistics.periodEnd).toBe("2026-11-27");
    expect(result.statistics.entryDayCount).toBe(13);
    expect(result.statistics.entryCount).toBe(14);
    expect(result.statistics.missingDayCount).toBe(17);
    expect(result.meetsMinimumDays).toBe(false);
    expect(result.requiredDays).toBe(CHINA_REPORT_MIN_ENTRY_DAYS);
    expect(result.remainingDaysNeeded).toBe(1);
  });

  it("computes deterministic non-causal correlations, top stress tags, and structured method outcomes when >= 14 days", async () => {
    // 16 days where higher sleepHours correlates positively with mood and negatively with stress.
    const records: JournalSummaryRecord[] = Array.from(
      { length: 16 },
      (_, index) => {
        const localDate = shiftDate("2026-11-01", index);
        const sleepHours = 5.5 + (index % 4); // 5.5, 6.5, 7.5, 8.5
        const mood = 4 + (index % 4) * 2; // 4, 6, 8, 10
        const stress = 9 - (index % 4) * 2; // 9, 7, 5, 3
        const energy = 4 + (index % 4) * 2;
        const sleepQuality = 4 + (index % 4) * 2;
        return makeSummaryRecord(localDate, {
          mood,
          stress,
          energy,
          sleepHours,
          sleepQuality,
          eventTags: index % 2 === 0 ? ["work", "sleep"] : ["social"],
        });
      },
    );

    const result = await computeChinaMonthlyReportStatistics(
      { listSummaryRecords: async () => records },
      { scope: scopeA, timeZone: "Asia/Shanghai" },
      { now: new Date("2026-11-27T08:00:00.000Z") },
      {
        listOutcomesForWindow: async () => [
          {
            suggestionKey: "short_walk",
            attempted: true,
            helpfulnessRating: 5,
          },
          {
            suggestionKey: "short_walk",
            attempted: true,
            helpfulnessRating: 4,
          },
          {
            suggestionKey: "deep_breath",
            attempted: true,
            helpfulnessRating: 2,
          },
          {
            suggestionKey: "deep_breath",
            attempted: true,
            helpfulnessRating: 2,
          },
          {
            suggestionKey: "water_break",
            attempted: false,
            helpfulnessRating: null,
          },
        ],
      },
    );

    expect(result.meetsMinimumDays).toBe(true);
    expect(result.remainingDaysNeeded).toBe(0);
    expect(result.statistics.entryDayCount).toBe(16);
    expect(result.statistics.missingDayCount).toBe(14);

    const sleepMood = result.statistics.correlations.find(
      (item) => item.pairKey === "sleep_hours_vs_mood",
    );
    expect(sleepMood?.sampleCount).toBe(16);
    expect(sleepMood?.direction).toBe("positive");
    expect(sleepMood?.strength).toBe("moderate");
    expect(sleepMood?.nonCausalNote).toContain("相关性不代表因果关系");

    const stressMood = result.statistics.correlations.find(
      (item) => item.pairKey === "stress_vs_mood",
    );
    expect(stressMood?.direction).toBe("negative");
    expect(stressMood?.strength).toBe("moderate");

    expect(result.statistics.topStressTags[0]?.tag).toBe("sleep");
    expect(result.statistics.methodOutcomes).toEqual([
      {
        suggestionKey: "deep_breath",
        triedCount: 2,
        skippedCount: 0,
        avgHelpfulness: 2,
        evidenceLevel: "unhelpful",
      },
      {
        suggestionKey: "short_walk",
        triedCount: 2,
        skippedCount: 0,
        avgHelpfulness: 4.5,
        evidenceLevel: "helpful",
      },
      {
        suggestionKey: "water_break",
        triedCount: 0,
        skippedCount: 1,
        avgHelpfulness: null,
        evidenceLevel: "insufficient",
      },
    ]);
  });

  it("marks correlations insufficient when sample size < 7 or variance is zero", async () => {
    const flatRecords = Array.from({ length: 14 }, (_, index) =>
      makeSummaryRecord(shiftDate("2026-11-01", index), {
        mood: 6,
        stress: 6,
        energy: 6,
        sleepHours: 7,
        sleepQuality: 6,
      }),
    );

    const flatResult = await computeChinaMonthlyReportStatistics(
      { listSummaryRecords: async () => flatRecords },
      { scope: scopeA, timeZone: "Asia/Shanghai" },
      { periodEnd: "2026-11-27" },
    );

    expect(flatResult.meetsMinimumDays).toBe(true);
    for (const corr of flatResult.statistics.correlations) {
      expect(corr.direction).toBe("insufficient");
      expect(corr.strength).toBe("insufficient");
    }

    const sparseRecords = [makeSummaryRecord("2026-11-20")];
    const sparseResult = await computeChinaMonthlyReportStatistics(
      { listSummaryRecords: async () => sparseRecords },
      { scope: scopeA, timeZone: "Asia/Shanghai" },
      { periodEnd: "2026-11-27" },
    );
    expect(sparseResult.meetsMinimumDays).toBe(false);
    expect(sparseResult.remainingDaysNeeded).toBe(13);
    for (const corr of sparseResult.statistics.correlations) {
      expect(corr.sampleCount).toBe(1);
      expect(corr.direction).toBe("insufficient");
    }
  });
});
