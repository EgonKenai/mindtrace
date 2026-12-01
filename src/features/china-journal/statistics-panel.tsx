"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import type { ChinaStatistics } from "@/server/journal/china-statistics";
import { cnStatistics as t } from "@/i18n/messages/cn-statistics";
import { getMessages } from "@/i18n/messages";
import { TREND_METRIC_IDS } from "@/features/trends/model";

const labels = t.metrics;

const CHART_SERIES = [
  { key: "mood", className: "cn-chart-line-mood", label: labels.mood },
  { key: "stress", className: "cn-chart-line-stress", label: labels.stress },
  { key: "energy", className: "cn-chart-line-energy", label: labels.energy },
] as const;

type ChartMetricKey = (typeof CHART_SERIES)[number]["key"];

export function ChinaTrendChart({
  daily,
}: {
  readonly daily: ChinaStatistics["daily"];
}) {
  const ordered = [...daily].sort((a, b) =>
    a.localDate.localeCompare(b.localDate),
  );
  const hasAnyPoint = ordered.some(
    (day) => day.mood !== null || day.stress !== null || day.energy !== null,
  );

  if (ordered.length === 0 || !hasAnyPoint) {
    return (
      <div className="cn-trend-chart-empty" role="status">
        <p>{t.chart.empty}</p>
        <Link href="/cn/auth/today">{t.today}</Link>
      </div>
    );
  }

  const width = 640;
  const height = 240;
  const padLeft = 36;
  const padRight = 18;
  const padTop = 18;
  const padBottom = 34;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const count = ordered.length;

  const xAt = (index: number) =>
    count <= 1 ? padLeft + plotW / 2 : padLeft + (index / (count - 1)) * plotW;
  const yAt = (score: number) => {
    const clamped = Math.max(1, Math.min(10, score));
    return padTop + ((10 - clamped) / 9) * plotH;
  };

  const labelStep = count <= 8 ? 1 : Math.ceil(count / 6);
  const gridTicks = [2, 4, 6, 8, 10] as const;

  function buildSegments(metric: ChartMetricKey): string[] {
    const segments: string[] = [];
    let current: string[] = [];
    for (let i = 0; i < ordered.length; i += 1) {
      const value = ordered[i][metric];
      if (value === null) {
        if (current.length >= 2) segments.push(current.join(" "));
        current = [];
      } else {
        current.push(`${xAt(i).toFixed(1)},${yAt(value).toFixed(1)}`);
      }
    }
    if (current.length >= 2) segments.push(current.join(" "));
    return segments;
  }

  return (
    <figure className="cn-trend-chart-card">
      <div className="cn-trend-chart-header">
        <h2>{t.chart.title}</h2>
        <span className="cn-trend-chart-unit">{t.chart.yAxisHint}</span>
      </div>

      <div className="cn-trend-chart-legend" aria-hidden="true">
        {CHART_SERIES.map((series) => (
          <span key={series.key} className="cn-trend-legend-item">
            <span className={`cn-trend-legend-dot ${series.className}`} />
            {series.label}
          </span>
        ))}
      </div>

      <svg
        className="cn-trend-svg"
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={t.chart.ariaLabel}
      >
        {gridTicks.map((tick) => {
          const y = yAt(tick);
          return (
            <g key={tick}>
              <line
                className="cn-chart-gridline"
                x1={padLeft}
                y1={y}
                x2={width - padRight}
                y2={y}
              />
              <text
                className="cn-chart-axis-text"
                x={padLeft - 8}
                y={y + 4}
                textAnchor="end"
              >
                {tick}
              </text>
            </g>
          );
        })}

        {ordered.map((day, index) => {
          const showLabel =
            index === 0 || index === count - 1 || index % labelStep === 0;
          if (!showLabel) return null;
          return (
            <text
              key={day.localDate}
              className="cn-chart-axis-text"
              x={xAt(index)}
              y={height - 10}
              textAnchor="middle"
            >
              {day.localDate.slice(5)}
            </text>
          );
        })}

        {CHART_SERIES.map((series) => (
          <g key={series.key} className={series.className}>
            {buildSegments(series.key).map((points, segIdx) => (
              <polyline
                key={`${series.key}-seg-${segIdx}`}
                fill="none"
                strokeWidth={2.5}
                strokeLinecap="round"
                strokeLinejoin="round"
                points={points}
              />
            ))}
            {ordered.map((day, index) => {
              const value = day[series.key];
              if (value === null) return null;
              return (
                <circle
                  key={`${series.key}-pt-${day.localDate}`}
                  cx={xAt(index)}
                  cy={yAt(value)}
                  r={3.8}
                >
                  <title>{`${day.localDate} ${series.label}：${value}`}</title>
                </circle>
              );
            })}
          </g>
        ))}
      </svg>
    </figure>
  );
}

export function ChinaStatisticsPanel() {
  const router = useRouter();
  const [days, setDays] = useState(7),
    [retry, setRetry] = useState(0);
  const [data, setData] = useState<ChinaStatistics>(),
    [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      const session = await fetch("/api/cn/auth/session", {
        method: "POST",
        cache: "no-store",
        signal: controller.signal,
      });
      if (!session.ok) {
        router.replace("/cn/auth/login");
        return;
      }
      const state = await session.json();
      if (!state.hasProductAccess) {
        router.replace("/cn/auth/onboarding");
        return;
      }
      const response = await fetch("/api/cn/statistics", {
        method: "POST",
        cache: "no-store",
        signal: controller.signal,
        headers: {
          "Content-Type": "application/json",
          "x-mindtrace-csrf": state.csrf,
        },
        body: JSON.stringify({ days }),
      });
      if (response.status === 401) {
        router.replace("/cn/auth/login");
        return;
      }
      if (response.status === 403) {
        router.replace("/cn/auth/onboarding");
        return;
      }
      if (!response.ok) throw new Error("UNAVAILABLE");
      const result = await response.json();
      if (!controller.signal.aborted) setData(result.data);
    })().catch(() => {
      if (!controller.signal.aborted) setError(true);
    });
    return () => controller.abort();
  }, [days, retry, router]);
  return (
    <section
      className="stack"
      style={{ minWidth: 0, overflowWrap: "anywhere" }}
    >
      <h1>{t.title}</h1>
      <p>{t.intro}</p>
      <div role="group" aria-label={t.title}>
        {[7, 30].map((n) => (
          <button
            key={n}
            type="button"
            aria-pressed={days === n}
            onClick={() => {
              if (days !== n) {
                setData(undefined);
                setError(false);
                setDays(n);
              }
            }}
          >
            {n === 7 ? t.seven : t.thirty}
          </button>
        ))}
      </div>
      {error ? (
        <p role="alert">
          {t.error}{" "}
          <button
            onClick={() => {
              setData(undefined);
              setError(false);
              setRetry((n) => n + 1);
            }}
          >
            {t.retry}
          </button>
        </p>
      ) : !data ? (
        <p role="status">{t.loading}</p>
      ) : (
        <>
          <ChinaTrendChart daily={data.daily} />
          <h2>{t.summary}</h2>
          <p>
            {data.startDate} — {data.endDate} · {data.timeZone}
          </p>
          <p>
            {t.count}：{data.current.entryCount} · {t.recorded}：
            {data.current.recordedDays}
          </p>
          {data.status !== "ready" && (
            <p>
              {data.status === "empty" ? t.empty : t.insufficient}{" "}
              <Link href="/cn/auth/today">{t.today}</Link>
            </p>
          )}
          <dl>
            {TREND_METRIC_IDS.map((metric) => (
              <div key={metric}>
                <dt>{labels[metric]}</dt>
                <dd>
                  {t.average}：{data.current.averages[metric] ?? "—"} ·{" "}
                  {t.change}：
                  {data.changes[metric] === null
                    ? t.noComparison
                    : data.changes[metric]}
                </dd>
              </div>
            ))}
          </dl>
          <h2>{t.tags}</h2>
          {data.current.tags.length ? (
            <ul>
              {data.current.tags.map(({ tag, count }) => (
                <li key={tag}>
                  {getMessages("zh-CN").journal.eventTags[
                    tag as keyof ReturnType<
                      typeof getMessages
                    >["journal"]["eventTags"]
                  ] ?? tag}
                  ：{count}
                </li>
              ))}
            </ul>
          ) : (
            <p>{t.none}</p>
          )}
          <p>{t.note}</p>
          <details>
            <summary>{t.details}</summary>
            {data.daily.map((day) => (
              <section key={day.localDate}>
                <h3>
                  {day.localDate} · {t.count}：{day.entryCount}
                </h3>
                <dl>
                  {TREND_METRIC_IDS.map((metric) => (
                    <div key={metric}>
                      <dt>{labels[metric]}</dt>
                      <dd>{day[metric] ?? "—"}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            ))}
          </details>
        </>
      )}
    </section>
  );
}
