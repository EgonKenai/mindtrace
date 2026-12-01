import {
  analyticsConfig,
  isGlobalAnalyticsMarket,
} from "@/features/analytics/server-config";
import Link from "next/link";

import { GlobalThemeSelector } from "@/components/global-theme";
import { feedbackSurveyUrl, getMarketConfig } from "@/config/market";
import { LogoutButton } from "@/features/auth/components/logout-button";
import type { AppLocale } from "@/i18n/config";
import { defaultLocale, isSupportedLocale } from "@/i18n/config";
import { getMessages } from "@/i18n/messages";
import { formatTimeZoneLabel } from "@/i18n/time-zones";
import { getAccessState, requireSessionPage } from "@/server/auth/access";

interface SettingsPageProps {
  params: Promise<{
    locale: string;
  }>;
}

export default async function SettingsPage({ params }: SettingsPageProps) {
  const { locale } = await params;
  const appLocale: AppLocale = isSupportedLocale(locale)
    ? locale
    : defaultLocale;
  const zhCN = getMessages(appLocale);
  const user = await requireSessionPage(appLocale);
  const access = await getAccessState(user.uid);
  const market = getMarketConfig();

  return (
    <main className="page-shell narrow-shell">
      <div className="content-heading">
        <h1>{zhCN.settings.title}</h1>
      </div>
      {analyticsConfig() && (
        <p>
          <a href="#analytics-consent">{zhCN.analytics.deny}</a>
          {" · "}
          <a href="#analytics-deletion">{zhCN.analytics.deletionTitle}</a>
        </p>
      )}
      {!analyticsConfig() && isGlobalAnalyticsMarket() && (
        <p>
          <a href="#analytics-deletion">{zhCN.analytics.deletionTitle}</a>
        </p>
      )}
      <section aria-labelledby="account-status">
        <h2 id="account-status">{zhCN.settings.accountSection}</h2>
        <div className="settings-list">
          <div className="settings-row">
            <span>{zhCN.settings.timeZoneLabel}</span>
            <strong>
              {formatTimeZoneLabel(
                access.account?.timeZone ?? market.defaultTimeZone,
                appLocale,
              )}
            </strong>
          </div>
          <div className="settings-row">
            <span>{zhCN.settings.accountSection}</span>
            <strong className="status-badge">
              {access.hasProductAccess
                ? zhCN.settings.accessReady
                : zhCN.settings.accessPending}
            </strong>
          </div>
        </div>
        {!access.hasProductAccess && (
          <p>
            <Link href={`/${appLocale}/onboarding/consent`}>
              {zhCN.settings.continueConsent}
            </Link>
          </p>
        )}
        <LogoutButton />
      </section>
      <GlobalThemeSelector />
      {market.feedbackSurveyEnabled && (
        <section
          className="home-info-card settings-feedback-card"
          aria-labelledby="feedback-survey-title"
        >
          <h2 id="feedback-survey-title">{zhCN.settings.feedbackTitle}</h2>
          <p>{zhCN.settings.feedbackBody}</p>
          <a
            className="secondary-button"
            href={feedbackSurveyUrl}
            target="_blank"
            rel="noreferrer noopener"
          >
            {zhCN.settings.feedbackAction}
          </a>
        </section>
      )}
    </main>
  );
}
