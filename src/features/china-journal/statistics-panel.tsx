"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import type { ChinaStatistics } from "@/server/journal/china-statistics";
import { cnStatistics as t } from "@/i18n/messages/cn-statistics";
import { getMessages } from "@/i18n/messages";
import { TREND_METRIC_IDS } from "@/features/trends/model";

const labels = t.metrics;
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
