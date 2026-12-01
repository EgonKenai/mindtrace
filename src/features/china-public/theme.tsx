"use client";

import { useEffect, useLayoutEffect, useSyncExternalStore } from "react";

import { cnAuth as t } from "@/i18n/messages/cn-auth";

export const CHINA_THEME_STORAGE_KEY = "mindtrace_cn_theme";

export const CHINA_THEME_IDS = [
  "forest",
  "ocean",
  "amber",
  "lavender",
  "slate",
] as const;

export type ChinaThemeId = (typeof CHINA_THEME_IDS)[number];

export const DEFAULT_CHINA_THEME: ChinaThemeId = "forest";

const themeListeners = new Set<() => void>();
let cachedRawTheme: string | null | undefined = undefined;
let cachedParsedTheme: ChinaThemeId = DEFAULT_CHINA_THEME;

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

export function isChinaThemeId(value: unknown): value is ChinaThemeId {
  return (
    typeof value === "string" &&
    (CHINA_THEME_IDS as readonly string[]).includes(value)
  );
}

function notifyThemeListeners(): void {
  for (const listener of themeListeners) {
    listener();
  }
}

export function applyChinaThemeToDocument(theme: ChinaThemeId): void {
  if (typeof document === "undefined") return;
  document.documentElement.setAttribute("data-cn-theme", theme);
}

export function readChinaTheme(): ChinaThemeId {
  try {
    const raw = window.localStorage.getItem(CHINA_THEME_STORAGE_KEY);
    if (raw === cachedRawTheme) {
      return cachedParsedTheme;
    }
    cachedRawTheme = raw;
    cachedParsedTheme = isChinaThemeId(raw) ? raw : DEFAULT_CHINA_THEME;
    return cachedParsedTheme;
  } catch {
    return cachedParsedTheme;
  }
}

export function writeChinaTheme(theme: ChinaThemeId): ChinaThemeId {
  const safeTheme = isChinaThemeId(theme) ? theme : DEFAULT_CHINA_THEME;
  cachedRawTheme = safeTheme;
  cachedParsedTheme = safeTheme;
  try {
    window.localStorage.setItem(CHINA_THEME_STORAGE_KEY, safeTheme);
  } catch {
    // Storage may be unavailable in restricted contexts; keep in-memory cache.
  }
  applyChinaThemeToDocument(safeTheme);
  notifyThemeListeners();
  return safeTheme;
}

export function resetChinaThemeCache(): void {
  cachedRawTheme = undefined;
  cachedParsedTheme = DEFAULT_CHINA_THEME;
}

function subscribeChinaTheme(listener: () => void): () => void {
  themeListeners.add(listener);
  if (typeof window === "undefined") {
    return () => {
      themeListeners.delete(listener);
    };
  }
  const onStorage = (event: StorageEvent) => {
    if (event.key === CHINA_THEME_STORAGE_KEY || event.key === null) {
      cachedRawTheme = undefined;
      applyChinaThemeToDocument(readChinaTheme());
      listener();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    themeListeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

function getServerChinaThemeSnapshot(): ChinaThemeId {
  return DEFAULT_CHINA_THEME;
}

export function useChinaTheme(): ChinaThemeId {
  return useSyncExternalStore(
    subscribeChinaTheme,
    readChinaTheme,
    getServerChinaThemeSnapshot,
  );
}

export function ChinaThemeSync() {
  const theme = useChinaTheme();

  useIsomorphicLayoutEffect(() => {
    applyChinaThemeToDocument(theme);
  }, [theme]);

  return null;
}

export function ChinaThemeSelector() {
  const activeTheme = useChinaTheme();

  useIsomorphicLayoutEffect(() => {
    applyChinaThemeToDocument(activeTheme);
  }, [activeTheme]);

  return (
    <section
      className="cn-theme-section"
      aria-labelledby="cn-theme-section-heading"
    >
      <h2 id="cn-theme-section-heading">{t.theme.title}</h2>
      <p>{t.theme.description}</p>
      <div
        className="cn-theme-options"
        role="group"
        aria-label={t.theme.groupLabel}
      >
        {CHINA_THEME_IDS.map((themeId) => {
          const isSelected = activeTheme === themeId;
          return (
            <button
              key={themeId}
              type="button"
              className="cn-theme-option"
              data-theme-id={themeId}
              aria-pressed={isSelected}
              onClick={() => writeChinaTheme(themeId)}
            >
              <span
                className={`cn-theme-swatch cn-theme-swatch-${themeId}`}
                aria-hidden="true"
              />
              <span>{t.theme.options[themeId]}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
