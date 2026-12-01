"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useSyncExternalStore, type ReactNode } from "react";

import { cnAuth as t } from "@/i18n/messages/cn-auth";
import { cnJournal as j } from "@/i18n/messages/cn-journal";
import { cnLongTermPlans as p } from "@/i18n/messages/cn-long-term-plans";
import { cnMonthlyReport as r } from "@/i18n/messages/cn-monthly-report";
import { cnPublicPages as pub } from "@/i18n/messages/cn-public-pages";

export const CHINA_NAV_STATE_KEY = "mindtrace_cn_nav_state";

export interface ChinaNavState {
  readonly target: "/cn/auth/overview" | "/cn/auth/onboarding";
  readonly hasJournal: boolean;
  readonly hasLongTerm: boolean;
  readonly hasMonthlyReports: boolean;
}

const navListeners = new Set<() => void>();
let cachedRawNavState: string | null | undefined = undefined;
let cachedParsedNavState: ChinaNavState | null = null;

function notifyNavListeners(): void {
  for (const listener of navListeners) {
    listener();
  }
}

function parseNavState(raw: string | null): ChinaNavState | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ChinaNavState> | null;
    if (
      !parsed ||
      (parsed.target !== "/cn/auth/overview" &&
        parsed.target !== "/cn/auth/onboarding")
    ) {
      return null;
    }
    return {
      target: parsed.target,
      hasJournal: Boolean(parsed.hasJournal),
      hasLongTerm: Boolean(parsed.hasLongTerm),
      hasMonthlyReports: Boolean(parsed.hasMonthlyReports),
    };
  } catch {
    return null;
  }
}

export function writeChinaNavState(state: ChinaNavState | null): void {
  try {
    if (state) {
      const serialized = JSON.stringify(state);
      window.sessionStorage.setItem(CHINA_NAV_STATE_KEY, serialized);
      cachedRawNavState = serialized;
      cachedParsedNavState = state;
    } else {
      window.sessionStorage.removeItem(CHINA_NAV_STATE_KEY);
      cachedRawNavState = null;
      cachedParsedNavState = null;
    }
  } catch {
    cachedRawNavState = null;
    cachedParsedNavState = state;
  }
  notifyNavListeners();
}

export function clearChinaNavState(): void {
  writeChinaNavState(null);
}

export function readChinaNavState(): ChinaNavState | null {
  try {
    const raw = window.sessionStorage.getItem(CHINA_NAV_STATE_KEY);
    if (raw === cachedRawNavState) {
      return cachedParsedNavState;
    }
    cachedRawNavState = raw;
    cachedParsedNavState = parseNavState(raw);
    return cachedParsedNavState;
  } catch {
    return null;
  }
}

function subscribeChinaNavState(listener: () => void): () => void {
  navListeners.add(listener);
  return () => {
    navListeners.delete(listener);
  };
}

function getServerChinaNavStateSnapshot(): ChinaNavState | null {
  return null;
}

export async function verifyChinaPublicNavSession(
  stored: ChinaNavState,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<ChinaNavState | null> {
  try {
    const response = await fetchImpl("/api/cn/auth/session", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      signal,
    });
    if (signal?.aborted) return stored;
    if (!response.ok) {
      clearChinaNavState();
      return null;
    }
    const payload = (await response.json()) as {
      hasProductAccess?: unknown;
    };
    if (signal?.aborted) return stored;
    const nextTarget: ChinaNavState["target"] = payload.hasProductAccess
      ? "/cn/auth/overview"
      : "/cn/auth/onboarding";
    if (nextTarget !== stored.target) {
      const updated: ChinaNavState = { ...stored, target: nextTarget };
      writeChinaNavState(updated);
      return updated;
    }
    return stored;
  } catch {
    return stored;
  }
}

export function ChinaNavLink({
  href,
  matchPrefix,
  children,
}: {
  readonly href: string;
  readonly matchPrefix?: string;
  readonly children?: ReactNode;
}) {
  const pathname = usePathname();
  const isCurrent =
    pathname === href ||
    (matchPrefix ? pathname.startsWith(matchPrefix) : false);
  return (
    <Link href={href} aria-current={isCurrent ? "page" : undefined}>
      {children}
    </Link>
  );
}

export function ChinaNavStateSync({
  state,
}: {
  readonly state: ChinaNavState | null;
}) {
  useEffect(() => {
    writeChinaNavState(state);
  }, [state]);

  return null;
}

export function ChinaPublicHeaderNav({
  currentPath,
  initialNavState = null,
}: {
  readonly currentPath: "/cn/safety" | "/cn/privacy";
  readonly initialNavState?: ChinaNavState | null;
}) {
  const storedNavState = useSyncExternalStore(
    subscribeChinaNavState,
    readChinaNavState,
    getServerChinaNavStateSnapshot,
  );
  const navState = initialNavState ?? storedNavState;

  useEffect(() => {
    if (initialNavState !== null || !storedNavState) return;

    const controller = new AbortController();
    void verifyChinaPublicNavSession(storedNavState, fetch, controller.signal);

    return () => controller.abort();
  }, [initialNavState, storedNavState]);

  if (!navState) {
    return (
      <nav className="cn-public-nav" aria-label={pub.navAriaLabel}>
        <Link
          href="/cn/safety"
          aria-current={currentPath === "/cn/safety" ? "page" : undefined}
        >
          {pub.nav.safety}
        </Link>
        <Link
          href="/cn/privacy"
          aria-current={currentPath === "/cn/privacy" ? "page" : undefined}
        >
          {pub.nav.privacy}
        </Link>
        <Link href="/cn/auth/login">{pub.nav.login}</Link>
      </nav>
    );
  }

  return (
    <nav className="cn-public-nav" aria-label={pub.navAriaLabel}>
      {navState.target === "/cn/auth/overview" && navState.hasJournal && (
        <>
          <Link href="/cn/auth/today">{j.today}</Link>
          <Link href="/cn/auth/history">{j.history}</Link>
          <Link href="/cn/auth/trends">{j.trends}</Link>
          {navState.hasLongTerm && (
            <Link href="/cn/auth/plans">{p.navTitle}</Link>
          )}
          {navState.hasMonthlyReports && (
            <Link href="/cn/auth/reports/30-day">{r.navTitle}</Link>
          )}
        </>
      )}
      <Link href={navState.target}>{t.personal}</Link>
    </nav>
  );
}
