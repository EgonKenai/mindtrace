import fs from "node:fs";
import path from "node:path";
import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";

import { ChinaThemeSync } from "@/features/china-public/theme";
import { cnLanding as t } from "@/i18n/messages/cn-landing";

export const metadata: Metadata = {
  title: t.metaTitle,
  description: t.metaDescription,
};

type FeatureId = (typeof t.features)[number]["id"];

function hasLandingScreenshot(filename: string): boolean {
  try {
    return fs.existsSync(
      path.join(process.cwd(), "public", "images", "cn-landing", filename),
    );
  } catch {
    return false;
  }
}

function FeatureSvgPreview({
  id,
  alt,
}: {
  readonly id: FeatureId;
  readonly alt: string;
}) {
  if (id === "today") {
    return (
      <svg
        className="cn-landing-svg"
        viewBox="0 0 400 230"
        role="img"
        aria-label={alt}
      >
        <rect
          className="cn-svg-card"
          x="16"
          y="14"
          width="176"
          height="62"
          rx="8"
        />
        <rect
          className="cn-svg-card"
          x="208"
          y="14"
          width="176"
          height="62"
          rx="8"
        />
        <rect
          className="cn-svg-card"
          x="16"
          y="88"
          width="176"
          height="62"
          rx="8"
        />
        <rect
          className="cn-svg-card"
          x="208"
          y="88"
          width="176"
          height="62"
          rx="8"
        />
        <rect
          className="cn-svg-bar-mood"
          x="30"
          y="48"
          width="112"
          height="10"
          rx="5"
        />
        <rect
          className="cn-svg-bar-stress"
          x="222"
          y="48"
          width="76"
          height="10"
          rx="5"
        />
        <rect
          className="cn-svg-bar-energy"
          x="30"
          y="122"
          width="100"
          height="10"
          rx="5"
        />
        <rect
          className="cn-svg-bar-mood"
          x="222"
          y="122"
          width="124"
          height="10"
          rx="5"
        />
        <rect
          className="cn-svg-muted"
          x="30"
          y="28"
          width="48"
          height="8"
          rx="4"
        />
        <rect
          className="cn-svg-muted"
          x="222"
          y="28"
          width="48"
          height="8"
          rx="4"
        />
        <rect
          className="cn-svg-muted"
          x="30"
          y="102"
          width="48"
          height="8"
          rx="4"
        />
        <rect
          className="cn-svg-muted"
          x="222"
          y="102"
          width="64"
          height="8"
          rx="4"
        />
        <rect
          className="cn-svg-pill-active"
          x="16"
          y="166"
          width="68"
          height="24"
          rx="12"
        />
        <rect
          className="cn-svg-pill"
          x="94"
          y="166"
          width="68"
          height="24"
          rx="12"
        />
        <rect
          className="cn-svg-pill-active"
          x="172"
          y="166"
          width="68"
          height="24"
          rx="12"
        />
        <rect
          className="cn-svg-pill"
          x="250"
          y="166"
          width="68"
          height="24"
          rx="12"
        />
        <rect
          className="cn-svg-cta"
          x="276"
          y="198"
          width="108"
          height="20"
          rx="6"
        />
      </svg>
    );
  }

  if (id === "trends") {
    return (
      <svg
        className="cn-landing-svg"
        viewBox="0 0 400 230"
        role="img"
        aria-label={alt}
      >
        <line className="cn-svg-grid" x1="28" y1="42" x2="380" y2="42" />
        <line className="cn-svg-grid" x1="28" y1="92" x2="380" y2="92" />
        <line className="cn-svg-grid" x1="28" y1="142" x2="380" y2="142" />
        <line className="cn-svg-grid" x1="28" y1="192" x2="380" y2="192" />
        <polyline
          className="cn-svg-line-mood"
          fill="none"
          strokeWidth="3"
          strokeLinecap="round"
          strokeLinejoin="round"
          points="36,134 94,104 152,112 210,76 268,84 326,62 372,54"
        />
        <polyline
          className="cn-svg-line-stress"
          fill="none"
          strokeWidth="3"
          strokeLinecap="round"
          strokeLinejoin="round"
          points="36,88 94,116 152,102 210,136 268,128 326,154 372,148"
        />
        <polyline
          className="cn-svg-line-energy"
          fill="none"
          strokeWidth="3"
          strokeLinecap="round"
          strokeLinejoin="round"
          points="36,156 94,132 152,124 210,104 268,108 326,88 372,82"
        />
        <circle className="cn-svg-dot-mood" cx="210" cy="76" r="4.5" />
        <circle className="cn-svg-dot-mood" cx="372" cy="54" r="4.5" />
        <circle className="cn-svg-dot-stress" cx="210" cy="136" r="4.5" />
        <circle className="cn-svg-dot-energy" cx="326" cy="88" r="4.5" />
        <rect
          className="cn-svg-bar-mood"
          x="28"
          y="16"
          width="44"
          height="8"
          rx="4"
        />
        <rect
          className="cn-svg-bar-stress"
          x="84"
          y="16"
          width="44"
          height="8"
          rx="4"
        />
        <rect
          className="cn-svg-bar-energy"
          x="140"
          y="16"
          width="44"
          height="8"
          rx="4"
        />
      </svg>
    );
  }

  if (id === "history") {
    const days = Array.from({ length: 28 }, (_, index) => index);
    const activeSet = new Set([
      1, 2, 4, 6, 8, 9, 11, 14, 15, 16, 19, 21, 22, 24, 26,
    ]);
    return (
      <svg
        className="cn-landing-svg"
        viewBox="0 0 400 230"
        role="img"
        aria-label={alt}
      >
        <rect
          className="cn-svg-pill"
          x="20"
          y="12"
          width="54"
          height="22"
          rx="6"
        />
        <rect
          className="cn-svg-muted"
          x="150"
          y="17"
          width="100"
          height="12"
          rx="6"
        />
        <rect
          className="cn-svg-pill"
          x="326"
          y="12"
          width="54"
          height="22"
          rx="6"
        />
        {days.map((idx) => {
          const col = idx % 7;
          const row = Math.floor(idx / 7);
          const x = 20 + col * 52;
          const y = 46 + row * 44;
          const has = activeSet.has(idx);
          return (
            <g key={idx}>
              <rect
                className={has ? "cn-svg-pill-active" : "cn-svg-card"}
                x={x}
                y={y}
                width="44"
                height="36"
                rx="7"
              />
              <circle
                className={has ? "cn-svg-dot-mood" : "cn-svg-dot-empty"}
                cx={x + 22}
                cy={y + 26}
                r="3.5"
              />
            </g>
          );
        })}
      </svg>
    );
  }

  if (id === "plans") {
    return (
      <svg
        className="cn-landing-svg"
        viewBox="0 0 400 230"
        role="img"
        aria-label={alt}
      >
        <rect
          className="cn-svg-card"
          x="16"
          y="14"
          width="368"
          height="66"
          rx="10"
        />
        <rect
          className="cn-svg-bar-mood"
          x="32"
          y="30"
          width="96"
          height="10"
          rx="5"
        />
        <rect
          className="cn-svg-muted"
          x="32"
          y="50"
          width="260"
          height="8"
          rx="4"
        />
        <rect
          className="cn-svg-card"
          x="16"
          y="92"
          width="368"
          height="124"
          rx="10"
        />
        <rect
          className="cn-svg-muted"
          x="32"
          y="108"
          width="110"
          height="10"
          rx="5"
        />
        <circle className="cn-svg-dot-mood" cx="40" cy="142" r="6" />
        <rect
          className="cn-svg-muted"
          x="58"
          y="138"
          width="210"
          height="8"
          rx="4"
        />
        <circle className="cn-svg-dot-mood" cx="40" cy="170" r="6" />
        <rect
          className="cn-svg-muted"
          x="58"
          y="166"
          width="184"
          height="8"
          rx="4"
        />
        <circle className="cn-svg-dot-empty" cx="40" cy="198" r="6" />
        <rect
          className="cn-svg-muted"
          x="58"
          y="194"
          width="232"
          height="8"
          rx="4"
        />
      </svg>
    );
  }

  return (
    <svg
      className="cn-landing-svg"
      viewBox="0 0 400 230"
      role="img"
      aria-label={alt}
    >
      <rect
        className="cn-svg-card"
        x="16"
        y="16"
        width="368"
        height="88"
        rx="10"
      />
      <rect
        className="cn-svg-bar-mood"
        x="16"
        y="16"
        width="6"
        height="88"
        rx="3"
      />
      <rect
        className="cn-svg-bar-mood"
        x="36"
        y="34"
        width="124"
        height="10"
        rx="5"
      />
      <rect
        className="cn-svg-muted"
        x="36"
        y="56"
        width="310"
        height="8"
        rx="4"
      />
      <rect
        className="cn-svg-muted"
        x="36"
        y="74"
        width="248"
        height="8"
        rx="4"
      />
      <rect
        className="cn-svg-card"
        x="16"
        y="118"
        width="176"
        height="96"
        rx="10"
      />
      <rect
        className="cn-svg-card"
        x="208"
        y="118"
        width="176"
        height="96"
        rx="10"
      />
      <rect
        className="cn-svg-bar-energy"
        x="32"
        y="136"
        width="82"
        height="10"
        rx="5"
      />
      <rect
        className="cn-svg-muted"
        x="32"
        y="158"
        width="136"
        height="8"
        rx="4"
      />
      <rect
        className="cn-svg-cta"
        x="32"
        y="180"
        width="92"
        height="20"
        rx="6"
      />
      <rect
        className="cn-svg-bar-stress"
        x="224"
        y="136"
        width="82"
        height="10"
        rx="5"
      />
      <rect
        className="cn-svg-muted"
        x="224"
        y="158"
        width="136"
        height="8"
        rx="4"
      />
      <rect
        className="cn-svg-pill"
        x="224"
        y="180"
        width="92"
        height="20"
        rx="6"
      />
    </svg>
  );
}

export default function ChinaLandingPage() {
  return (
    <main lang="zh-CN" className="page-shell auth-shell cn-landing-shell">
      <ChinaThemeSync />
      <header>
        <strong>{t.brand}</strong>
        <nav aria-label={t.navAriaLabel}>
          <Link href="/cn/auth/login">{t.nav.login}</Link>
          <Link href="/cn/auth/register">{t.nav.register}</Link>
        </nav>
      </header>

      <section className="cn-landing-hero" aria-labelledby="cn-landing-title">
        <div className="cn-landing-hero-copy">
          <h1 id="cn-landing-title">{t.hero.title}</h1>
          <p className="cn-landing-subtitle">{t.hero.subtitle}</p>
          <div className="cn-landing-actions">
            <Link
              href="/cn/auth/register"
              className="primary-button button-link"
            >
              {t.hero.primaryCta}
            </Link>
            <Link
              href="/cn/auth/login"
              className="secondary-button button-link"
            >
              {t.hero.secondaryCta}
            </Link>
          </div>
          <p className="cn-landing-note">{t.hero.boundaryNote}</p>
        </div>
      </section>

      <section
        className="cn-landing-features"
        aria-labelledby="cn-landing-features-heading"
      >
        <div className="cn-landing-section-head">
          <h2 id="cn-landing-features-heading">{t.featuresHeading}</h2>
          <p>{t.featuresIntro}</p>
        </div>

        <div className="cn-landing-feature-list">
          {t.features.map((item) => {
            const useRealImage = hasLandingScreenshot(item.screenshot);
            return (
              <article key={item.id} className="cn-landing-feature-card">
                <div className="cn-landing-feature-copy">
                  <span className="cn-landing-step">{item.step}</span>
                  <h3>{item.title}</h3>
                  <p>{item.description}</p>
                </div>

                <div className="cn-landing-browser-frame">
                  <div className="cn-landing-browser-bar" aria-hidden="true">
                    <span className="cn-landing-browser-dots">
                      <i />
                      <i />
                      <i />
                    </span>
                    <span className="cn-landing-browser-url">
                      {item.routeLabel}
                    </span>
                  </div>
                  <div className="cn-landing-browser-body">
                    {useRealImage ? (
                      <Image
                        src={`/images/cn-landing/${item.screenshot}`}
                        alt={item.alt}
                        width={1200}
                        height={750}
                        unoptimized
                        className="cn-landing-screenshot"
                      />
                    ) : (
                      <FeatureSvgPreview id={item.id} alt={item.alt} />
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      </section>

      <section className="cn-landing-cta-band" aria-labelledby="cn-landing-cta">
        <h2 id="cn-landing-cta">{t.bottomCta.title}</h2>
        <p>{t.bottomCta.subtitle}</p>
        <div className="cn-landing-actions">
          <Link href="/cn/auth/register" className="primary-button button-link">
            {t.bottomCta.primaryCta}
          </Link>
          <Link href="/cn/auth/login" className="secondary-button button-link">
            {t.bottomCta.secondaryCta}
          </Link>
        </div>
      </section>

      <footer className="cn-landing-footer" role="contentinfo">
        <h2>{t.footer.disclaimerTitle}</h2>
        <p>{t.footer.disclaimerBody}</p>
        <div className="cn-landing-footer-links">
          <Link href="/cn/safety">{t.footer.safetyLink}</Link>
          <Link href="/cn/privacy">{t.footer.privacyLink}</Link>
        </div>
      </footer>
    </main>
  );
}
