import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { headers } from "next/headers";
import type { ReactNode } from "react";

import { AnalyticsConsent } from "@/features/analytics/consent";
import { AnalyticsDeletion } from "@/features/analytics/deletion";
import {
  analyticsConfig,
  deletionContactEmail,
  isGlobalAnalyticsMarket,
} from "@/features/analytics/server-config";

import { GlobalThemeSync } from "@/components/global-theme";
import { SiteHeader } from "@/components/site-header";
import { isSupportedLocale, type AppLocale } from "@/i18n/config";
import { getMessages } from "@/i18n/messages";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;

  if (!isSupportedLocale(locale)) {
    return {};
  }

  const messages = getMessages(locale);

  return {
    title: {
      default: messages.metadata.title,
      template: `%s | ${messages.metadata.title}`,
    },
    description: messages.metadata.description,
    openGraph: {
      title: messages.metadata.title,
      description: messages.metadata.description,
      type: "website",
    },
    twitter: {
      card: "summary",
      title: messages.metadata.title,
      description: messages.metadata.description,
    },
  };
}

export default async function LocaleLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;

  if (!isSupportedLocale(locale)) {
    notFound();
  }

  const appLocale: AppLocale = locale;
  const analytics = analyticsConfig();

  return (
    <div className="global-shell" data-global-root="true">
      <GlobalThemeSync />
      <SiteHeader
        locale={appLocale}
        publicDemo={(await headers()).get("x-mindtrace-public-demo") === "true"}
      />
      {analytics && (
        <AnalyticsConsent
          projectKey={analytics.key}
          contactEmail={deletionContactEmail()}
        />
      )}
      {!analytics && isGlobalAnalyticsMarket() && (
        <section className="page-shell">
          <AnalyticsDeletion
            showWithdraw
            contactEmail={deletionContactEmail()}
          />
        </section>
      )}
      {children}
    </div>
  );
}
