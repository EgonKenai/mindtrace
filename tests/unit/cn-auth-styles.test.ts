import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

let mockPathname = "/cn/auth/today";
vi.mock("next/navigation", () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({
    replace: vi.fn(),
    refresh: vi.fn(),
    push: vi.fn(),
  }),
}));

import {
  buildChinaCalendarMonthGrid,
  ChinaHistoryCalendar,
  ChinaJournalPanel,
  getChinaCalendarMoodTone,
  getChinaScoreLevelLabel,
  shiftCalendarMonth,
} from "@/features/china-journal/panel";
import { chinaJournalFormInput } from "@/features/china-journal/form";
import { createDefaultJournalFormValues } from "@/features/journal/form-state";
import { ChinaTrendChart } from "@/features/china-journal/statistics-panel";
import {
  CHINA_NAV_STATE_KEY,
  ChinaNavLink,
  ChinaPublicHeaderNav,
  clearChinaNavState,
  readChinaNavState,
  verifyChinaPublicNavSession,
  writeChinaNavState,
  type ChinaNavState,
} from "@/features/china-public/nav";
import {
  CHINA_THEME_IDS,
  CHINA_THEME_STORAGE_KEY,
  ChinaThemeSelector,
  DEFAULT_CHINA_THEME,
  isChinaThemeId,
  readChinaTheme,
  resetChinaThemeCache,
  writeChinaTheme,
} from "@/features/china-public/theme";
import type { JournalEntry } from "@/features/journal/model";
import { cnAuth } from "@/i18n/messages/cn-auth";
import { cnJournal } from "@/i18n/messages/cn-journal";
import { cnLongTermPlans } from "@/i18n/messages/cn-long-term-plans";
import { cnMonthlyReport } from "@/i18n/messages/cn-monthly-report";
import { cnPublicPages } from "@/i18n/messages/cn-public-pages";
import { cnStatistics } from "@/i18n/messages/cn-statistics";

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relPath), "utf8");
}

function makeSampleEntry(
  id: string,
  localDate: string,
  mood = 7,
): JournalEntry {
  return {
    id,
    mood,
    stress: 4,
    energy: 6,
    sleepHours: 7.5,
    sleepQuality: 8,
    eventTags: ["work"],
    note: `示例记录 ${id}`,
    occurredAt: `${localDate}T12:00:00.000Z`,
    localDate,
    timeZone: "Asia/Shanghai",
    createdAt: `${localDate}T12:00:00.000Z`,
    updatedAt: `${localDate}T12:00:00.000Z`,
    revision: 1,
  };
}

describe("China Mainland /cn/auth/* UI styles, calendar, trends chart & navigation (offline)", () => {
  it('scopes all CN auth enhancements under .auth-shell[lang="zh-CN"] with dark contrast & borderless forms', () => {
    const css = readWorkspaceFile("src/app/globals.css");
    const marker =
      '/* China Mainland authenticated shell & pages (/cn/auth/*) — strictly scoped to .auth-shell[lang="zh-CN"] */';
    const markerIndex = css.indexOf(marker);
    expect(markerIndex).toBeGreaterThan(-1);

    const cnAuthCss = css.slice(markerIndex);

    // Every CSS rule selector inside the CN auth stylesheet section must stay scoped under .auth-shell[lang="zh-CN"].
    const withoutComments = cnAuthCss
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/@media[^{]*\{/g, "");
    const ruleHeaders = [...withoutComments.matchAll(/([^{}]+)\{/g)]
      .map((match) => match[1].trim())
      .filter((header) => header.length > 0);
    expect(ruleHeaders.length).toBeGreaterThan(0);
    for (const header of ruleHeaders) {
      const selectors = header
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      for (const selector of selectors) {
        expect(selector).toContain('.auth-shell[lang="zh-CN"]');
      }
    }

    // Dark mode overrides base text/surface tokens & ScoreField labels.
    expect(cnAuthCss).toContain(
      '.auth-shell[lang="zh-CN"] .journal-field-label',
    );
    expect(cnAuthCss).toContain('.auth-shell[lang="zh-CN"] .field-hint');
    expect(cnAuthCss).toContain("@media (prefers-color-scheme: dark)");
    expect(cnAuthCss).toContain("--text: #edf3ef;");
    expect(cnAuthCss).toContain("color-scheme: dark;");

    // Borderless inner forms/fieldsets to prevent redundant nested borders.
    expect(cnAuthCss).toMatch(
      /\.auth-shell\[lang="zh-CN"\] form\s*\{[^}]*border:\s*0;/,
    );
    expect(cnAuthCss).toMatch(
      /\.auth-shell\[lang="zh-CN"\] fieldset:not\(\.journal-form\)\s*\{[^}]*border:\s*0;/,
    );

    // Calendar mood color-block classes, swatches & SVG trend chart classes + 360px overflow guard.
    expect(cnAuthCss).toContain(".cn-calendar-grid");
    expect(cnAuthCss).toContain(".cn-cal-mood-low");
    expect(cnAuthCss).toContain(".cn-cal-mood-mid");
    expect(cnAuthCss).toContain(".cn-cal-mood-high");
    expect(cnAuthCss).toContain(".cn-cal-day-selected");
    expect(cnAuthCss).toContain(".cn-cal-swatch-low");
    expect(cnAuthCss).toContain(".cn-cal-swatch-mid");
    expect(cnAuthCss).toContain(".cn-cal-swatch-high");
    expect(cnAuthCss).toContain(".cn-cal-swatch-empty");
    expect(cnAuthCss).toContain("--cn-cal-mood-low-bg: #e2ecf4;");
    expect(cnAuthCss).toContain("--cn-cal-mood-mid-bg: #f5eedb;");
    expect(cnAuthCss).toContain("--cn-cal-mood-high-bg: #d9efe2;");
    expect(cnAuthCss).toContain("--cn-cal-mood-low-bg: #22313f;");
    expect(cnAuthCss).toContain("--cn-cal-mood-mid-bg: #3a3324;");
    expect(cnAuthCss).toContain("--cn-cal-mood-high-bg: #1b3b2b;");
    expect(cnAuthCss).toContain(".cn-trend-svg");
    expect(cnAuthCss).toContain("overflow-x: clip;");

    // Calendar month header stays single-line without wrapping at 360px.
    expect(cnAuthCss).toMatch(
      /\.auth-shell\[lang="zh-CN"\] \.cn-calendar-header\s*\{[^}]*flex-wrap:\s*nowrap;/,
    );
    expect(cnAuthCss).toMatch(
      /\.auth-shell\[lang="zh-CN"\] \.cn-calendar-title\s*\{[^}]*white-space:\s*nowrap;/,
    );
    expect(cnAuthCss).toMatch(
      /\.auth-shell\[lang="zh-CN"\] \.cn-calendar-header button\s*\{[^}]*white-space:\s*nowrap;/,
    );

    // Public pages (/cn/safety & /cn/privacy) share the same capsule pill nav style as /cn/auth/*.
    expect(css).toMatch(/\.cn-public-nav a\s*\{[^}]*border-radius:\s*999px;/);
    expect(css).not.toMatch(
      /\.cn-public-nav\s*\{[^}]*flex-direction:\s*column;/,
    );
  });

  it("separates email and OTP inputs with distinct React keys, controlled state, and empty OTP init", () => {
    const panelSource = readWorkspaceFile("src/features/china-auth/panel.tsx");
    expect(panelSource).toContain('key="email"');
    expect(panelSource).toContain('key="otp"');
    expect(panelSource).toContain('setCode("")');
    expect(panelSource).toContain('inputMode="numeric"');
    expect(panelSource).toContain('autoComplete="one-time-code"');
    expect(panelSource).toContain("{t.sentTo}");
  });

  it("reads stored nav state synchronously for zero-flicker optimistic nav and only reverts on confirmed session expiry", async () => {
    const storageMap = new Map<string, string>();
    const originalWindow = globalThis.window;
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        sessionStorage: {
          getItem: (key: string) => storageMap.get(key) ?? null,
          setItem: (key: string, value: string) => {
            storageMap.set(key, value);
          },
          removeItem: (key: string) => {
            storageMap.delete(key);
          },
        },
      },
    });

    try {
      clearChinaNavState();
      expect(readChinaNavState()).toBeNull();

      const loggedInState: ChinaNavState = {
        target: "/cn/auth/overview",
        hasJournal: true,
        hasLongTerm: true,
        hasMonthlyReports: true,
      };
      writeChinaNavState(loggedInState);
      expect(storageMap.has(CHINA_NAV_STATE_KEY)).toBe(true);
      expect(readChinaNavState()).toEqual(loggedInState);

      // Network failure preserves optimistic nav state without flashing back.
      const failingFetch = (async () => {
        throw new Error("offline");
      }) as unknown as typeof fetch;
      expect(
        await verifyChinaPublicNavSession(loggedInState, failingFetch),
      ).toEqual(loggedInState);
      expect(readChinaNavState()).toEqual(loggedInState);

      // Confirmed 401 session expiry clears storage and reverts to unauthenticated nav.
      const expiredFetch = (async () =>
        new Response(null, { status: 401 })) as unknown as typeof fetch;
      expect(
        await verifyChinaPublicNavSession(loggedInState, expiredFetch),
      ).toBeNull();
      expect(readChinaNavState()).toBeNull();
      expect(storageMap.has(CHINA_NAV_STATE_KEY)).toBe(false);

      // Source uses useSyncExternalStore so client navigation paints 8-item nav immediately.
      const navSource = readWorkspaceFile("src/features/china-public/nav.tsx");
      expect(navSource).toContain("useSyncExternalStore");
    } finally {
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: originalWindow,
      });
    }
  });

  it("redirects CN login/register/onboarding straight to /cn/auth/today and highlights active nav on first render", () => {
    const panelSource = readWorkspaceFile("src/features/china-auth/panel.tsx");
    expect(panelSource).toContain('"/cn/auth/today"');
    expect(panelSource).not.toContain('router.replace("/cn/auth/overview")');
    expect(panelSource).not.toContain('? "/cn/auth/overview"');

    const layoutSource = readWorkspaceFile("src/app/cn/auth/layout.tsx");
    expect(layoutSource).toContain("<ChinaNavStateSync state={navState} />");
    expect(layoutSource).toContain("<ChinaNavLink");

    mockPathname = "/cn/auth/today";
    const todayLinkHtml = renderToStaticMarkup(
      React.createElement(
        ChinaNavLink,
        { href: "/cn/auth/today" },
        cnJournal.today,
      ),
    );
    expect(todayLinkHtml).toMatch(
      /<a\b[^>]*aria-current="page"[^>]*href="\/cn\/auth\/today"/,
    );

    mockPathname = "/cn/auth/entries/entry-1";
    const historyLinkHtml = renderToStaticMarkup(
      React.createElement(
        ChinaNavLink,
        {
          href: "/cn/auth/history",
          matchPrefix: "/cn/auth/entries/",
        },
        cnJournal.history,
      ),
    );
    expect(historyLinkHtml).toMatch(
      /<a\b[^>]*aria-current="page"[^>]*href="\/cn\/auth\/history"/,
    );
  });

  it("keeps /cn/auth/layout.tsx top navigation focused on 6 core links and moves safety & privacy to global footer", () => {
    const layoutSource = readWorkspaceFile("src/app/cn/auth/layout.tsx");
    expect(layoutSource).toContain(
      'lang="zh-CN" className="page-shell auth-shell"',
    );
    expect(layoutSource).not.toContain('{" · "}');
    expect(cnAuth.personal).toBe("个人");
    expect(layoutSource).toContain("{t.personal}");

    const headerMatch = layoutSource.match(/<header>[\s\S]*?<\/header>/);
    const footerMatch = layoutSource.match(/<footer[\s\S]*?<\/footer>/);
    expect(headerMatch).not.toBeNull();
    expect(footerMatch).not.toBeNull();

    const headerHtml = headerMatch![0];
    const footerHtml = footerMatch![0];

    const expectedHeaderOrder = [
      'href="/cn/auth/today"',
      'href="/cn/auth/history"',
      'href="/cn/auth/trends"',
      'href="/cn/auth/plans"',
      'href="/cn/auth/reports/30-day"',
      "href={target}",
    ];
    let lastIndex = -1;
    for (const token of expectedHeaderOrder) {
      const idx = headerHtml.indexOf(token);
      expect(idx, `expected ${token} in header`).toBeGreaterThan(lastIndex);
      lastIndex = idx;
    }
    expect(headerHtml).not.toContain('href="/cn/safety"');
    expect(headerHtml).not.toContain('href="/cn/privacy"');

    expect(footerHtml).toContain('href="/cn/safety"');
    expect(footerHtml).toContain('href="/cn/privacy"');
    expect(footerHtml).toContain("{pub.nav.safety}");
    expect(footerHtml).toContain("{pub.nav.privacy}");
  });

  it("renders ChinaPublicHeaderNav for both unauthenticated and logged-in users", () => {
    const unauthHtml = renderToStaticMarkup(
      React.createElement(ChinaPublicHeaderNav, { currentPath: "/cn/safety" }),
    );
    expect(unauthHtml).toContain(cnPublicPages.nav.safety);
    expect(unauthHtml).toContain(cnPublicPages.nav.privacy);
    expect(unauthHtml).toContain(cnPublicPages.nav.login);
    expect(unauthHtml).not.toContain("/cn/auth/today");

    const authHtml = renderToStaticMarkup(
      React.createElement(ChinaPublicHeaderNav, {
        currentPath: "/cn/privacy",
        initialNavState: {
          target: "/cn/auth/overview",
          hasJournal: true,
          hasLongTerm: true,
          hasMonthlyReports: true,
        },
      }),
    );
    const expectedLabels = [
      cnJournal.today,
      cnJournal.history,
      cnJournal.trends,
      cnLongTermPlans.navTitle,
      cnMonthlyReport.navTitle,
      cnAuth.personal,
    ];
    let prevPos = -1;
    for (const label of expectedLabels) {
      const pos = authHtml.indexOf(label);
      expect(pos, `expected ${label} in logged-in public nav`).toBeGreaterThan(
        prevPos,
      );
      prevPos = pos;
    }
    expect(authHtml).not.toContain(cnPublicPages.nav.safety);
    expect(authHtml).not.toContain(cnPublicPages.nav.privacy);
    expect(authHtml).not.toContain(cnPublicPages.nav.login);
  });

  it("builds mood color-block calendar grid with 4-item legend, selected state, and rich day summary cards", () => {
    expect(shiftCalendarMonth({ year: 2026, month: 0 }, -1)).toEqual({
      year: 2025,
      month: 11,
    });
    expect(shiftCalendarMonth({ year: 2026, month: 11 }, 1)).toEqual({
      year: 2027,
      month: 0,
    });

    const entries = [
      makeSampleEntry("e1", "2026-11-05", 2), // low (1-3)
      makeSampleEntry("e2", "2026-11-08", 5), // mid (4-6)
      makeSampleEntry("e3", "2026-11-12", 7), // high avg (7+9)/2 = 8
      makeSampleEntry("e4", "2026-11-12", 9),
    ];

    expect(getChinaCalendarMoodTone([])).toBe("empty");
    expect(getChinaCalendarMoodTone([entries[0]])).toBe("low");
    expect(getChinaCalendarMoodTone([entries[1]])).toBe("mid");
    expect(getChinaCalendarMoodTone([entries[2], entries[3]])).toBe("high");

    const grid = buildChinaCalendarMonthGrid(2026, 10, entries);
    expect(grid.cells).toHaveLength(30);
    expect(grid.cells[0].moodTone).toBe("empty");
    expect(grid.cells[4].moodTone).toBe("low");
    expect(grid.cells[7].moodTone).toBe("mid");
    expect(grid.cells[11].moodTone).toBe("high");
    expect(grid.cells[11].entries).toHaveLength(2);

    const html = renderToStaticMarkup(
      React.createElement(ChinaHistoryCalendar, {
        year: 2026,
        month: 10,
        entries,
        selectedDate: "2026-11-12",
        onPrevMonth: () => {},
        onNextMonth: () => {},
        onSelectDate: () => {},
      }),
    );
    expect(html).toContain("2026 年 11 月");
    expect(html).toContain(cnJournal.calendar.prevMonth);
    expect(html).toContain(cnJournal.calendar.nextMonth);
    expect(html).toContain("cn-cal-mood-low");
    expect(html).toContain("cn-cal-mood-mid");
    expect(html).toContain("cn-cal-mood-high");
    expect(html).toContain("cn-cal-day-empty");
    expect(html).toContain("cn-cal-day-selected");
    expect(html).toContain(cnJournal.calendar.moodLow);
    expect(html).toContain(cnJournal.calendar.moodMid);
    expect(html).toContain(cnJournal.calendar.moodHigh);
    expect(html).toContain(cnJournal.calendar.noEntry);

    // Selected day summary card renders scores, event tags, note, and detail/edit links.
    expect(html).toContain("cn-calendar-summary-card");
    expect(html).toContain("情绪 7");
    expect(html).toContain("压力 4");
    expect(html).toContain("精力 6");
    expect(html).toContain("睡眠 7.5h");
    expect(html).toContain("工作");
    expect(html).toContain("示例记录 e3");
    expect(html).toContain('href="/cn/auth/entries/e3"');
    expect(html).toContain('href="/cn/auth/entries/e4"');
    expect(html).toContain(cnJournal.calendar.viewFullEntry);
  });

  it("renders pure-offline SVG trend chart with data and friendly empty state without data", () => {
    const emptyHtml = renderToStaticMarkup(
      React.createElement(ChinaTrendChart, { daily: [] }),
    );
    expect(emptyHtml).toContain(cnStatistics.chart.empty);
    expect(emptyHtml).toContain('href="/cn/auth/today"');
    expect(emptyHtml).not.toContain("<svg");

    const populatedHtml = renderToStaticMarkup(
      React.createElement(ChinaTrendChart, {
        daily: [
          {
            localDate: "2026-11-25",
            entryCount: 1,
            mood: 7,
            stress: 4,
            energy: 6,
            sleepHours: 7.5,
            sleepQuality: 8,
          },
          {
            localDate: "2026-11-26",
            entryCount: 1,
            mood: 8,
            stress: 3,
            energy: 7,
            sleepHours: 8,
            sleepQuality: 8,
          },
          {
            localDate: "2026-11-27",
            entryCount: 0,
            mood: null,
            stress: null,
            energy: null,
            sleepHours: null,
            sleepQuality: null,
          },
        ],
      }),
    );
    expect(populatedHtml).toContain("<svg");
    expect(populatedHtml).toContain("<polyline");
    expect(populatedHtml).toContain("<circle");
    expect(populatedHtml).toContain(cnStatistics.chart.title);
    expect(populatedHtml).toContain(cnStatistics.metrics.mood);
    expect(populatedHtml).toContain(cnStatistics.metrics.stress);
    expect(populatedHtml).toContain(cnStatistics.metrics.energy);
    expect(populatedHtml).toContain("11-25");
  });

  it("renders 1-10 range sliders with live status labels and sleep quick-select capsules without altering shared ScoreField", () => {
    const html = renderToStaticMarkup(
      React.createElement(ChinaJournalPanel, { mode: "today" }),
    );
    const rangeInputs = html.match(/<input[^>]*type="range"[^>]*>/g) ?? [];
    expect(rangeInputs).toHaveLength(4);
    for (const name of ["mood", "stress", "energy", "sleepQuality"]) {
      expect(html).toMatch(
        new RegExp(`<input[^>]*type="range"[^>]*name="${name}"`),
      );
    }

    // Old verbose static hints are removed under the sliders.
    expect(html).not.toContain(cnJournal.scoreHints.mood);
    expect(html).not.toContain(cnJournal.scoreHints.stress);
    expect(html).not.toContain(cnJournal.scoreHints.energy);
    expect(html).not.toContain(cnJournal.scoreHints.sleepQuality);

    // Status word mapping respects metric direction (including stress).
    expect(getChinaScoreLevelLabel("mood", 1)).toBe("偏低落");
    expect(getChinaScoreLevelLabel("mood", 3)).toBe("偏低落");
    expect(getChinaScoreLevelLabel("mood", 4)).toBe("较平稳");
    expect(getChinaScoreLevelLabel("mood", 6)).toBe("较平稳");
    expect(getChinaScoreLevelLabel("mood", 7)).toBe("较开心");
    expect(getChinaScoreLevelLabel("mood", 10)).toBe("较开心");

    expect(getChinaScoreLevelLabel("stress", 1)).toBe("较轻松");
    expect(getChinaScoreLevelLabel("stress", 3)).toBe("较轻松");
    expect(getChinaScoreLevelLabel("stress", 4)).toBe("适中");
    expect(getChinaScoreLevelLabel("stress", 6)).toBe("适中");
    expect(getChinaScoreLevelLabel("stress", 7)).toBe("较紧绷");
    expect(getChinaScoreLevelLabel("stress", 10)).toBe("较紧绷");

    expect(getChinaScoreLevelLabel("energy", 2)).toBe("偏疲惫");
    expect(getChinaScoreLevelLabel("energy", 5)).toBe("一般");
    expect(getChinaScoreLevelLabel("energy", 8)).toBe("较充沛");

    expect(getChinaScoreLevelLabel("sleepQuality", 3)).toBe("没睡好");
    expect(getChinaScoreLevelLabel("sleepQuality", 5)).toBe("一般");
    expect(getChinaScoreLevelLabel("sleepQuality", 9)).toBe("睡得很香");

    // Sleep hours numeric input & quick-select capsules (6h, 7h, 7.5h, 8h, 9h).
    expect(html).toContain(cnJournal.sleepHint);
    expect(html).toContain('aria-describedby="cn-sleepHours-hint"');
    for (const preset of ["6h", "7h", "7.5h", "8h", "9h"]) {
      expect(html).toContain(`>${preset}</button>`);
    }

    // Form submission payload format remains identical.
    const parsed = chinaJournalFormInput({
      ...createDefaultJournalFormValues(new Date("2026-11-29T10:00:00Z")),
      mood: "8",
      stress: "3",
      energy: "7",
      sleepQuality: "9",
      sleepHours: "7.5",
      eventTags: ["work"],
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data).toMatchObject({
        mood: 8,
        stress: 3,
        energy: 7,
        sleepQuality: 9,
        sleepHours: 7.5,
      });
    }
  });

  it("persists 5 CN themes in localStorage, syncs data-cn-theme synchronously, and covers light/dark CSS tokens", () => {
    const storageMap = new Map<string, string>();
    const docAttrs = new Map<string, string>();
    const originalWindow = globalThis.window;
    const originalDocument = globalThis.document;

    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        localStorage: {
          getItem: (key: string) => storageMap.get(key) ?? null,
          setItem: (key: string, value: string) => {
            storageMap.set(key, value);
          },
          removeItem: (key: string) => {
            storageMap.delete(key);
          },
        },
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: {
        documentElement: {
          setAttribute: (name: string, value: string) => {
            docAttrs.set(name, value);
          },
          getAttribute: (name: string) => docAttrs.get(name) ?? null,
        },
      },
    });

    try {
      resetChinaThemeCache();
      expect(readChinaTheme()).toBe(DEFAULT_CHINA_THEME);

      storageMap.set(CHINA_THEME_STORAGE_KEY, "invalid-theme");
      resetChinaThemeCache();
      expect(readChinaTheme()).toBe("forest");
      expect(isChinaThemeId("invalid-theme")).toBe(false);

      for (const themeId of CHINA_THEME_IDS) {
        expect(isChinaThemeId(themeId)).toBe(true);
        writeChinaTheme(themeId);
        expect(storageMap.get(CHINA_THEME_STORAGE_KEY)).toBe(themeId);
        expect(docAttrs.get("data-cn-theme")).toBe(themeId);
        expect(readChinaTheme()).toBe(themeId);
      }

      // Selector UI renders all 5 themes with color swatches, aria-pressed, and restrained copy.
      writeChinaTheme("ocean");
      const selectorHtml = renderToStaticMarkup(
        React.createElement(ChinaThemeSelector),
      );
      expect(selectorHtml).toContain(cnAuth.theme.title);
      expect(selectorHtml).toContain("森系墨绿");
      expect(selectorHtml).toContain("雾蓝晴空");
      expect(selectorHtml).toContain("暖杏微光");
      expect(selectorHtml).toContain("暮色丁香");
      expect(selectorHtml).toContain("极简岩灰");
      expect(selectorHtml).toMatch(
        /<button[^>]*data-theme-id="forest"[^>]*aria-pressed="true"/,
      );
      expect(selectorHtml).not.toContain("中国大陆版");
      expect(selectorHtml).not.toContain("国际版");
    } finally {
      resetChinaThemeCache();
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: originalWindow,
      });
      Object.defineProperty(globalThis, "document", {
        configurable: true,
        value: originalDocument,
      });
    }

    // Theme sync is mounted across auth layout, landing page, and public safety/privacy pages.
    for (const relPath of [
      "src/app/cn/auth/layout.tsx",
      "src/app/cn/page.tsx",
      "src/app/cn/safety/page.tsx",
      "src/app/cn/privacy/page.tsx",
    ]) {
      expect(readWorkspaceFile(relPath)).toContain("<ChinaThemeSync />");
    }
    expect(readWorkspaceFile("src/features/china-auth/panel.tsx")).toContain(
      "<ChinaThemeSelector />",
    );

    // CSS defines all 5 themes for both light and dark modes under CN scopes.
    const css = readWorkspaceFile("src/app/globals.css");
    const marker =
      '/* China Mainland authenticated shell & pages (/cn/auth/*) — strictly scoped to .auth-shell[lang="zh-CN"] */';
    const cnAuthCss = css.slice(css.indexOf(marker));
    const darkSection = cnAuthCss.slice(
      cnAuthCss.indexOf("@media (prefers-color-scheme: dark)"),
    );
    for (const themeId of CHINA_THEME_IDS) {
      expect(cnAuthCss).toContain(
        `html[data-cn-theme="${themeId}"] .auth-shell[lang="zh-CN"]`,
      );
      expect(darkSection).toContain(
        `html[data-cn-theme="${themeId}"] .auth-shell[lang="zh-CN"]`,
      );
      expect(css).toContain(`html[data-cn-theme="${themeId}"] .cn-public-root`);
    }
  });
});
