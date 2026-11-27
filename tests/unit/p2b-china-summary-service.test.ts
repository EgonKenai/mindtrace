import { describe, expect, it, vi } from "vitest";

import type { JournalSummaryRecord } from "@/server/data/contracts/journal";
import { userScopeSchema } from "@/server/data/contracts/shared";
import {
  getChinaLongTermSummary,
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
});
