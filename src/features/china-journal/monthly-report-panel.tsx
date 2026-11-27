"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { cnMonthlyReport as t } from "@/i18n/messages/cn-monthly-report";
import {
  CHINA_REPORT_MIN_ENTRY_DAYS,
  type ChinaMonthlyReportRecord,
  type ChinaMonthlyReportStatistics,
} from "@/lib/validation/china-reports-billing";

export interface ChinaMonthlyReportOverviewPayload {
  readonly featureEnabled: boolean;
  readonly entitled: boolean;
  readonly hasAiAccess: boolean;
  readonly reports: readonly ChinaMonthlyReportRecord[];
  readonly report?: ChinaMonthlyReportRecord;
}

export interface ChinaMonthlyReportGenerationPayload {
  readonly status: "pending" | "ready" | "insufficient_data" | "failed";
  readonly created: boolean;
  readonly idempotentHit: boolean;
  readonly reasonCodes: readonly string[];
  readonly report: ChinaMonthlyReportRecord | null;
  readonly statistics: ChinaMonthlyReportStatistics;
  readonly requiredDays: number;
  readonly remainingDaysNeeded: number;
}

export class ChinaMonthlyReportClientError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "ChinaMonthlyReportClientError";
  }
}

export function mapMonthlyReportErrorMessage(code: string): string {
  const table = t.errors as Readonly<Record<string, string>>;
  return table[code] ?? t.errors.UNAVAILABLE;
}

async function fetchSessionCsrf(
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<{ readonly csrf: string; readonly hasProductAccess: boolean }> {
  const response = await fetchImpl("/api/cn/auth/session", {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    signal,
  });
  if (!response.ok) {
    throw new ChinaMonthlyReportClientError(
      response.status === 400 || response.status === 401
        ? "UNAUTHENTICATED"
        : "UNAVAILABLE",
    );
  }
  const payload = (await response.json()) as {
    csrf?: unknown;
    hasProductAccess?: unknown;
  };
  if (typeof payload.csrf !== "string" || payload.csrf.length === 0) {
    throw new ChinaMonthlyReportClientError("UNAUTHENTICATED");
  }
  return {
    csrf: payload.csrf,
    hasProductAccess: payload.hasProductAccess !== false,
  };
}

function parseErrorCode(
  response: Response,
  payload: { error?: { code?: unknown } } | null,
): string {
  if (typeof payload?.error?.code === "string") {
    return payload.error.code;
  }
  if (response.status === 401) return "UNAUTHENTICATED";
  if (response.status === 403) return "CONSENT_REQUIRED";
  if (response.status === 404) return "NOT_FOUND";
  if (response.status === 409) return "CONFLICT";
  return "UNAVAILABLE";
}

export async function loadChinaMonthlyReportOverview(
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<ChinaMonthlyReportOverviewPayload> {
  const response = await fetchImpl("/api/cn/reports/30-day", {
    method: "GET",
    credentials: "same-origin",
    cache: "no-store",
    signal,
  });
  let payload: {
    data?: ChinaMonthlyReportOverviewPayload;
    error?: { code?: unknown };
  } | null = null;
  try {
    payload = (await response.json()) as {
      data?: ChinaMonthlyReportOverviewPayload;
      error?: { code?: unknown };
    };
  } catch {
    payload = null;
  }
  if (!response.ok || !payload?.data) {
    throw new ChinaMonthlyReportClientError(parseErrorCode(response, payload));
  }
  return payload.data;
}

export async function requestChinaMonthlyReportGeneration(
  input: { readonly periodEnd?: string; readonly locale?: "zh-CN" | "en" } = {},
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<ChinaMonthlyReportGenerationPayload> {
  const session = await fetchSessionCsrf(fetchImpl, signal);
  if (!session.hasProductAccess) {
    throw new ChinaMonthlyReportClientError("CONSENT_REQUIRED");
  }

  const response = await fetchImpl("/api/cn/reports/30-day", {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    signal,
    headers: {
      "Content-Type": "application/json",
      "x-mindtrace-csrf": session.csrf,
    },
    body: JSON.stringify({
      ...(input.periodEnd ? { periodEnd: input.periodEnd } : {}),
      locale: input.locale ?? "zh-CN",
    }),
  });

  let payload: {
    data?: ChinaMonthlyReportGenerationPayload;
    error?: { code?: unknown };
  } | null = null;
  try {
    payload = (await response.json()) as {
      data?: ChinaMonthlyReportGenerationPayload;
      error?: { code?: unknown };
    };
  } catch {
    payload = null;
  }

  if (!response.ok || !payload?.data) {
    throw new ChinaMonthlyReportClientError(parseErrorCode(response, payload));
  }
  return payload.data;
}

function formatAverage(value: number | null): string {
  return value === null ? "—" : String(value);
}

export interface ChinaMonthlyReportViewProps {
  readonly loading: boolean;
  readonly generating: boolean;
  readonly errorCode: string | null;
  readonly overview: ChinaMonthlyReportOverviewPayload | null;
  readonly generationResult: ChinaMonthlyReportGenerationPayload | null;
  readonly selectedReportId: string | null;
  readonly onRetry: () => void;
  readonly onGenerate: () => void;
  readonly onSelectReport: (reportId: string) => void;
}

export function ChinaMonthlyReportView({
  loading,
  generating,
  errorCode,
  overview,
  generationResult,
  selectedReportId,
  onRetry,
  onGenerate,
  onSelectReport,
}: ChinaMonthlyReportViewProps) {
  const reports = overview?.reports ?? [];
  const activeReport =
    reports.find((item) => item.id === selectedReportId) ??
    generationResult?.report ??
    reports[0] ??
    null;

  const canGenerate = Boolean(
    overview &&
    overview.featureEnabled &&
    overview.entitled &&
    overview.hasAiAccess &&
    !generating,
  );

  return (
    <section className="card" aria-labelledby="cn-monthly-report-heading">
      <h1 id="cn-monthly-report-heading">{t.title}</h1>
      <p>{t.intro}</p>

      <aside role="note" className="safety-banner">
        <p>{t.safetyDisclaimer}</p>
        <p>
          <Link href="/zh-CN/safety">{t.safetyResourcesLink}</Link>
          {" · "}
          <Link href="/cn/auth/overview">{t.overviewLink}</Link>
          {" · "}
          <Link href="/cn/auth/today">{t.todayLink}</Link>
        </p>
      </aside>

      {loading && <p role="status">{t.loading}</p>}

      {errorCode && (
        <div role="alert" className="error-box">
          <p>{mapMonthlyReportErrorMessage(errorCode)}</p>
          <p>
            <button type="button" onClick={onRetry}>
              {t.retry}
            </button>
            {errorCode === "UNAUTHENTICATED" && (
              <>
                {" "}
                <Link href="/cn/auth/login">{t.loginLink}</Link>
              </>
            )}
            {errorCode === "CONSENT_REQUIRED" && (
              <>
                {" "}
                <Link href="/cn/auth/onboarding">{t.onboardingLink}</Link>
              </>
            )}
          </p>
        </div>
      )}

      {!loading && overview && (
        <>
          {!overview.featureEnabled && (
            <div role="status" className="notice-box">
              <p>{t.statusBanners.featureDisabled}</p>
            </div>
          )}

          {overview.featureEnabled && !overview.entitled && (
            <div role="status" className="notice-box">
              <p>{t.statusBanners.entitlementRequired}</p>
            </div>
          )}

          {overview.featureEnabled &&
            overview.entitled &&
            !overview.hasAiAccess && (
              <div role="status" className="notice-box">
                <p>{t.statusBanners.aiConsentRequired}</p>
                <p>
                  <Link href="/cn/auth/overview">{t.overviewLink}</Link>
                </p>
              </div>
            )}

          {overview.featureEnabled &&
            overview.entitled &&
            overview.hasAiAccess && (
              <div>
                <button
                  type="button"
                  disabled={!canGenerate}
                  onClick={onGenerate}
                >
                  {generating ? t.generatingButton : t.generateButton}
                </button>
              </div>
            )}

          {generationResult?.status === "insufficient_data" && (
            <section
              role="status"
              aria-labelledby="cn-report-insufficient-heading"
            >
              <h2 id="cn-report-insufficient-heading">
                {t.insufficientData.title}
              </h2>
              <p>
                {t.insufficientData.descriptionPrefix}
                {generationResult.requiredDays || CHINA_REPORT_MIN_ENTRY_DAYS}
                {t.insufficientData.descriptionMiddle}
                {generationResult.statistics.entryDayCount}
                {t.insufficientData.descriptionSuffix}
                {generationResult.remainingDaysNeeded}
                {t.insufficientData.descriptionEnd}
              </p>
              <p>{t.insufficientData.hint}</p>
              <p>
                <Link href="/cn/auth/today">{t.todayLink}</Link>
              </p>
            </section>
          )}

          {generationResult?.idempotentHit &&
            generationResult.status === "ready" && (
              <p role="status">{t.statusBanners.idempotentHit}</p>
            )}

          {generationResult?.status === "pending" && (
            <p role="status">{t.statusBanners.pendingNotice}</p>
          )}

          {reports.length > 1 && (
            <nav aria-label={t.history.title}>
              <h2>{t.history.title}</h2>
              <ul>
                {reports.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      aria-pressed={activeReport?.id === item.id}
                      onClick={() => onSelectReport(item.id)}
                    >
                      {item.periodStart} ~ {item.periodEnd}
                    </button>
                  </li>
                ))}
              </ul>
            </nav>
          )}

          {!activeReport &&
            overview.featureEnabled &&
            generationResult?.status !== "insufficient_data" && (
              <p>{t.history.empty}</p>
            )}

          {activeReport && activeReport.content && (
            <article aria-labelledby="cn-report-active-heading">
              <h2 id="cn-report-active-heading">
                {t.sections.periodLabel}：{activeReport.periodStart} ~{" "}
                {activeReport.periodEnd}
              </h2>
              <p>
                {activeReport.sourceType === "rules_fallback" ||
                activeReport.safetyLabel === "safe_fallback"
                  ? t.sections.safeFallbackBadge
                  : t.sections.aiGeneratedBadge}
              </p>
              {(activeReport.sourceType === "rules_fallback" ||
                activeReport.safetyLabel === "safe_fallback") && (
                <p role="status">{t.statusBanners.safeFallbackNotice}</p>
              )}

              <dl>
                <div>
                  <dt>{t.sections.daysRecordedLabel}</dt>
                  <dd>{activeReport.statistics.entryDayCount}</dd>
                </div>
                <div>
                  <dt>{t.sections.entriesCountLabel}</dt>
                  <dd>{activeReport.statistics.entryCount}</dd>
                </div>
                <div>
                  <dt>{t.sections.missingDaysLabel}</dt>
                  <dd>{activeReport.statistics.missingDayCount}</dd>
                </div>
              </dl>

              <section aria-labelledby="cn-report-metrics-heading">
                <h3 id="cn-report-metrics-heading">
                  {t.sections.metricsTitle}
                </h3>
                <p>{t.sections.metricsNote}</p>
                <dl>
                  <div>
                    <dt>{t.sections.metrics.mood}</dt>
                    <dd>
                      {formatAverage(activeReport.statistics.averages.mood)}
                    </dd>
                  </div>
                  <div>
                    <dt>{t.sections.metrics.stress}</dt>
                    <dd>
                      {formatAverage(activeReport.statistics.averages.stress)}
                    </dd>
                  </div>
                  <div>
                    <dt>{t.sections.metrics.energy}</dt>
                    <dd>
                      {formatAverage(activeReport.statistics.averages.energy)}
                    </dd>
                  </div>
                  <div>
                    <dt>{t.sections.metrics.sleepHours}</dt>
                    <dd>
                      {formatAverage(
                        activeReport.statistics.averages.sleepHours,
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>{t.sections.metrics.sleepQuality}</dt>
                    <dd>
                      {formatAverage(
                        activeReport.statistics.averages.sleepQuality,
                      )}
                    </dd>
                  </div>
                </dl>
              </section>

              <section aria-labelledby="cn-report-overview-heading">
                <h3 id="cn-report-overview-heading">
                  {t.sections.overviewTitle}
                </h3>
                <p>{activeReport.content.overview}</p>
              </section>

              <section aria-labelledby="cn-report-stressors-heading">
                <h3 id="cn-report-stressors-heading">
                  {t.sections.stressorsTitle}
                </h3>
                {activeReport.content.recurringStressors.length === 0 ? (
                  <p>{t.sections.noStressors}</p>
                ) : (
                  <ul>
                    {activeReport.content.recurringStressors.map(
                      (item, idx) => (
                        <li key={`${item.label}-${idx}`}>
                          <strong>{item.label}</strong>：{item.observation}
                        </li>
                      ),
                    )}
                  </ul>
                )}
              </section>

              <section aria-labelledby="cn-report-associations-heading">
                <h3 id="cn-report-associations-heading">
                  {t.sections.associationsTitle}
                </h3>
                {activeReport.content.possibleAssociations.length === 0 ? (
                  <p>{t.sections.noAssociations}</p>
                ) : (
                  <ul>
                    {activeReport.content.possibleAssociations.map(
                      (item, idx) => (
                        <li key={`${item.title}-${idx}`}>
                          <strong>{item.title}</strong>（
                          {t.sections.sampleCountPrefix}
                          {item.sampleCount}
                          {t.sections.sampleCountSuffix}）：{item.description}{" "}
                          <span>{item.nonCausalDisclaimer}</span>
                        </li>
                      ),
                    )}
                  </ul>
                )}
              </section>

              <section aria-labelledby="cn-report-methods-heading">
                <h3 id="cn-report-methods-heading">
                  {t.sections.triedMethodsTitle}
                </h3>
                {activeReport.content.triedMethodsSummary.triedMethods
                  .length === 0 &&
                activeReport.content.triedMethodsSummary.potentiallyHelpful
                  .length === 0 &&
                activeReport.content.triedMethodsSummary.unhelpfulOrInsufficient
                  .length === 0 ? (
                  <p>{t.sections.noMethods}</p>
                ) : (
                  <div>
                    {activeReport.content.triedMethodsSummary.triedMethods
                      .length > 0 && (
                      <>
                        <h4>{t.sections.triedLabel}</h4>
                        <ul>
                          {activeReport.content.triedMethodsSummary.triedMethods.map(
                            (m, idx) => (
                              <li key={`tried-${idx}`}>{m}</li>
                            ),
                          )}
                        </ul>
                      </>
                    )}
                    {activeReport.content.triedMethodsSummary.potentiallyHelpful
                      .length > 0 && (
                      <>
                        <h4>{t.sections.helpfulLabel}</h4>
                        <ul>
                          {activeReport.content.triedMethodsSummary.potentiallyHelpful.map(
                            (m, idx) => (
                              <li key={`helpful-${idx}`}>{m}</li>
                            ),
                          )}
                        </ul>
                      </>
                    )}
                    {activeReport.content.triedMethodsSummary
                      .unhelpfulOrInsufficient.length > 0 && (
                      <>
                        <h4>{t.sections.unhelpfulLabel}</h4>
                        <ul>
                          {activeReport.content.triedMethodsSummary.unhelpfulOrInsufficient.map(
                            (m, idx) => (
                              <li key={`unhelpful-${idx}`}>{m}</li>
                            ),
                          )}
                        </ul>
                      </>
                    )}
                  </div>
                )}
              </section>

              <section aria-labelledby="cn-report-goals-heading">
                <h3 id="cn-report-goals-heading">
                  {t.sections.nextMonthGoalsTitle}
                </h3>
                <ol>
                  {activeReport.content.nextMonthGoals.map((goal, idx) => (
                    <li key={`${goal.title}-${idx}`}>
                      <strong>{goal.title}</strong>（
                      {t.sections.goalPausableBadge}）：{goal.action}
                    </li>
                  ))}
                </ol>
              </section>

              <section aria-labelledby="cn-report-coping-heading">
                <h3 id="cn-report-coping-heading">
                  {t.sections.copingCardTitle}
                </h3>
                <h4>{t.sections.copingHelpfulLabel}</h4>
                <ul>
                  {activeReport.content.personalCopingCard.helpfulMethods.map(
                    (step, idx) => (
                      <li key={`cope-h-${idx}`}>{step}</li>
                    ),
                  )}
                </ul>
                <h4>{t.sections.copingSupportLabel}</h4>
                <ul>
                  {activeReport.content.personalCopingCard.trustedSupportReminders.map(
                    (step, idx) => (
                      <li key={`cope-s-${idx}`}>{step}</li>
                    ),
                  )}
                </ul>
                <h4>{t.sections.copingGroundingLabel}</h4>
                <ul>
                  {activeReport.content.personalCopingCard.groundingSteps.map(
                    (step, idx) => (
                      <li key={`cope-g-${idx}`}>{step}</li>
                    ),
                  )}
                </ul>
                <p role="note">
                  {activeReport.content.personalCopingCard.nonCrisisDisclaimer}
                </p>
              </section>

              <footer role="note">
                <p>{activeReport.content.nonMedicalDisclaimer}</p>
              </footer>
            </article>
          )}
        </>
      )}
    </section>
  );
}

export function ChinaMonthlyReportPanel() {
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [overview, setOverview] =
    useState<ChinaMonthlyReportOverviewPayload | null>(null);
  const [generationResult, setGenerationResult] =
    useState<ChinaMonthlyReportGenerationPayload | null>(null);
  const [selectedReportId, setSelectedReportId] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    loadChinaMonthlyReportOverview(fetch, controller.signal)
      .then((data) => {
        if (!active) return;
        setOverview(data);
        setSelectedReportId(
          (current) => current ?? data.reports[0]?.id ?? null,
        );
      })
      .catch((error: unknown) => {
        if (!active || controller.signal.aborted) return;
        setErrorCode(
          error instanceof ChinaMonthlyReportClientError
            ? error.code
            : "UNAVAILABLE",
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [reloadNonce]);

  async function handleGenerate() {
    if (generating) return;
    setGenerating(true);
    setErrorCode(null);
    try {
      const result = await requestChinaMonthlyReportGeneration({
        locale: "zh-CN",
      });
      setGenerationResult(result);
      if (result.report) {
        const nextReport = result.report;
        setSelectedReportId(nextReport.id);
        setOverview((prev) => {
          if (!prev) return prev;
          const exists = prev.reports.some((r) => r.id === nextReport.id);
          return {
            ...prev,
            reports: exists
              ? prev.reports.map((r) =>
                  r.id === nextReport.id ? nextReport : r,
                )
              : [nextReport, ...prev.reports],
          };
        });
      }
    } catch (error: unknown) {
      setErrorCode(
        error instanceof ChinaMonthlyReportClientError
          ? error.code
          : "UNAVAILABLE",
      );
    } finally {
      setGenerating(false);
    }
  }

  return (
    <ChinaMonthlyReportView
      loading={loading}
      generating={generating}
      errorCode={errorCode}
      overview={overview}
      generationResult={generationResult}
      selectedReportId={selectedReportId}
      onRetry={() => {
        setLoading(true);
        setErrorCode(null);
        setReloadNonce((n) => n + 1);
      }}
      onGenerate={() => {
        void handleGenerate();
      }}
      onSelectReport={setSelectedReportId}
    />
  );
}
