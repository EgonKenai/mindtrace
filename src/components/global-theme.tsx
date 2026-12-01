"use client";

import { useEffect, useLayoutEffect, useSyncExternalStore } from "react";

import { useMessages } from "@/i18n/use-messages";

export const GLOBAL_THEME_STORAGE_KEY = "mindtrace_global_theme";
export const GLOBAL_THEME_ATTRIBUTE = "data-global-theme";

export const GLOBAL_THEME_IDS = [
  "forest",
  "ocean",
  "amber",
  "lavender",
  "slate",
] as const;

export type GlobalThemeId = (typeof GLOBAL_THEME_IDS)[number];

export const DEFAULT_GLOBAL_THEME: GlobalThemeId = "forest";

const themeListeners = new Set<() => void>();
let cachedRawTheme: string | null | undefined = undefined;
let cachedParsedTheme: GlobalThemeId = DEFAULT_GLOBAL_THEME;

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

export function isGlobalThemeId(value: unknown): value is GlobalThemeId {
  return (
    typeof value === "string" &&
    (GLOBAL_THEME_IDS as readonly string[]).includes(value)
  );
}

function notifyThemeListeners(): void {
  for (const listener of themeListeners) {
    listener();
  }
}

export function applyGlobalThemeToDocument(theme: GlobalThemeId): void {
  if (typeof document === "undefined") return;
  document.documentElement.setAttribute(GLOBAL_THEME_ATTRIBUTE, theme);
}

export function readGlobalTheme(): GlobalThemeId {
  try {
    const raw = window.localStorage.getItem(GLOBAL_THEME_STORAGE_KEY);
    if (raw === cachedRawTheme) {
      return cachedParsedTheme;
    }
    cachedRawTheme = raw;
    cachedParsedTheme = isGlobalThemeId(raw) ? raw : DEFAULT_GLOBAL_THEME;
    return cachedParsedTheme;
  } catch {
    return cachedParsedTheme;
  }
}

export function writeGlobalTheme(theme: GlobalThemeId): GlobalThemeId {
  const safeTheme = isGlobalThemeId(theme) ? theme : DEFAULT_GLOBAL_THEME;
  cachedRawTheme = safeTheme;
  cachedParsedTheme = safeTheme;
  try {
    window.localStorage.setItem(GLOBAL_THEME_STORAGE_KEY, safeTheme);
  } catch {
    // Storage may be unavailable in restricted contexts; keep in-memory cache.
  }
  applyGlobalThemeToDocument(safeTheme);
  notifyThemeListeners();
  return safeTheme;
}

export function resetGlobalThemeCache(): void {
  cachedRawTheme = undefined;
  cachedParsedTheme = DEFAULT_GLOBAL_THEME;
}

function subscribeGlobalTheme(listener: () => void): () => void {
  themeListeners.add(listener);
  if (typeof window === "undefined") {
    return () => {
      themeListeners.delete(listener);
    };
  }
  const onStorage = (event: StorageEvent) => {
    if (event.key === GLOBAL_THEME_STORAGE_KEY || event.key === null) {
      cachedRawTheme = undefined;
      applyGlobalThemeToDocument(readGlobalTheme());
      listener();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    themeListeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

function getServerGlobalThemeSnapshot(): GlobalThemeId {
  return DEFAULT_GLOBAL_THEME;
}

export function useGlobalTheme(): GlobalThemeId {
  return useSyncExternalStore(
    subscribeGlobalTheme,
    readGlobalTheme,
    getServerGlobalThemeSnapshot,
  );
}

export function GlobalThemeSync() {
  const theme = useGlobalTheme();

  useIsomorphicLayoutEffect(() => {
    applyGlobalThemeToDocument(theme);
  }, [theme]);

  return null;
}

export function GlobalThemeSelector() {
  const messages = useMessages();
  const activeTheme = useGlobalTheme();

  useIsomorphicLayoutEffect(() => {
    applyGlobalThemeToDocument(activeTheme);
  }, [activeTheme]);

  return (
    <section
      className="home-info-card global-theme-section"
      aria-labelledby="global-theme-section-heading"
    >
      <h2 id="global-theme-section-heading">{messages.settings.theme.title}</h2>
      <p>{messages.settings.theme.description}</p>
      <div
        className="global-theme-options"
        role="group"
        aria-label={messages.settings.theme.groupLabel}
      >
        {GLOBAL_THEME_IDS.map((themeId) => {
          const isSelected = activeTheme === themeId;
          return (
            <button
              key={themeId}
              type="button"
              className="secondary-button global-theme-option"
              data-theme-id={themeId}
              aria-pressed={isSelected}
              onClick={() => writeGlobalTheme(themeId)}
            >
              <span
                className={`global-theme-swatch global-theme-swatch-${themeId}`}
                aria-hidden="true"
              />
              <span>{messages.settings.theme.options[themeId]}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
