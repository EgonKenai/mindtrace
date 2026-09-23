"use client";

import {
  ArrowRight,
  CalendarCheck2,
  History,
  Lightbulb,
  ListChecks,
  RefreshCw,
} from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import {
  formatLocalDateLong,
  formatTrendNumber,
} from "@/features/trends/format";
import type { RecentTrends } from "@/features/trends/model";
import {
  getRecentTrendsRequest,
  TrendsApiError,
} from "@/features/trends/trends-api";
import { useCurrentLocale, useMessages } from "@/i18n/use-messages";

export function OverviewDashboard() {
  const locale = useCurrentLocale();
  const messages = useMessages();
  const [trends, setTrends] = useState<RecentTrends | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  const loadOverview = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(false);

    try {
      setTrends(await getRecentTrendsRequest(signal));
    } catch (requestError) {
      if (signal?.aborted) {
        return;
      }

      if (
        requestError instanceof TrendsApiError &&
        ["UNAUTHENTICATED", "CONSENT_REQUIRED"].includes(requestError.code)
      ) {
        return;
      }

      setError(true);
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();

    void getRecentTrendsRequest(controller.signal)
      .then((result) => setTrends(result))
      .catch((requestError: unknown) => {
        if (controller.signal.aborted) {
          return;
        }

        if (
          requestError instanceof TrendsApiError &&
          ["UNAUTHENTICATED", "CONSENT_REQUIRED"].includes(requestError.code)
        ) {
          return;
        }

        setError(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });

    return () => controller.abort();
  }, []);

  const today = trends?.points.find(
    (point) => point.localDate === trends.endDate,
  );
  const recordedDays =
    trends?.points.filter((point) => point.entryCount > 0).length ?? 0;
  const latestRecordedPoint = trends
    ? [...trends.points].reverse().find((point) => point.entryCount > 0)
    : undefined;
  const formatMetric = (value: number | null) =>
    value === null ? messages.trends.noData : formatTrendNumber(value, locale);

  return (
    <main className="page-shell home-dashboard">
      <section className="home-hero" aria-labelledby="home-title">
        <p className="eyebrow">{messages.home.eyebrow}</p>
        <h1 id="home-title">{messages.home.title}</h1>
        <p>{messages.home.intro}</p>
      </section>

      <section className="overview-grid" aria-label={messages.home.statusLabel}>
        <article className="overview-card overview-today-card">
          <CalendarCheck2 aria-hidden="true" size={24} />
          <div>
            <h2>{messages.home.todayTitle}</h2>
            {loading ? (
              <p role="status">{messages.home.loading}</p>
            ) : error || !trends ? (
              <>
                <p>{messages.home.loadFailed}</p>
                <button
                  className="text-button"
                  onClick={() => void loadOverview()}
                  type="button"
                >
                  <RefreshCw aria-hidden="true" size={16} />
                  {messages.common.retryAction}
                </button>
              </>
            ) : (
              <>
                <strong className="overview-status-value">
                  {messages.home.todayStatus(today?.entryCount ?? 0)}
                </strong>
                <p>{messages.home.todayBody(today?.entryCount ?? 0)}</p>
              </>
            )}
          </div>
          <Link className="primary-button" href={`/${locale}/today`}>
            {messages.home.primaryAction}
            <ArrowRight aria-hidden="true" size={18} />
          </Link>
        </article>

        <article className="overview-card">
          <Lightbulb aria-hidden="true" size={24} />
          <div>
            <h2>{messages.home.recentTitle}</h2>
            {loading ? (
              <p role="status">{messages.home.loading}</p>
            ) : latestRecordedPoint ? (
              <>
                <strong className="overview-status-value">
                  {messages.home.recentStatus(recordedDays, trends?.days ?? 7)}
                </strong>
                <p>
                  {messages.home.latestRecordDate(
                    formatLocalDateLong(latestRecordedPoint.localDate, locale),
                  )}
                </p>
                <dl className="overview-metrics">
                  <div>
                    <dt>{messages.trends.metrics.mood}</dt>
                    <dd>{formatMetric(latestRecordedPoint.mood)}</dd>
                  </div>
                  <div>
                    <dt>{messages.trends.metrics.stress}</dt>
                    <dd>{formatMetric(latestRecordedPoint.stress)}</dd>
                  </div>
                  <div>
                    <dt>{messages.trends.metrics.energy}</dt>
                    <dd>{formatMetric(latestRecordedPoint.energy)}</dd>
                  </div>
                </dl>
              </>
            ) : (
              <p>
                {error ? messages.home.loadFailed : messages.home.noRecentData}
              </p>
            )}
          </div>
          <Link className="secondary-button" href={`/${locale}/trends`}>
            {messages.home.viewInsights}
          </Link>
        </article>
      </section>

      <section className="overview-next" aria-labelledby="overview-next-title">
        <div className="section-heading">
          <h2 id="overview-next-title">{messages.home.nextTitle}</h2>
          <p>{messages.home.nextIntro}</p>
        </div>
        <div className="overview-link-grid">
          <Link href={`/${locale}/history`}>
            <History aria-hidden="true" size={20} />
            <span>
              <strong>{messages.home.historyAction}</strong>
              <small>{messages.home.historyBody}</small>
            </span>
          </Link>
          <Link href={`/${locale}/long-term`}>
            <Lightbulb aria-hidden="true" size={20} />
            <span>
              <strong>{messages.home.insightsAction}</strong>
              <small>{messages.home.insightsBody}</small>
            </span>
          </Link>
          <Link href={`/${locale}/plans`}>
            <ListChecks aria-hidden="true" size={20} />
            <span>
              <strong>{messages.home.plansAction}</strong>
              <small>{messages.home.plansBody}</small>
            </span>
          </Link>
        </div>
      </section>

      <section className="home-safety-strip" aria-labelledby="home-ai-title">
        <div>
          <h2 id="home-ai-title">{messages.home.aiBoundaryTitle}</h2>
          <p>{messages.home.aiBoundaryBody}</p>
        </div>
        <div className="home-safety-actions">
          <Link className="secondary-button" href={`/${locale}/safety`}>
            {messages.home.safetyAction}
          </Link>
          <Link
            className="secondary-button"
            href={`/${locale}/product-boundary`}
          >
            {messages.home.boundaryAction}
          </Link>
        </div>
      </section>
    </main>
  );
}
