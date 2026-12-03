"use client";

import { Menu, X } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type MouseEvent } from "react";

import { LanguageSwitcher } from "@/components/language-switcher";
import { LogoutButton } from "@/features/auth/components/logout-button";
import type { AppLocale } from "@/i18n/config";

interface SiteNavigationCopy {
  account: string;
  ariaLabel: string;
  closeMenu: string;
  demo: string;
  history: string;
  insights: string;
  language: string;
  languageMenu: string;
  login: string;
  longTerm: string;
  menu: string;
  more: string;
  openMenu: string;
  overview: string;
  plans: string;
  productBoundary: string;
  safety: string;
  safetyAndBoundary: string;
  settings: string;
  today: string;
  trends: string;
}

interface SiteNavigationProps {
  authenticated: boolean;
  copy: SiteNavigationCopy;
  locale: AppLocale;
}

export function SiteNavigation({
  authenticated,
  copy,
  locale,
}: SiteNavigationProps) {
  const pathname = usePathname() || `/${locale}`;
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const prefix = `/${locale}`;
  const insightsActive =
    pathname === `${prefix}/trends` || pathname === `${prefix}/long-term`;
  const safetyActive =
    pathname === `${prefix}/safety` ||
    pathname === `${prefix}/product-boundary`;
  const accountActive = authenticated
    ? pathname === `${prefix}/settings`
    : pathname === `${prefix}/login`;

  useEffect(() => {
    if (!menuOpen) {
      return;
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setMenuOpen(false);
        menuButtonRef.current?.focus();
      }
    }

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [menuOpen]);

  function currentPage(href: string) {
    return pathname === href ? "page" : undefined;
  }

  function closeAllDropdowns(except?: HTMLDetailsElement | null) {
    const navEl = navRef.current;
    if (!navEl) return;
    for (const details of navEl.querySelectorAll("details[open]")) {
      if (details !== except) {
        details.removeAttribute("open");
      }
    }
  }

  function handleNavigationClick(event: MouseEvent<HTMLElement>) {
    const target = event.target as HTMLElement;
    const summary = target.closest("summary");
    if (summary) {
      const parentDetails = summary.closest("details");
      closeAllDropdowns(parentDetails);
      return;
    }

    if (target.closest("a")) {
      closeAllDropdowns();
      setMenuOpen(false);
    }
  }

  return (
    <>
      <button
        aria-controls="site-navigation"
        aria-expanded={menuOpen}
        aria-label={menuOpen ? copy.closeMenu : copy.openMenu}
        className="site-menu-toggle"
        onClick={() => setMenuOpen((current) => !current)}
        ref={menuButtonRef}
        type="button"
      >
        {menuOpen ? (
          <X aria-hidden="true" size={19} />
        ) : (
          <Menu aria-hidden="true" size={19} />
        )}
        <span>{copy.menu}</span>
      </button>

      <nav
        aria-label={copy.ariaLabel}
        className={`site-nav${menuOpen ? " site-nav-open" : ""}`}
        id="site-navigation"
        onClick={handleNavigationClick}
        ref={navRef}
      >
        {authenticated ? (
          <>
            <Link aria-current={currentPage(prefix)} href={prefix}>
              {copy.overview}
            </Link>
            <Link
              aria-current={currentPage(`${prefix}/today`)}
              href={`${prefix}/today`}
            >
              {copy.today}
            </Link>
            <Link
              aria-current={currentPage(`${prefix}/history`)}
              href={`${prefix}/history`}
            >
              {copy.history}
            </Link>
            <details className="site-nav-dropdown">
              <summary data-current={insightsActive ? "true" : undefined}>
                {copy.insights}
              </summary>
              <div className="site-nav-dropdown-panel">
                <Link
                  aria-current={currentPage(`${prefix}/trends`)}
                  href={`${prefix}/trends`}
                >
                  {copy.trends}
                </Link>
                <Link
                  aria-current={currentPage(`${prefix}/long-term`)}
                  href={`${prefix}/long-term`}
                >
                  {copy.longTerm}
                </Link>
              </div>
            </details>
            <Link
              aria-current={currentPage(`${prefix}/plans`)}
              href={`${prefix}/plans`}
            >
              {copy.plans}
            </Link>
          </>
        ) : (
          <Link
            aria-current={currentPage(`${prefix}/demo`)}
            href={`${prefix}/demo`}
          >
            {copy.demo}
          </Link>
        )}

        <details
          className="site-nav-dropdown site-nav-secondary-group"
          data-nav-group="safety-boundary"
        >
          <summary data-current={safetyActive ? "true" : undefined}>
            {copy.safetyAndBoundary}
          </summary>
          <div className="site-nav-dropdown-panel">
            <Link
              aria-current={currentPage(`${prefix}/safety`)}
              href={`${prefix}/safety`}
            >
              {copy.safety}
            </Link>
            <Link
              aria-current={currentPage(`${prefix}/product-boundary`)}
              href={`${prefix}/product-boundary`}
            >
              {copy.productBoundary}
            </Link>
          </div>
        </details>

        <details
          className="site-nav-dropdown site-nav-language-group"
          data-nav-group="language"
        >
          <summary>{copy.languageMenu}</summary>
          <div className="site-nav-dropdown-panel">
            <LanguageSwitcher ariaLabel={copy.language} />
          </div>
        </details>

        <details
          className="site-nav-dropdown site-nav-account-group"
          data-nav-group="account"
        >
          <summary data-current={accountActive ? "true" : undefined}>
            {copy.account}
          </summary>
          <div className="site-nav-dropdown-panel">
            {authenticated ? (
              <>
                <Link
                  aria-current={currentPage(`${prefix}/settings`)}
                  href={`${prefix}/settings`}
                >
                  {copy.settings}
                </Link>
                <LogoutButton
                  className="site-nav-logout"
                  onBeforeLogout={() => {
                    closeAllDropdowns();
                    setMenuOpen(false);
                  }}
                />
              </>
            ) : (
              <Link
                aria-current={currentPage(`${prefix}/login`)}
                href={`${prefix}/login`}
              >
                {copy.login}
              </Link>
            )}
          </div>
        </details>
      </nav>
    </>
  );
}
