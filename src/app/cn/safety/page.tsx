import type { Metadata } from "next";
import Link from "next/link";

import { ChinaPublicHeaderNav } from "@/features/china-public/nav";
import { ChinaThemeSync } from "@/features/china-public/theme";
import { cnPublicPages as t } from "@/i18n/messages/cn-public-pages";

export const metadata: Metadata = {
  title: t.safety.metaTitle,
  description: t.safety.metaDescription,
};

export default function ChinaPublicSafetyPage() {
  const { safety } = t;

  return (
    <div lang="zh-CN" className="cn-public-root">
      <ChinaThemeSync />
      <a className="cn-public-skip-link" href="#cn-safety-main">
        {t.skipToContent}
      </a>

      <header className="cn-public-header">
        <div className="cn-public-header-inner">
          <strong className="cn-public-brand">{t.brand}</strong>
          <ChinaPublicHeaderNav currentPath="/cn/safety" />
        </div>
      </header>

      <main
        id="cn-safety-main"
        tabIndex={-1}
        className="page-shell cn-public-shell"
      >
        <div className="content-heading cn-public-heading">
          <h1>{safety.title}</h1>
          <p>{safety.availability}</p>
        </div>

        <aside role="note" className="cn-public-banner">
          <p>{safety.boundaryBanner}</p>
        </aside>

        <div className="info-grid cn-public-grid">
          <section
            className="info-card safety-alert cn-public-card"
            aria-labelledby={safety.cards.urgent.id}
          >
            <h2 id={safety.cards.urgent.id}>{safety.cards.urgent.title}</h2>
            <p>{safety.cards.urgent.body}</p>
            <p className="cn-public-card-note">
              {safety.cards.urgent.emphasis}
            </p>
          </section>

          <section
            className="info-card cn-public-card"
            aria-labelledby={safety.cards.trustedPerson.id}
          >
            <h2 id={safety.cards.trustedPerson.id}>
              {safety.cards.trustedPerson.title}
            </h2>
            <p>{safety.cards.trustedPerson.body}</p>
          </section>

          <section
            className="info-card cn-public-card"
            aria-labelledby={safety.cards.professional.id}
          >
            <h2 id={safety.cards.professional.id}>
              {safety.cards.professional.title}
            </h2>
            <p>{safety.cards.professional.body}</p>
            <p className="cn-public-card-note">
              {safety.cards.professional.verificationNote}
            </p>
          </section>

          <section
            className="info-card cn-public-card"
            aria-labelledby={safety.cards.productBoundary.id}
          >
            <h2 id={safety.cards.productBoundary.id}>
              {safety.cards.productBoundary.title}
            </h2>
            <p>{safety.cards.productBoundary.body}</p>
          </section>
        </div>

        <section
          className="cn-public-related"
          aria-labelledby="cn-safety-related-heading"
        >
          <h2 id="cn-safety-related-heading">{safety.relatedHeading}</h2>
          <div className="cn-public-actions">
            <Link href="/cn/privacy" className="cn-public-link-button">
              {safety.relatedPrivacyLink}
            </Link>
            <Link href="/cn/auth/login" className="cn-public-link-button">
              {safety.relatedLoginLink}
            </Link>
          </div>
        </section>
      </main>

      <footer className="cn-public-footer">
        <div className="cn-public-footer-inner">
          <p>{t.footerNote}</p>
          <nav
            className="cn-public-footer-links"
            aria-label={t.footerNavAriaLabel}
          >
            <Link href="/cn/safety" aria-current="page">
              {t.nav.safety}
            </Link>
            <span aria-hidden="true">·</span>
            <Link href="/cn/privacy">{t.nav.privacy}</Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}
