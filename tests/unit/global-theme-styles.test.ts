import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

let mockPathname = "/zh-CN/settings";
vi.mock("next/navigation", () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({
    replace: vi.fn(),
    refresh: vi.fn(),
    push: vi.fn(),
  }),
}));

import {
  DEFAULT_GLOBAL_THEME,
  GLOBAL_THEME_ATTRIBUTE,
  GLOBAL_THEME_IDS,
  GLOBAL_THEME_STORAGE_KEY,
  GlobalThemeSelector,
  isGlobalThemeId,
  readGlobalTheme,
  resetGlobalThemeCache,
  writeGlobalTheme,
} from "@/components/global-theme";
import { LanguageSwitcher } from "@/components/language-switcher";
import { SiteNavigation } from "@/components/site-navigation";
import { CHINA_THEME_STORAGE_KEY } from "@/features/china-public/theme";
import { JournalEntryForm } from "@/features/journal/components/journal-entry-form";
import {
  buildGlobalCalendarMonthGrid,
  GlobalHistoryCalendar,
  parseLocalDateToMonth,
  shiftGlobalCalendarMonth,
} from "@/features/journal/components/journal-history";
import type { JournalEntry } from "@/features/journal/model";
import { TrendMultiLineChart } from "@/features/trends/components/trend-metric-chart";
import type { DailyTrendPoint } from "@/features/trends/model";
import { localeLabels, supportedLocales } from "@/i18n/config";
import { getMessages } from "@/i18n/messages";
import { formatTimeZoneLabel } from "@/i18n/time-zones";

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relPath), "utf8");
}

function decodeHtmlEntities(html: string): string {
  return html
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");
}

describe("Global version (/[locale]/*) 5-theme palette, dark contrast & form hints (offline)", () => {
  it("uses an isolated storage key and HTML attribute separate from /cn/* themes", () => {
    expect(GLOBAL_THEME_STORAGE_KEY).toBe("mindtrace_global_theme");
    expect(GLOBAL_THEME_STORAGE_KEY).not.toBe(CHINA_THEME_STORAGE_KEY);
    expect(GLOBAL_THEME_ATTRIBUTE).toBe("data-global-theme");
    expect(GLOBAL_THEME_IDS).toEqual([
      "forest",
      "ocean",
      "amber",
      "lavender",
      "slate",
    ]);
    expect(DEFAULT_GLOBAL_THEME).toBe("forest");
  });

  it("reads, validates, writes, and falls back safely for global theme preferences", () => {
    const storageMap = new Map<string, string>();
    const attributes = new Map<string, string>();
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
            attributes.set(name, value);
          },
        },
      },
    });

    try {
      resetGlobalThemeCache();
      expect(readGlobalTheme()).toBe("forest");

      for (const themeId of GLOBAL_THEME_IDS) {
        expect(isGlobalThemeId(themeId)).toBe(true);
        expect(writeGlobalTheme(themeId)).toBe(themeId);
        expect(storageMap.get(GLOBAL_THEME_STORAGE_KEY)).toBe(themeId);
        expect(attributes.get(GLOBAL_THEME_ATTRIBUTE)).toBe(themeId);
        expect(attributes.has("data-cn-theme")).toBe(false);
        expect(readGlobalTheme()).toBe(themeId);
      }

      expect(isGlobalThemeId("invalid-theme")).toBe(false);
      storageMap.set(GLOBAL_THEME_STORAGE_KEY, "corrupted-value");
      resetGlobalThemeCache();
      expect(readGlobalTheme()).toBe("forest");
    } finally {
      resetGlobalThemeCache();
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: originalWindow,
      });
      Object.defineProperty(globalThis, "document", {
        configurable: true,
        value: originalDocument,
      });
    }
  });

  it("uses useSyncExternalStore + useLayoutEffect and mounts sync/selector in global layout & settings", () => {
    const themeSource = readWorkspaceFile("src/components/global-theme.tsx");
    expect(themeSource).toContain("useSyncExternalStore");
    expect(themeSource).toContain("useLayoutEffect");
    expect(themeSource).toContain("mindtrace_global_theme");
    expect(themeSource).toContain("data-global-theme");

    const layoutSource = readWorkspaceFile("src/app/[locale]/layout.tsx");
    expect(layoutSource).toContain('className="global-shell"');
    expect(layoutSource).toContain("<GlobalThemeSync />");

    const settingsSource = readWorkspaceFile(
      "src/app/[locale]/(session)/settings/page.tsx",
    );
    expect(settingsSource).toContain("<GlobalThemeSelector />");
  });

  it("renders GlobalThemeSelector with all 5 themes across every supported locale", () => {
    for (const locale of supportedLocales) {
      mockPathname = `/${locale}/settings`;
      const messages = getMessages(locale);
      const html = decodeHtmlEntities(
        renderToStaticMarkup(React.createElement(GlobalThemeSelector)),
      );

      expect(html).toContain(messages.settings.theme.title);
      expect(html).toContain(messages.settings.theme.description);
      expect(html).toContain(
        `aria-label="${messages.settings.theme.groupLabel}"`,
      );
      expect(html).toContain('data-theme-id="forest" aria-pressed="true"');

      for (const themeId of GLOBAL_THEME_IDS) {
        expect(html).toContain(`data-theme-id="${themeId}"`);
        expect(html).toContain(`global-theme-swatch-${themeId}`);
        expect(html).toContain(messages.settings.theme.options[themeId]);
      }
    }
  });

  it("strictly scopes global theme & dark-contrast CSS under .global-shell without touching /cn/*", () => {
    const css = readWorkspaceFile("src/app/globals.css");
    const startMarker =
      "/* Global version (/[locale]/*) scoped 5-theme palette, theme selector & dark contrast */";
    const cnMarker =
      "/* China Mainland public unauthenticated safety & privacy pages (P2-D) */";

    const startIndex = css.indexOf(startMarker);
    const cnIndex = css.indexOf(cnMarker);
    expect(startIndex).toBeGreaterThan(-1);
    expect(cnIndex).toBeGreaterThan(startIndex);

    const globalCss = css.slice(startIndex, cnIndex);

    const withoutComments = globalCss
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
        expect(selector).toContain(".global-shell");
      }
    }

    // Ensure no leakage into /cn/* selectors or attributes.
    expect(globalCss).not.toContain("data-cn-theme");
    expect(globalCss).not.toContain(".cn-public-root");
    expect(globalCss).not.toContain('.auth-shell[lang="zh-CN"]');

    // All 5 themes exist in both light and dark modes.
    for (const themeId of GLOBAL_THEME_IDS) {
      const matches = globalCss.match(
        new RegExp(
          `html\\[data-global-theme="${themeId}"\\] \\.global-shell`,
          "g",
        ),
      );
      expect(matches?.length).toBe(2);
    }

    // Dark mode contrast & nested border rules are present.
    expect(globalCss).toContain("@media (prefers-color-scheme: dark)");
    expect(globalCss).toContain("color-scheme: dark;");
    expect(globalCss).toContain(".global-shell .journal-field-label");
    expect(globalCss).toContain(".global-shell .field-hint");
    expect(globalCss).toContain(".global-shell .overview-metrics div");
    expect(globalCss).toContain(".global-shell .entry-card");
  });

  it("provides clear direction hints for all 4 scores and sleep hours across all supported locales", () => {
    for (const locale of supportedLocales) {
      mockPathname = `/${locale}/today`;
      const messages = getMessages(locale);

      expect(messages.journal.form.moodHint).toMatch(/10/);
      expect(messages.journal.form.stressHint).toMatch(/10/);
      expect(messages.journal.form.energyHint).toMatch(/10/);
      expect(messages.journal.form.sleepQualityHint).toMatch(/10/);
      expect(messages.journal.form.sleepHoursHint).toMatch(/7\.5/);

      const html = decodeHtmlEntities(
        renderToStaticMarkup(
          React.createElement(JournalEntryForm, {
            mode: "create",
            onSubmit: vi.fn(),
            onSuccess: vi.fn(),
          }),
        ),
      );

      expect(html).toContain(messages.journal.form.moodHint);
      expect(html).toContain(messages.journal.form.stressHint);
      expect(html).toContain(messages.journal.form.energyHint);
      expect(html).toContain(messages.journal.form.sleepQualityHint);
      expect(html).toContain(messages.journal.form.sleepHoursHint);
    }
  });

  it("renders GlobalHistoryCalendar with themed/gray dots, month navigation, and detail links across locales", () => {
    expect(shiftGlobalCalendarMonth({ year: 2026, month: 0 }, -1)).toEqual({
      year: 2025,
      month: 11,
    });
    expect(shiftGlobalCalendarMonth({ year: 2026, month: 11 }, 1)).toEqual({
      year: 2027,
      month: 0,
    });
    expect(parseLocalDateToMonth("2026-12-01")).toEqual({
      year: 2026,
      month: 11,
    });
    expect(parseLocalDateToMonth("invalid")).toBeNull();

    const sampleEntries: JournalEntry[] = [
      {
        id: "entry-dec-1",
        mood: 8,
        stress: 3,
        energy: 7,
        sleepHours: 7.5,
        sleepQuality: 8,
        eventTags: ["work"],
        note: "Focused afternoon and steady pace.",
        occurredAt: "2026-12-01T08:00:00.000Z",
        localDate: "2026-12-01",
        timeZone: "UTC",
        createdAt: "2026-12-01T08:00:00.000Z",
        updatedAt: "2026-12-01T08:00:00.000Z",
        revision: 1,
      },
    ];

    const grid = buildGlobalCalendarMonthGrid(2026, 11, sampleEntries);
    expect(grid.cells).toHaveLength(31);
    expect(grid.cells[0]?.dateKey).toBe("2026-12-01");
    expect(grid.cells[0]?.entries).toHaveLength(1);
    expect(grid.cells[1]?.entries).toHaveLength(0);

    for (const locale of supportedLocales) {
      mockPathname = `/${locale}/history`;
      const messages = getMessages(locale);
      const html = renderToStaticMarkup(
        React.createElement(GlobalHistoryCalendar, {
          year: 2026,
          month: 11,
          entries: sampleEntries,
          selectedDate: "2026-12-01",
          onPrevMonth: vi.fn(),
          onNextMonth: vi.fn(),
          onSelectDate: vi.fn(),
        }),
      );

      expect(html).toContain(messages.journal.history.calendar.prevMonth);
      expect(html).toContain(messages.journal.history.calendar.nextMonth);
      expect(html).toContain("global-cal-dot-has");
      expect(html).toContain("global-cal-dot-empty");
      expect(html).toContain("global-cal-day-selected");
      expect(html).toContain(`href="/${locale}/entries/entry-dec-1"`);
      expect(html).toContain(messages.journal.history.calendar.viewDetail);
    }

    const css = readWorkspaceFile("src/app/globals.css");
    expect(css).toMatch(
      /\.global-shell \.global-calendar-header\s*\{[^}]*flex-wrap:\s*nowrap;/,
    );
    expect(css).toMatch(
      /\.global-shell \.global-calendar-title\s*\{[^}]*white-space:\s*nowrap;/,
    );
    expect(css).toMatch(
      /\.global-shell button\.global-calendar-nav-btn\s*\{[^}]*white-space:\s*nowrap;/,
    );
  });

  it("renders TrendMultiLineChart offline SVG with legend and gap handling across locales and mounts it expanded", () => {
    const points: DailyTrendPoint[] = [
      {
        localDate: "2026-11-28",
        entryCount: 1,
        mood: 6,
        stress: 5,
        energy: 6,
        sleepHours: 7,
        sleepQuality: 7,
      },
      {
        localDate: "2026-11-29",
        entryCount: 1,
        mood: 8,
        stress: 3,
        energy: 8,
        sleepHours: 8,
        sleepQuality: 8,
      },
      {
        localDate: "2026-11-30",
        entryCount: 0,
        mood: null,
        stress: null,
        energy: null,
        sleepHours: null,
        sleepQuality: null,
      },
      {
        localDate: "2026-12-01",
        entryCount: 1,
        mood: 7,
        stress: 4,
        energy: 7,
        sleepHours: 7.5,
        sleepQuality: 7,
      },
    ];

    for (const locale of supportedLocales) {
      mockPathname = `/${locale}/trends`;
      const messages = getMessages(locale);
      const html = decodeHtmlEntities(
        renderToStaticMarkup(
          React.createElement(TrendMultiLineChart, { points }),
        ),
      );

      expect(html).toContain('class="global-trend-svg"');
      expect(html).toContain(messages.trends.lineChart.title);
      expect(html).toContain(messages.trends.lineChart.yAxisHint);
      expect(html).toContain(
        `aria-label="${messages.trends.lineChart.ariaLabel}"`,
      );
      expect(html).toContain("global-chart-line-mood");
      expect(html).toContain("global-chart-line-stress");
      expect(html).toContain("global-chart-line-energy");
      expect(html).toContain("<polyline");
      expect(html).toContain("<circle");
      expect(html).toContain(messages.trends.metrics.mood);
      expect(html).toContain(messages.trends.metrics.stress);
      expect(html).toContain(messages.trends.metrics.energy);
    }

    // Empty data returns null cleanly.
    const emptyHtml = renderToStaticMarkup(
      React.createElement(TrendMultiLineChart, {
        points: [
          {
            localDate: "2026-12-01",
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
    expect(emptyHtml).toBe("");

    // TrendsDashboard renders TrendMultiLineChart expanded by default before <details>.
    const dashboardSource = readWorkspaceFile(
      "src/features/trends/components/trends-dashboard.tsx",
    );
    const chartIndex = dashboardSource.indexOf("<TrendMultiLineChart");
    const detailsIndex = dashboardSource.indexOf(
      '<details className="trend-details"',
    );
    expect(chartIndex).toBeGreaterThan(-1);
    expect(detailsIndex).toBeGreaterThan(chartIndex);
    expect(dashboardSource).toContain("<TrendDataTable");
  });

  it("supports all 5 global locales (zh-CN, en, ja, es, fr) in LanguageSwitcher and splits right nav into 3 independent dropdowns", () => {
    expect(supportedLocales).toEqual(["zh-CN", "en", "ja", "es", "fr"]);
    expect(localeLabels).toEqual({
      "zh-CN": "中文",
      en: "English",
      ja: "日本語",
      es: "Español",
      fr: "Français",
    });

    // LanguageSwitcher renders a clean <ul> list (no nested <div> that would collide with dropdown positioning)
    // and preserves the current page path when switching across all 5 locales.
    mockPathname = "/ja/history";
    const switcherHtml = renderToStaticMarkup(
      React.createElement(LanguageSwitcher, { ariaLabel: "言語切替" }),
    );
    expect(switcherHtml).toContain(
      '<ul aria-label="言語切替" class="language-switcher-list"',
    );
    expect(switcherHtml).not.toContain("<div");
    for (const locale of supportedLocales) {
      expect(switcherHtml).toContain(`href="/${locale}/history"`);
      expect(switcherHtml).toContain(localeLabels[locale]);
      expect(formatTimeZoneLabel("Asia/Tokyo", locale).length).toBeGreaterThan(
        0,
      );
    }
    expect(switcherHtml).toContain('aria-current="page" href="/ja/history"');

    // SiteNavigation renders 3 independent dropdown groups: safety-boundary, language, and account.
    for (const locale of supportedLocales) {
      mockPathname = `/${locale}/today`;
      const messages = getMessages(locale);

      const authNavHtml = decodeHtmlEntities(
        renderToStaticMarkup(
          React.createElement(SiteNavigation, {
            authenticated: true,
            copy: messages.navigation,
            locale,
          }),
        ),
      );
      expect(authNavHtml).toContain('data-nav-group="safety-boundary"');
      expect(authNavHtml).toContain('data-nav-group="language"');
      expect(authNavHtml).toContain('data-nav-group="account"');
      expect(authNavHtml).toContain(messages.navigation.safetyAndBoundary);
      expect(authNavHtml).toContain(messages.navigation.languageMenu);
      expect(authNavHtml).toContain(messages.navigation.account);
      expect(authNavHtml).toContain(`href="/${locale}/settings"`);
      expect(authNavHtml).toContain(messages.navigation.settings);
      expect(authNavHtml).toContain(`href="/${locale}/product-boundary"`);
      expect(authNavHtml).toContain(`href="/${locale}/safety"`);
      expect(authNavHtml).toContain("site-nav-logout");
      expect(authNavHtml).toContain(messages.auth.logoutAction);
      expect(authNavHtml).toContain("日本語");
      expect(authNavHtml).toContain("Español");
      expect(authNavHtml).toContain("Français");

      const guestNavHtml = decodeHtmlEntities(
        renderToStaticMarkup(
          React.createElement(SiteNavigation, {
            authenticated: false,
            copy: messages.navigation,
            locale,
          }),
        ),
      );
      expect(guestNavHtml).toContain('data-nav-group="safety-boundary"');
      expect(guestNavHtml).toContain('data-nav-group="language"');
      expect(guestNavHtml).toContain('data-nav-group="account"');
      expect(guestNavHtml).not.toContain(`href="/${locale}/settings"`);
      expect(guestNavHtml).not.toContain("site-nav-logout");
      expect(guestNavHtml).toContain(`href="/${locale}/login"`);
      expect(guestNavHtml).toContain(messages.navigation.login);
      expect(guestNavHtml).toContain(`href="/${locale}/safety"`);
    }

    // Settings page also mounts LogoutButton for signed-in users.
    const settingsSource = readWorkspaceFile(
      "src/app/[locale]/(session)/settings/page.tsx",
    );
    expect(settingsSource).toContain("<LogoutButton />");
  });
});
