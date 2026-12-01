import type { Metadata } from "next";
import Link from "next/link";

import { ChinaPublicHeaderNav } from "@/features/china-public/nav";
import { ChinaThemeSync } from "@/features/china-public/theme";
import { cnPublicPages as t } from "@/i18n/messages/cn-public-pages";

export const metadata: Metadata = {
  title: t.privacy.metaTitle,
  description: t.privacy.metaDescription,
};

export default function ChinaPublicPrivacyPage() {
  const { privacy } = t;

  return (
    <div lang="zh-CN" className="cn-public-root">
      <ChinaThemeSync />
      <a className="cn-public-skip-link" href="#cn-privacy-main">
        {t.skipToContent}
      </a>

      <header className="cn-public-header">
        <div className="cn-public-header-inner">
          <strong className="cn-public-brand">{t.brand}</strong>
          <ChinaPublicHeaderNav currentPath="/cn/privacy" />
        </div>
      </header>

      <main
        id="cn-privacy-main"
        tabIndex={-1}
        className="page-shell cn-public-shell"
      >
        <div className="content-heading cn-public-heading">
          <h1>{privacy.title}</h1>
          <p>{privacy.availability}</p>
        </div>

        <div className="info-grid cn-public-grid">
          <section
            className="info-card cn-public-card"
            aria-labelledby={privacy.cards.isolationAndBoundary.id}
          >
            <h2 id={privacy.cards.isolationAndBoundary.id}>
              {privacy.cards.isolationAndBoundary.title}
            </h2>
            <p>{privacy.cards.isolationAndBoundary.body}</p>
          </section>

          <section
            className="info-card cn-public-card"
            aria-labelledby={privacy.cards.dataMinimization.id}
          >
            <h2 id={privacy.cards.dataMinimization.id}>
              {privacy.cards.dataMinimization.title}
            </h2>
            <p>{privacy.cards.dataMinimization.body}</p>
          </section>

          <section
            className="info-card cn-public-card"
            aria-labelledby={privacy.cards.aiConsent.id}
          >
            <h2 id={privacy.cards.aiConsent.id}>
              {privacy.cards.aiConsent.title}
            </h2>
            <p>{privacy.cards.aiConsent.body}</p>
          </section>

          <section
            className="info-card cn-public-card"
            aria-labelledby={privacy.cards.exportAndDeletion.id}
          >
            <h2 id={privacy.cards.exportAndDeletion.id}>
              {privacy.cards.exportAndDeletion.title}
            </h2>
            <p>{privacy.cards.exportAndDeletion.body}</p>
          </section>

          <section
            className="info-card cn-public-card cn-public-card-wide"
            aria-labelledby={privacy.cards.analyticsDisabled.id}
          >
            <h2 id={privacy.cards.analyticsDisabled.id}>
              {privacy.cards.analyticsDisabled.title}
            </h2>
            <p>{privacy.cards.analyticsDisabled.body}</p>
          </section>
        </div>

        <section
          className="cn-public-related"
          aria-labelledby="cn-privacy-related-heading"
        >
          <h2 id="cn-privacy-related-heading">{privacy.relatedHeading}</h2>
          <div className="cn-public-actions">
            <Link href="/cn/safety" className="cn-public-link-button">
              {privacy.relatedSafetyLink}
            </Link>
            <Link href="/cn/auth/login" className="cn-public-link-button">
              {privacy.relatedLoginLink}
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
            <Link href="/cn/safety">{t.nav.safety}</Link>
            <span aria-hidden="true">·</span>
            <Link href="/cn/privacy" aria-current="page">
              {t.nav.privacy}
            </Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}
