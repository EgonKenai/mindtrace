"use client";

import type { CSSProperties } from "react";

import type { DailyTrendPoint, TrendMetricId } from "@/features/trends/model";
import { formatLocalDate, formatTrendNumber } from "@/features/trends/format";
import { useCurrentLocale, useMessages } from "@/i18n/use-messages";

interface TrendMetricChartProps {
  label: string;
  max: number;
  metric: TrendMetricId;
  min: number;
  points: DailyTrendPoint[];
  unit: string;
}

export function TrendMetricChart({
  label,
  max,
  metric,
  min,
  points,
  unit,
}: TrendMetricChartProps) {
  const locale = useCurrentLocale();
  const messages = useMessages();

  return (
    <section
      aria-label={messages.trends.chartAriaLabel(label)}
      className={`trend-metric-card trend-metric-${metric}`}
    >
      <div className="trend-metric-heading">
        <h2>{label}</h2>
        <span>{messages.trends.scaleLabel(min, max, unit)}</span>
      </div>
      <div className="trend-plot" role="list">
        {points.map((point) => {
          const value = point[metric];
          const valueText =
            value === null
              ? messages.trends.noData
              : `${formatTrendNumber(value, locale)}${unit}`;
          const style = {
            "--trend-height": `${value === null ? 0 : (value / max) * 100}%`,
          } as CSSProperties;

          return (
            <div
              aria-label={messages.trends.pointAriaLabel(
                formatLocalDate(point.localDate, locale),
                valueText,
              )}
              className="trend-column"
              key={point.localDate}
              role="listitem"
            >
              <span className="trend-value">{valueText}</span>
              <div aria-hidden="true" className="trend-bar-track">
                {value !== null && <span className="trend-bar" style={style} />}
              </div>
              <time dateTime={point.localDate}>
                {formatLocalDate(point.localDate, locale)}
              </time>
            </div>
          );
        })}
      </div>
    </section>
  );
}

const MULTI_LINE_SERIES = [
  { key: "mood", className: "global-chart-line-mood" },
  { key: "stress", className: "global-chart-line-stress" },
  { key: "energy", className: "global-chart-line-energy" },
] as const;

type MultiLineMetricKey = (typeof MULTI_LINE_SERIES)[number]["key"];

export function TrendMultiLineChart({
  points,
}: {
  readonly points: readonly DailyTrendPoint[];
}) {
  const locale = useCurrentLocale();
  const messages = useMessages();

  const ordered = [...points].sort((a, b) =>
    a.localDate.localeCompare(b.localDate),
  );
  const hasAnyPoint = ordered.some(
    (day) => day.mood !== null || day.stress !== null || day.energy !== null,
  );

  if (ordered.length === 0 || !hasAnyPoint) {
    return null;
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

  function buildSegments(metric: MultiLineMetricKey): string[] {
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
    <figure className="global-trend-chart-card">
      <div className="global-trend-chart-header">
        <h2>{messages.trends.lineChart.title}</h2>
        <span className="global-trend-chart-unit">
          {messages.trends.lineChart.yAxisHint}
        </span>
      </div>

      <div className="global-trend-chart-legend" aria-hidden="true">
        {MULTI_LINE_SERIES.map((series) => (
          <span key={series.key} className="global-trend-legend-item">
            <span className={`global-trend-legend-dot ${series.className}`} />
            {messages.trends.metrics[series.key]}
          </span>
        ))}
      </div>

      <svg
        className="global-trend-svg"
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={messages.trends.lineChart.ariaLabel}
      >
        {gridTicks.map((tick) => {
          const y = yAt(tick);
          return (
            <g key={tick}>
              <line
                className="global-chart-gridline"
                x1={padLeft}
                y1={y}
                x2={width - padRight}
                y2={y}
              />
              <text
                className="global-chart-axis-text"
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
              className="global-chart-axis-text"
              x={xAt(index)}
              y={height - 10}
              textAnchor="middle"
            >
              {formatLocalDate(day.localDate, locale)}
            </text>
          );
        })}

        {MULTI_LINE_SERIES.map((series) => {
          const seriesLabel = messages.trends.metrics[series.key];
          return (
            <g key={series.key} className={series.className}>
              {buildSegments(series.key).map((segPoints, segIdx) => (
                <polyline
                  key={`${series.key}-seg-${segIdx}`}
                  fill="none"
                  strokeWidth={2.5}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  points={segPoints}
                />
              ))}
              {ordered.map((day, index) => {
                const value = day[series.key];
                if (value === null) return null;
                const formattedVal = `${formatTrendNumber(value, locale)}${messages.trends.units.score}`;
                return (
                  <circle
                    key={`${series.key}-pt-${day.localDate}`}
                    cx={xAt(index)}
                    cy={yAt(value)}
                    r={3.8}
                  >
                    <title>
                      {messages.trends.lineChart.pointTooltip(
                        formatLocalDate(day.localDate, locale),
                        seriesLabel,
                        formattedVal,
                      )}
                    </title>
                  </circle>
                );
              })}
            </g>
          );
        })}
      </svg>
    </figure>
  );
}
