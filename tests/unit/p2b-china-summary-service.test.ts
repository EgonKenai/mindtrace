import { describe, expect, it, vi } from "vitest";

import type { JournalSummaryRecord } from "@/server/data/contracts/journal";
import { userScopeSchema } from "@/server/data/contracts/shared";
import type { SuggestionOutcomeDetailRecord } from "@/server/data/postgres/feedback-repository";
import {
  buildChinaPatternDiscovery,
  buildChinaProvenStrategies,
  getChinaLongTermSummary,
  getChinaProvenStrategies,
  toChinaLongTermSummarySnapshot,
} from "@/server/long-term/china-summary-service";

const scope = userScopeSchema.parse({ appUserId: "fictional-user-1" });

describe("getChinaLongTermSummary (offline)", () => {
  it("computes 7/14/30-day deterministic averages, tags, missingDays, and non-diagnostic patterns without reading journal notes", async () => {
    const records: JournalSummaryRecord[] = [
      {
        localDate: "2026-11-24",
        mood: 8,
        stress: 7,
        energy: 7,
        sleepHours: 5.5,
        sleepQuality: 6,
        eventTags: ["work", "sleep"],
      },
      {
        localDate: "2026-11-24",
        mood: 6,
        stress: 8,
        energy: 5,
        sleepHours: 5.5,
        sleepQuality: 5,
        eventTags: ["work", "family"],
      },
      {
        localDate: "2026-11-26",
        mood: 7,
        stress: 6,
        energy: 6,
        sleepHours: 6.5,
        sleepQuality: 7,
        eventTags: ["work", "health_routine"],
      },
    ];

    const listSummaryRecords = vi.fn(async () => records);
    const now = new Date("2026-11-26T10:00:00.000Z");

    const summary = await getChinaLongTermSummary(
      { listSummaryRecords },
      { scope, timeZone: "Asia/Shanghai" },
      { window: 7, locale: "zh-CN" },
      now,
    );

    expect(listSummaryRecords).toHaveBeenCalledTimes(1);
    expect(listSummaryRecords).toHaveBeenCalledWith(
      scope,
      "2026-11-20",
      "2026-11-26",
    );

    expect(summary.status).toBe("ready");
    expect(summary.summaryWindow).toBe(7);
    expect(summary.startDate).toBe("2026-11-20");
    expect(summary.endDate).toBe("2026-11-26");
    expect(summary.entryCount).toBe(3);
    expect(summary.moodAverage).toBe(7);
    expect(summary.stressAverage).toBe(7);
    expect(summary.energyAverage).toBe(6);
    expect(summary.sleepAverage).toBe(5.83);
    expect(summary.sleepQualityAverage).toBe(6);
    expect(summary.mostCommonTags).toEqual([
      { tag: "work", count: 3 },
      { tag: "family", count: 1 },
      { tag: "health_routine", count: 1 },
      { tag: "sleep", count: 1 },
    ]);
    expect(summary.missingDays).toEqual([
      "2026-11-20",
      "2026-11-21",
      "2026-11-22",
      "2026-11-23",
      "2026-11-25",
    ]);
    expect(summary.notablePatterns.length).toBeGreaterThan(0);

    const snapshot = toChinaLongTermSummarySnapshot(summary);
    expect(snapshot.entryCount).toBe(3);
    expect(snapshot.summaryWindow).toBe(7);
    expect("timeZone" in snapshot).toBe(false);
  });

  it("returns insufficient_data with null averages (never 0) when window has no entries", async () => {
    const listSummaryRecords = vi.fn(async () => []);
    const now = new Date("2026-11-26T10:00:00.000Z");

    const summary = await getChinaLongTermSummary(
      { listSummaryRecords },
      { scope, timeZone: "Asia/Shanghai" },
      { window: 30, locale: "zh-CN" },
      now,
    );

    expect(summary.status).toBe("insufficient_data");
    expect(summary.entryCount).toBe(0);
    expect(summary.moodAverage).toBeNull();
    expect(summary.stressAverage).toBeNull();
    expect(summary.energyAverage).toBeNull();
    expect(summary.sleepAverage).toBeNull();
    expect(summary.sleepQualityAverage).toBeNull();
    expect(summary.missingDays).toHaveLength(30);
    expect(summary.notablePatterns).toEqual([]);
  });

  it("respects the account IANA time zone across UTC midnight", async () => {
    const listSummaryRecords = vi.fn(async () => []);
    // 2026-11-26T18:00:00Z is 2026-11-27 02:00 in Asia/Shanghai, but 2026-11-26 10:00 in America/Los_Angeles.
    const now = new Date("2026-11-26T18:00:00.000Z");

    const shanghai = await getChinaLongTermSummary(
      { listSummaryRecords },
      { scope, timeZone: "Asia/Shanghai" },
      { window: 14 },
      now,
    );
    const losAngeles = await getChinaLongTermSummary(
      { listSummaryRecords },
      { scope, timeZone: "America/Los_Angeles" },
      { window: 14, locale: "en" },
      now,
    );

    expect(shanghai.endDate).toBe("2026-11-27");
    expect(shanghai.startDate).toBe("2026-11-14");
    expect(losAngeles.endDate).toBe("2026-11-26");
    expect(losAngeles.startDate).toBe("2026-11-13");
  });

  it("computes deterministic event tag cross-attributions (>= 2 occurrences) and >= 7.5h vs < 7.5h sleep comparison", () => {
    const records: JournalSummaryRecord[] = [
      {
        localDate: "2026-11-21",
        mood: 8,
        stress: 3,
        energy: 8,
        sleepHours: 8,
        sleepQuality: 8,
        eventTags: ["health_routine", "social"],
      },
      {
        localDate: "2026-11-22",
        mood: 8,
        stress: 4,
        energy: 8,
        sleepHours: 7.5,
        sleepQuality: 8,
        eventTags: ["health_routine"],
      },
      {
        localDate: "2026-11-23",
        mood: 5,
        stress: 8,
        energy: 4,
        sleepHours: 6,
        sleepQuality: 5,
        eventTags: ["work"],
      },
      {
        localDate: "2026-11-24",
        mood: 6,
        stress: 7,
        energy: 5,
        sleepHours: 6.5,
        sleepQuality: 6,
        eventTags: ["work"],
      },
      {
        localDate: "2026-11-25",
        mood: 6,
        stress: 8,
        energy: 5,
        sleepHours: 7,
        sleepQuality: 6,
        eventTags: ["work"],
      },
    ];

    const discovery = buildChinaPatternDiscovery(records);
    // Overall averages: mood 33/5=6.6, stress 30/5=6.0, energy 30/5=6.0
    expect(discovery.baseMood).toBe(6.6);
    expect(discovery.baseStress).toBe(6);
    expect(discovery.baseEnergy).toBe(6);

    // Only tags with >= 2 occurrences (work: 3, health_routine: 2); social (1) excluded.
    expect(discovery.eventAttributions.map((item) => item.tag)).toEqual([
      "work",
      "health_routine",
    ]);
    expect(discovery.eventAttributions[0]).toEqual({
      tag: "work",
      count: 3,
      moodAverage: 5.7,
      moodDelta: -0.9,
      stressAverage: 7.7,
      stressDelta: 1.7,
      energyAverage: 4.7,
      energyDelta: -1.3,
    });
    expect(discovery.eventAttributions[1]).toEqual({
      tag: "health_routine",
      count: 2,
      moodAverage: 8,
      moodDelta: 1.4,
      stressAverage: 3.5,
      stressDelta: -2.5,
      energyAverage: 8,
      energyDelta: 2,
    });

    // Sleep comparison: >= 7.5h (2 entries: energy 8.0, mood 8.0) vs < 7.5h (3 entries: energy 4.7, mood 5.7)
    expect(discovery.sleepComparison).toEqual({
      thresholdHours: 7.5,
      sufficientCount: 2,
      insufficientCount: 3,
      sufficientEnergyAverage: 8,
      insufficientEnergyAverage: 4.7,
      energyDelta: 3.3,
      sufficientMoodAverage: 8,
      insufficientMoodAverage: 5.7,
      moodDelta: 2.3,
    });

    // Empty / insufficient groups return safe null & empty arrays without NaN or division-by-zero.
    const emptyDiscovery = buildChinaPatternDiscovery([]);
    expect(emptyDiscovery).toEqual({
      baseMood: null,
      baseStress: null,
      baseEnergy: null,
      eventAttributions: [],
      sleepComparison: null,
    });
  });

  it("aggregates proven strategies into >= 4 effective and <= 3 lessEffective groups, merges duplicates, and enforces user scope", async () => {
    const outcomes: SuggestionOutcomeDetailRecord[] = [
      {
        entryId: "entry-1",
        revision: 1,
        suggestionIndex: 0,
        suggestion: "睡前 15 分钟远离手机，听一段轻音乐",
        attempted: true,
        helpfulnessRating: 4,
        localDate: "2026-11-20",
        note: "入睡比平时快了一些",
        updatedAt: "2026-11-20T22:00:00.000Z",
      },
      {
        entryId: "entry-2",
        revision: 1,
        suggestionIndex: 0,
        suggestion: "  睡前 15 分钟远离手机，听一段轻音乐  ",
        attempted: true,
        helpfulnessRating: 5,
        localDate: "2026-11-25",
        note: "这次很放松",
        updatedAt: "2026-11-25T22:30:00.000Z",
      },
      {
        entryId: "entry-3",
        revision: 1,
        suggestionIndex: 0,
        suggestion: "午休后到楼下散步 10 分钟",
        attempted: true,
        helpfulnessRating: 5,
        localDate: "2026-11-24",
        note: "下午清醒很多",
        updatedAt: "2026-11-24T13:30:00.000Z",
      },
      {
        entryId: "entry-4",
        revision: 1,
        suggestionIndex: 0,
        suggestion: "把待办清单按优先级拆成三步",
        attempted: true,
        helpfulnessRating: 4,
        localDate: "2026-11-26",
        note: null,
        updatedAt: "2026-11-26T09:00:00.000Z",
      },
      {
        entryId: "entry-5",
        revision: 1,
        suggestionIndex: 0,
        suggestion: "做 5 分钟正念呼吸练习",
        attempted: true,
        helpfulnessRating: 3,
        localDate: "2026-11-22",
        note: "当时太忙静不下心",
        updatedAt: "2026-11-22T18:00:00.000Z",
      },
      {
        entryId: "entry-6",
        revision: 1,
        suggestionIndex: 0,
        suggestion: "傍晚喝一杯温热草本茶",
        attempted: true,
        helpfulnessRating: 2,
        localDate: "2026-11-23",
        note: null,
        updatedAt: "2026-11-23T19:00:00.000Z",
      },
      // Unattempted / unrated records should be ignored
      {
        entryId: "entry-7",
        revision: 1,
        suggestionIndex: 0,
        suggestion: "未尝试的建议",
        attempted: false,
        helpfulnessRating: null,
        localDate: "2026-11-26",
        note: null,
        updatedAt: "2026-11-26T10:00:00.000Z",
      },
      {
        entryId: "entry-8",
        revision: 1,
        suggestionIndex: 0,
        suggestion: "尝试但未打分的建议",
        attempted: true,
        helpfulnessRating: null,
        localDate: "2026-11-26",
        note: null,
        updatedAt: "2026-11-26T10:05:00.000Z",
      },
    ];

    const listSuggestionOutcomeDetails = vi.fn(async () => outcomes);
    const result = await getChinaProvenStrategies(
      { listSuggestionOutcomeDetails },
      scope,
    );

    expect(listSuggestionOutcomeDetails).toHaveBeenCalledWith(scope);
    expect(result.totalEvaluated).toBe(6);

    // Effective (>= 4) sorted by averageRating desc, then updatedAt desc:
    // 1. 午休散步 (5.0), 2. 睡前远离手机 (4.5, 2 attempts), 3. 待办清单 (4.0)
    expect(result.effective).toEqual([
      {
        suggestion: "午休后到楼下散步 10 分钟",
        attemptCount: 1,
        averageRating: 5,
        latestRating: 5,
        latestEntryId: "entry-3",
        latestLocalDate: "2026-11-24",
        latestUpdatedAt: "2026-11-24T13:30:00.000Z",
        latestNote: "下午清醒很多",
      },
      {
        suggestion: "睡前 15 分钟远离手机，听一段轻音乐",
        attemptCount: 2,
        averageRating: 4.5,
        latestRating: 5,
        latestEntryId: "entry-2",
        latestLocalDate: "2026-11-25",
        latestUpdatedAt: "2026-11-25T22:30:00.000Z",
        latestNote: "这次很放松",
      },
      {
        suggestion: "把待办清单按优先级拆成三步",
        attemptCount: 1,
        averageRating: 4,
        latestRating: 4,
        latestEntryId: "entry-4",
        latestLocalDate: "2026-11-26",
        latestUpdatedAt: "2026-11-26T09:00:00.000Z",
        latestNote: null,
      },
    ]);

    // Less effective (<= 3) sorted by averageRating desc, then updatedAt desc:
    expect(result.lessEffective).toEqual([
      {
        suggestion: "做 5 分钟正念呼吸练习",
        attemptCount: 1,
        averageRating: 3,
        latestRating: 3,
        latestEntryId: "entry-5",
        latestLocalDate: "2026-11-22",
        latestUpdatedAt: "2026-11-22T18:00:00.000Z",
        latestNote: "当时太忙静不下心",
      },
      {
        suggestion: "傍晚喝一杯温热草本茶",
        attemptCount: 1,
        averageRating: 2,
        latestRating: 2,
        latestEntryId: "entry-6",
        latestLocalDate: "2026-11-23",
        latestUpdatedAt: "2026-11-23T19:00:00.000Z",
        latestNote: null,
      },
    ]);

    // Empty input returns clean empty structure.
    expect(buildChinaProvenStrategies([])).toEqual({
      effective: [],
      lessEffective: [],
      totalEvaluated: 0,
    });
  });
});
