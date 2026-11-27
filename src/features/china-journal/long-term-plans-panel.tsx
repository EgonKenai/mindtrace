"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

import {
  LONG_TERM_SUMMARY_WINDOWS,
  type LongTermInsightReasonCode,
  type LongTermSummary,
  type LongTermSummaryWindow,
} from "@/features/long-term/model";
import {
  PLAN_ACTION_STATUSES,
  PLAN_CHECK_IN_FREQUENCIES,
  PLAN_STATUSES,
  type PlanActionStatus,
  type PlanCheckInFrequency,
  type PlanStatus,
  type PlanSuggestionReasonCode,
} from "@/features/plans/model";
import { getMessages } from "@/i18n/messages";
import { cnLongTermPlans as t } from "@/i18n/messages/cn-long-term-plans";
import type {
  ChinaActionPlanRecord,
  ChinaLongTermInsightRecord,
  ChinaPlanActionRecord,
  ChinaPlanSuggestionRecord,
} from "@/lib/validation/china-long-term-plans";

export interface ChinaLongTermInsightGenerateResponse {
  readonly status: "generated" | "insufficient_data" | "safe_fallback";
  readonly reasonCodes: readonly LongTermInsightReasonCode[];
  readonly insight: ChinaLongTermInsightRecord | null;
}

export interface ChinaPlanSuggestionGenerateResponse {
  readonly status: "generated" | "insufficient_data" | "safe_fallback";
  readonly reasonCodes: readonly PlanSuggestionReasonCode[];
  readonly suggestion: ChinaPlanSuggestionRecord | null;
}

export interface ChinaPlanSuggestionAcceptResponse {
  readonly plan: ChinaActionPlanRecord;
  readonly suggestion: ChinaPlanSuggestionRecord;
}

export class ChinaLongTermPlansClientError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "ChinaLongTermPlansClientError";
  }
}

export function mapLongTermPlansErrorMessage(code: string): string {
  const table = t.errors as Readonly<Record<string, string>>;
  return table[code] ?? t.errors.UNAVAILABLE;
}

function getTodayLocalDate(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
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
    throw new ChinaLongTermPlansClientError(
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
    throw new ChinaLongTermPlansClientError("UNAUTHENTICATED");
  }
  return {
    csrf: payload.csrf,
    hasProductAccess: payload.hasProductAccess !== false,
  };
}

async function postChinaApi<T>(
  endpoint: string,
  body: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<T> {
  const session = await fetchSessionCsrf(fetchImpl, signal);
  if (!session.hasProductAccess) {
    throw new ChinaLongTermPlansClientError("CONSENT_REQUIRED");
  }

  const response = await fetchImpl(endpoint, {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    signal,
    headers: {
      "Content-Type": "application/json",
      "x-mindtrace-csrf": session.csrf,
    },
    body: JSON.stringify(body),
  });

  let payload: { data?: T; error?: { code?: unknown } } | null = null;
  try {
    payload = (await response.json()) as {
      data?: T;
      error?: { code?: unknown };
    };
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const code =
      typeof payload?.error?.code === "string"
        ? payload.error.code
        : response.status === 401
          ? "UNAUTHENTICATED"
          : response.status === 403
            ? "CONSENT_REQUIRED"
            : "UNAVAILABLE";
    throw new ChinaLongTermPlansClientError(code);
  }

  if (!payload || payload.data === undefined) {
    throw new ChinaLongTermPlansClientError("UNAVAILABLE");
  }

  return payload.data;
}

export async function fetchChinaLongTermSummary(
  window: LongTermSummaryWindow,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<LongTermSummary> {
  const data = await postChinaApi<{ summary: LongTermSummary }>(
    "/api/cn/long-term/summary",
    { window, locale: "zh-CN" },
    fetchImpl,
    signal,
  );
  return data.summary;
}

export async function listChinaLongTermInsights(
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<ChinaLongTermInsightRecord[]> {
  const data = await postChinaApi<{ insights: ChinaLongTermInsightRecord[] }>(
    "/api/cn/long-term/insights-list",
    {},
    fetchImpl,
    signal,
  );
  return data.insights;
}

export async function generateChinaLongTermInsight(
  summaryWindow: LongTermSummaryWindow,
  fetchImpl: typeof fetch = fetch,
): Promise<ChinaLongTermInsightGenerateResponse> {
  return postChinaApi<ChinaLongTermInsightGenerateResponse>(
    "/api/cn/long-term/insights-generate",
    { summaryWindow, locale: "zh-CN" },
    fetchImpl,
  );
}

export async function saveChinaLongTermInsight(
  insightId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ChinaLongTermInsightRecord> {
  const data = await postChinaApi<{ insight: ChinaLongTermInsightRecord }>(
    "/api/cn/long-term/insights-save",
    { insightId },
    fetchImpl,
  );
  return data.insight;
}

export async function dismissChinaLongTermInsight(
  insightId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ChinaLongTermInsightRecord> {
  const data = await postChinaApi<{ insight: ChinaLongTermInsightRecord }>(
    "/api/cn/long-term/insights-dismiss",
    { insightId },
    fetchImpl,
  );
  return data.insight;
}

export async function listChinaPlans(
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<ChinaActionPlanRecord[]> {
  const data = await postChinaApi<{ plans: ChinaActionPlanRecord[] }>(
    "/api/cn/plans/list",
    {},
    fetchImpl,
    signal,
  );
  return data.plans;
}

export async function createChinaPlan(
  input: {
    readonly title: string;
    readonly description: string;
    readonly startDate: string;
    readonly checkInFrequency: PlanCheckInFrequency;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<ChinaActionPlanRecord> {
  const data = await postChinaApi<{ plan: ChinaActionPlanRecord }>(
    "/api/cn/plans/create",
    {
      title: input.title,
      description: input.description,
      startDate: input.startDate,
      targetDate: null,
      checkInFrequency: input.checkInFrequency,
      linkedTags: [],
      sourceType: "manual",
    },
    fetchImpl,
  );
  return data.plan;
}

export async function updateChinaPlan(
  planId: string,
  input: { readonly status?: PlanStatus; readonly title?: string },
  fetchImpl: typeof fetch = fetch,
): Promise<ChinaActionPlanRecord> {
  const data = await postChinaApi<{ plan: ChinaActionPlanRecord }>(
    "/api/cn/plans/update",
    { planId, input },
    fetchImpl,
  );
  return data.plan;
}

export async function deleteChinaPlan(
  planId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const data = await postChinaApi<{ deleted: boolean }>(
    "/api/cn/plans/delete",
    { planId },
    fetchImpl,
  );
  return data.deleted;
}

export async function createChinaPlanAction(
  planId: string,
  input: { readonly title: string; readonly description?: string },
  fetchImpl: typeof fetch = fetch,
): Promise<ChinaPlanActionRecord> {
  const data = await postChinaApi<{ action: ChinaPlanActionRecord }>(
    "/api/cn/plans/actions-create",
    {
      planId,
      input: {
        title: input.title,
        description: input.description ?? "",
        dueDate: null,
      },
    },
    fetchImpl,
  );
  return data.action;
}

export async function updateChinaPlanAction(
  planId: string,
  actionId: string,
  input: { readonly status?: PlanActionStatus; readonly title?: string },
  fetchImpl: typeof fetch = fetch,
): Promise<ChinaPlanActionRecord> {
  const data = await postChinaApi<{ action: ChinaPlanActionRecord }>(
    "/api/cn/plans/actions-update",
    { planId, actionId, input },
    fetchImpl,
  );
  return data.action;
}

export async function deleteChinaPlanAction(
  planId: string,
  actionId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const data = await postChinaApi<{ deleted: boolean }>(
    "/api/cn/plans/actions-delete",
    { planId, actionId },
    fetchImpl,
  );
  return data.deleted;
}

export async function listChinaPlanSuggestions(
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<ChinaPlanSuggestionRecord[]> {
  const data = await postChinaApi<{ suggestions: ChinaPlanSuggestionRecord[] }>(
    "/api/cn/plans/suggestions-list",
    {},
    fetchImpl,
    signal,
  );
  return data.suggestions;
}

export async function generateChinaPlanSuggestion(
  summaryWindow: LongTermSummaryWindow,
  fetchImpl: typeof fetch = fetch,
): Promise<ChinaPlanSuggestionGenerateResponse> {
  return postChinaApi<ChinaPlanSuggestionGenerateResponse>(
    "/api/cn/plans/suggestions-generate",
    { summaryWindow, locale: "zh-CN" },
    fetchImpl,
  );
}

export async function acceptChinaPlanSuggestion(
  suggestionId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ChinaPlanSuggestionAcceptResponse> {
  return postChinaApi<ChinaPlanSuggestionAcceptResponse>(
    "/api/cn/plans/suggestions-accept",
    { suggestionId },
    fetchImpl,
  );
}

export async function dismissChinaPlanSuggestion(
  suggestionId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ChinaPlanSuggestionRecord> {
  const data = await postChinaApi<{ suggestion: ChinaPlanSuggestionRecord }>(
    "/api/cn/plans/suggestions-dismiss",
    { suggestionId },
    fetchImpl,
  );
  return data.suggestion;
}

export interface ChinaLongTermPlansPanelProps {
  readonly fetchImpl?: typeof fetch;
  readonly initialWindow?: LongTermSummaryWindow;
  readonly initialSummary?: LongTermSummary | null;
  readonly initialInsights?: readonly ChinaLongTermInsightRecord[];
  readonly initialPlans?: readonly ChinaActionPlanRecord[];
  readonly initialSuggestions?: readonly ChinaPlanSuggestionRecord[];
  readonly initialErrorCode?: string | null;
}

function windowLabel(days: LongTermSummaryWindow): string {
  if (days === 7) return t.windows.days7;
  if (days === 14) return t.windows.days14;
  return t.windows.days30;
}

export function ChinaLongTermPlansPanel({
  fetchImpl = fetch,
  initialWindow = 7,
  initialSummary,
  initialInsights,
  initialPlans,
  initialSuggestions,
  initialErrorCode = null,
}: ChinaLongTermPlansPanelProps) {
  const router = useRouter();
  const hasInitialData = initialSummary !== undefined;

  const [selectedWindow, setSelectedWindow] =
    useState<LongTermSummaryWindow>(initialWindow);
  const [summary, setSummary] = useState<LongTermSummary | null>(
    initialSummary ?? null,
  );
  const [insights, setInsights] = useState<
    readonly ChinaLongTermInsightRecord[]
  >(initialInsights ?? []);
  const [plans, setPlans] = useState<readonly ChinaActionPlanRecord[]>(
    initialPlans ?? [],
  );
  const [suggestions, setSuggestions] = useState<
    readonly ChinaPlanSuggestionRecord[]
  >(initialSuggestions ?? []);

  const [loading, setLoading] = useState(!hasInitialData);
  const [retryCounter, setRetryCounter] = useState(0);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState("");
  const [errorCode, setErrorCode] = useState<string | null>(initialErrorCode);

  const [newPlanTitle, setNewPlanTitle] = useState("");
  const [newPlanDescription, setNewPlanDescription] = useState("");
  const [newPlanStartDate, setNewPlanStartDate] = useState(getTodayLocalDate);
  const [newPlanFrequency, setNewPlanFrequency] =
    useState<PlanCheckInFrequency>("weekly");
  const [actionDrafts, setActionDrafts] = useState<Record<string, string>>({});

  const eventTagLabels = getMessages("zh-CN").journal.eventTags;

  useEffect(() => {
    if (
      hasInitialData &&
      retryCounter === 0 &&
      selectedWindow === initialWindow
    ) {
      return;
    }
    const controller = new AbortController();

    void Promise.all([
      fetchChinaLongTermSummary(selectedWindow, fetchImpl, controller.signal),
      listChinaLongTermInsights(fetchImpl, controller.signal),
      listChinaPlans(fetchImpl, controller.signal),
      listChinaPlanSuggestions(fetchImpl, controller.signal),
    ])
      .then(([nextSummary, nextInsights, nextPlans, nextSuggestions]) => {
        if (controller.signal.aborted) return;
        setSummary(nextSummary);
        setInsights(nextInsights);
        setPlans(nextPlans);
        setSuggestions(nextSuggestions);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        const code =
          error instanceof ChinaLongTermPlansClientError
            ? error.code
            : "UNAVAILABLE";
        if (code === "UNAUTHENTICATED") {
          router.replace("/cn/auth/login");
          return;
        }
        if (code === "CONSENT_REQUIRED") {
          router.replace("/cn/auth/onboarding");
          return;
        }
        setErrorCode(code);
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });

    return () => controller.abort();
  }, [
    fetchImpl,
    hasInitialData,
    initialWindow,
    retryCounter,
    router,
    selectedWindow,
  ]);

  function handleClientError(error: unknown) {
    const code =
      error instanceof ChinaLongTermPlansClientError
        ? error.code
        : "UNAVAILABLE";
    if (code === "UNAUTHENTICATED") {
      router.replace("/cn/auth/login");
      return;
    }
    if (code === "CONSENT_REQUIRED") {
      router.replace("/cn/auth/onboarding");
      return;
    }
    setErrorCode(code);
  }

  async function handleGenerateInsight() {
    if (busyAction) return;
    setBusyAction("generate-insight");
    setErrorCode(null);
    setStatusMessage("");
    try {
      const result = await generateChinaLongTermInsight(
        selectedWindow,
        fetchImpl,
      );
      if (result.insight) {
        const created = result.insight;
        setInsights((prev) => [
          created,
          ...prev.filter((item) => item.id !== created.id),
        ]);
      }
      if (result.status === "insufficient_data") {
        setStatusMessage(t.insights.insufficientNotice);
      } else if (result.status === "safe_fallback") {
        setStatusMessage(t.insights.fallbackNotice);
      } else {
        setStatusMessage(t.insights.generatedSuccess);
      }
    } catch (error) {
      handleClientError(error);
    } finally {
      setBusyAction(null);
    }
  }

  async function handleInsightTransition(
    insightId: string,
    action: "save" | "dismiss",
  ) {
    if (busyAction) return;
    setBusyAction(`insight-${action}-${insightId}`);
    setErrorCode(null);
    setStatusMessage("");
    try {
      const updated =
        action === "save"
          ? await saveChinaLongTermInsight(insightId, fetchImpl)
          : await dismissChinaLongTermInsight(insightId, fetchImpl);
      setInsights((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item)),
      );
      setStatusMessage(
        action === "save"
          ? t.insights.savedSuccess
          : t.insights.dismissedSuccess,
      );
    } catch (error) {
      handleClientError(error);
    } finally {
      setBusyAction(null);
    }
  }

  async function handleGenerateSuggestion() {
    if (busyAction) return;
    setBusyAction("generate-suggestion");
    setErrorCode(null);
    setStatusMessage("");
    try {
      const result = await generateChinaPlanSuggestion(
        selectedWindow,
        fetchImpl,
      );
      if (result.suggestion) {
        const created = result.suggestion;
        setSuggestions((prev) => [
          created,
          ...prev.filter((item) => item.id !== created.id),
        ]);
      }
      if (result.status === "insufficient_data") {
        setStatusMessage(t.suggestions.insufficientNotice);
      } else if (result.status === "safe_fallback") {
        setStatusMessage(t.suggestions.fallbackNotice);
      } else {
        setStatusMessage(t.suggestions.generatedSuccess);
      }
    } catch (error) {
      handleClientError(error);
    } finally {
      setBusyAction(null);
    }
  }

  async function handleAcceptSuggestion(suggestionId: string) {
    if (busyAction) return;
    setBusyAction(`suggestion-accept-${suggestionId}`);
    setErrorCode(null);
    setStatusMessage("");
    try {
      const accepted = await acceptChinaPlanSuggestion(suggestionId, fetchImpl);
      setSuggestions((prev) =>
        prev.map((item) =>
          item.id === accepted.suggestion.id ? accepted.suggestion : item,
        ),
      );
      setPlans((prev) => [
        accepted.plan,
        ...prev.filter((item) => item.id !== accepted.plan.id),
      ]);
      setStatusMessage(t.suggestions.acceptedSuccess);
    } catch (error) {
      handleClientError(error);
    } finally {
      setBusyAction(null);
    }
  }

  async function handleDismissSuggestion(suggestionId: string) {
    if (busyAction) return;
    setBusyAction(`suggestion-dismiss-${suggestionId}`);
    setErrorCode(null);
    setStatusMessage("");
    try {
      const updated = await dismissChinaPlanSuggestion(suggestionId, fetchImpl);
      setSuggestions((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item)),
      );
      setStatusMessage(t.suggestions.dismissedSuccess);
    } catch (error) {
      handleClientError(error);
    } finally {
      setBusyAction(null);
    }
  }

  async function handleCreatePlan(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedTitle = newPlanTitle.trim();
    if (busyAction || !trimmedTitle) return;
    setBusyAction("create-plan");
    setErrorCode(null);
    setStatusMessage("");
    try {
      const created = await createChinaPlan(
        {
          title: trimmedTitle,
          description: newPlanDescription.trim(),
          startDate: newPlanStartDate,
          checkInFrequency: newPlanFrequency,
        },
        fetchImpl,
      );
      setPlans((prev) => [created, ...prev]);
      setNewPlanTitle("");
      setNewPlanDescription("");
      setStatusMessage(t.plans.createdSuccess);
    } catch (error) {
      handleClientError(error);
    } finally {
      setBusyAction(null);
    }
  }

  async function handleUpdatePlanStatus(planId: string, status: PlanStatus) {
    if (busyAction) return;
    setBusyAction(`plan-status-${planId}`);
    setErrorCode(null);
    setStatusMessage("");
    try {
      const updated = await updateChinaPlan(planId, { status }, fetchImpl);
      setPlans((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item)),
      );
      setStatusMessage(t.plans.updatedSuccess);
    } catch (error) {
      handleClientError(error);
    } finally {
      setBusyAction(null);
    }
  }

  async function handleDeletePlan(planId: string) {
    if (busyAction) return;
    setBusyAction(`plan-delete-${planId}`);
    setErrorCode(null);
    setStatusMessage("");
    try {
      await deleteChinaPlan(planId, fetchImpl);
      setPlans((prev) => prev.filter((item) => item.id !== planId));
      setStatusMessage(t.plans.deletedSuccess);
    } catch (error) {
      handleClientError(error);
    } finally {
      setBusyAction(null);
    }
  }

  async function handleCreateAction(
    event: React.FormEvent<HTMLFormElement>,
    planId: string,
  ) {
    event.preventDefault();
    const title = (actionDrafts[planId] ?? "").trim();
    if (busyAction || !title) return;
    setBusyAction(`action-create-${planId}`);
    setErrorCode(null);
    setStatusMessage("");
    try {
      const created = await createChinaPlanAction(planId, { title }, fetchImpl);
      setPlans((prev) =>
        prev.map((plan) =>
          plan.id === planId
            ? { ...plan, actions: [...plan.actions, created] }
            : plan,
        ),
      );
      setActionDrafts((prev) => ({ ...prev, [planId]: "" }));
      setStatusMessage(t.plans.actions.addedSuccess);
    } catch (error) {
      handleClientError(error);
    } finally {
      setBusyAction(null);
    }
  }

  async function handleUpdateActionStatus(
    planId: string,
    actionId: string,
    status: PlanActionStatus,
  ) {
    if (busyAction) return;
    setBusyAction(`action-status-${actionId}`);
    setErrorCode(null);
    setStatusMessage("");
    try {
      const updated = await updateChinaPlanAction(
        planId,
        actionId,
        { status },
        fetchImpl,
      );
      setPlans((prev) =>
        prev.map((plan) =>
          plan.id === planId
            ? {
                ...plan,
                actions: plan.actions.map((act) =>
                  act.id === updated.id ? updated : act,
                ),
              }
            : plan,
        ),
      );
      setStatusMessage(t.plans.actions.updatedSuccess);
    } catch (error) {
      handleClientError(error);
    } finally {
      setBusyAction(null);
    }
  }

  async function handleDeleteAction(planId: string, actionId: string) {
    if (busyAction) return;
    setBusyAction(`action-delete-${actionId}`);
    setErrorCode(null);
    setStatusMessage("");
    try {
      await deleteChinaPlanAction(planId, actionId, fetchImpl);
      setPlans((prev) =>
        prev.map((plan) =>
          plan.id === planId
            ? {
                ...plan,
                actions: plan.actions.filter((act) => act.id !== actionId),
              }
            : plan,
        ),
      );
      setStatusMessage(t.plans.actions.deletedSuccess);
    } catch (error) {
      handleClientError(error);
    } finally {
      setBusyAction(null);
    }
  }

  return (
    <section
      className="stack"
      style={{ minWidth: 0, overflowWrap: "anywhere" }}
      aria-labelledby="cn-long-term-plans-heading"
    >
      <h1 id="cn-long-term-plans-heading">{t.title}</h1>
      <p>{t.intro}</p>
      <p role="note">{t.safetyDisclaimer}</p>
      <p>{t.aiBoundaryNote}</p>

      <div role="group" aria-label={t.windows.groupLabel}>
        {LONG_TERM_SUMMARY_WINDOWS.map((days) => (
          <button
            key={days}
            type="button"
            aria-pressed={selectedWindow === days}
            disabled={busyAction !== null}
            onClick={() => {
              if (selectedWindow !== days) {
                setLoading(true);
                setStatusMessage("");
                setErrorCode(null);
                setSelectedWindow(days);
              }
            }}
          >
            {windowLabel(days)}
          </button>
        ))}
      </div>

      {statusMessage && (
        <p role="status" aria-live="polite">
          {statusMessage}
        </p>
      )}

      {errorCode && (
        <div role="alert">
          <p>{mapLongTermPlansErrorMessage(errorCode)}</p>
          {errorCode === "AI_CONSENT_REQUIRED" ? (
            <p>
              <Link href="/cn/auth/overview">{t.overviewLink}</Link>
            </p>
          ) : errorCode === "UNAUTHENTICATED" ? (
            <p>
              <Link href="/cn/auth/login">{t.loginLink}</Link>
            </p>
          ) : errorCode === "CONSENT_REQUIRED" ? (
            <p>
              <Link href="/cn/auth/onboarding">{t.onboardingLink}</Link>
            </p>
          ) : (
            <button
              type="button"
              onClick={() => {
                setLoading(true);
                setErrorCode(null);
                setRetryCounter((count) => count + 1);
              }}
            >
              {t.retry}
            </button>
          )}
        </div>
      )}

      {loading ? (
        <p role="status" aria-live="polite">
          {t.loading}
        </p>
      ) : (
        <>
          <section aria-labelledby="cn-long-term-summary-heading">
            <h2 id="cn-long-term-summary-heading">{t.summary.title}</h2>
            {summary ? (
              <>
                <p>
                  {t.summary.range}：{summary.startDate} — {summary.endDate} ·{" "}
                  {summary.timeZone}
                </p>
                <p>
                  {t.summary.entryCount}：{summary.entryCount} ·{" "}
                  {t.summary.missingDays}：{summary.missingDays.length}
                </p>
                {summary.status === "insufficient_data" && (
                  <p>
                    {t.summary.insufficient}{" "}
                    <Link href="/cn/auth/today">{t.todayLink}</Link>
                  </p>
                )}
                <dl>
                  <div>
                    <dt>{t.summary.metrics.mood}</dt>
                    <dd>{summary.moodAverage ?? "—"}</dd>
                  </div>
                  <div>
                    <dt>{t.summary.metrics.stress}</dt>
                    <dd>{summary.stressAverage ?? "—"}</dd>
                  </div>
                  <div>
                    <dt>{t.summary.metrics.energy}</dt>
                    <dd>{summary.energyAverage ?? "—"}</dd>
                  </div>
                  <div>
                    <dt>{t.summary.metrics.sleepHours}</dt>
                    <dd>{summary.sleepAverage ?? "—"}</dd>
                  </div>
                  <div>
                    <dt>{t.summary.metrics.sleepQuality}</dt>
                    <dd>{summary.sleepQualityAverage ?? "—"}</dd>
                  </div>
                </dl>
                <h3>{t.summary.tagsTitle}</h3>
                {summary.mostCommonTags.length > 0 ? (
                  <ul>
                    {summary.mostCommonTags.map(({ tag, count }) => (
                      <li key={tag}>
                        {eventTagLabels[tag] ?? tag}：{count}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p>{t.summary.noTags}</p>
                )}
                <h3>{t.summary.patternsTitle}</h3>
                {summary.notablePatterns.length > 0 ? (
                  <ul>
                    {summary.notablePatterns.map((pattern, index) => (
                      <li key={`${index}-${pattern}`}>{pattern}</li>
                    ))}
                  </ul>
                ) : (
                  <p>{t.summary.noPatterns}</p>
                )}
                <p>{t.summary.nonCausalNote}</p>
              </>
            ) : (
              <p>
                {t.summary.insufficient}{" "}
                <Link href="/cn/auth/today">{t.todayLink}</Link>
              </p>
            )}
          </section>

          <section aria-labelledby="cn-long-term-insights-heading">
            <h2 id="cn-long-term-insights-heading">{t.insights.title}</h2>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={handleGenerateInsight}
            >
              {busyAction === "generate-insight"
                ? t.insights.generatingButton
                : t.insights.generateButton}
            </button>
            {insights.length === 0 ? (
              <p>{t.insights.empty}</p>
            ) : (
              <ul>
                {insights.map((insight) => (
                  <li key={insight.id}>
                    <article>
                      <h3>{insight.title}</h3>
                      <p>
                        {insight.startDate} — {insight.endDate} ·{" "}
                        {t.insights.statuses[insight.status]}
                        {insight.safetyLabel === "safe_fallback"
                          ? ` · ${t.insights.safeFallbackBadge}`
                          : ""}
                      </p>
                      <p>{insight.overview}</p>
                      {insight.patterns.length > 0 && (
                        <div>
                          <h4>{t.insights.patternsLabel}</h4>
                          <ul>
                            {insight.patterns.map((pattern, idx) => (
                              <li key={`${insight.id}-p-${idx}`}>
                                <strong>{pattern.title}</strong>：
                                {pattern.description}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {insight.strengths.length > 0 && (
                        <div>
                          <h4>{t.insights.strengthsLabel}</h4>
                          <ul>
                            {insight.strengths.map((item, idx) => (
                              <li key={`${insight.id}-s-${idx}`}>{item}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {insight.watchPoints.length > 0 && (
                        <div>
                          <h4>{t.insights.watchPointsLabel}</h4>
                          <ul>
                            {insight.watchPoints.map((item, idx) => (
                              <li key={`${insight.id}-w-${idx}`}>{item}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {insight.gentleSuggestions.length > 0 && (
                        <div>
                          <h4>{t.insights.suggestionsLabel}</h4>
                          <ul>
                            {insight.gentleSuggestions.map((item, idx) => (
                              <li key={`${insight.id}-g-${idx}`}>
                                <strong>{item.title}</strong>：
                                {item.description}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {insight.status === "draft" && (
                        <div>
                          <button
                            type="button"
                            disabled={busyAction !== null}
                            onClick={() =>
                              handleInsightTransition(insight.id, "save")
                            }
                          >
                            {t.insights.saveButton}
                          </button>
                          <button
                            type="button"
                            disabled={busyAction !== null}
                            onClick={() =>
                              handleInsightTransition(insight.id, "dismiss")
                            }
                          >
                            {t.insights.dismissButton}
                          </button>
                        </div>
                      )}
                    </article>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="cn-plan-suggestions-heading">
            <h2 id="cn-plan-suggestions-heading">{t.suggestions.title}</h2>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={handleGenerateSuggestion}
            >
              {busyAction === "generate-suggestion"
                ? t.suggestions.generatingButton
                : t.suggestions.generateButton}
            </button>
            {suggestions.length === 0 ? (
              <p>{t.suggestions.empty}</p>
            ) : (
              <ul>
                {suggestions.map((suggestion) => (
                  <li key={suggestion.id}>
                    <article>
                      <h3>{suggestion.title}</h3>
                      <p>
                        {suggestion.startDate} — {suggestion.endDate} ·{" "}
                        {t.suggestions.statuses[suggestion.status]}
                        {suggestion.safetyLabel === "safe_fallback"
                          ? ` · ${t.suggestions.safeFallbackBadge}`
                          : ""}
                      </p>
                      <p>{suggestion.description}</p>
                      <p>
                        {t.suggestions.rationaleLabel}：{suggestion.rationale}
                      </p>
                      <h4>{t.suggestions.actionsLabel}</h4>
                      <ul>
                        {suggestion.suggestedActions.map((act, idx) => (
                          <li key={`${suggestion.id}-act-${idx}`}>
                            <strong>{act.title}</strong>
                            {act.description ? `：${act.description}` : ""}（
                            {t.suggestions.dueInDaysPrefix}
                            {act.suggestedDueInDays}
                            {t.suggestions.dueInDaysSuffix}）
                          </li>
                        ))}
                      </ul>
                      {suggestion.status === "draft" && (
                        <div>
                          <button
                            type="button"
                            disabled={busyAction !== null}
                            onClick={() =>
                              handleAcceptSuggestion(suggestion.id)
                            }
                          >
                            {t.suggestions.acceptButton}
                          </button>
                          <button
                            type="button"
                            disabled={busyAction !== null}
                            onClick={() =>
                              handleDismissSuggestion(suggestion.id)
                            }
                          >
                            {t.suggestions.dismissButton}
                          </button>
                        </div>
                      )}
                    </article>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="cn-action-plans-heading">
            <h2 id="cn-action-plans-heading">{t.plans.title}</h2>
            <form onSubmit={handleCreatePlan}>
              <h3>{t.plans.createTitle}</h3>
              <label>
                {t.plans.titleLabel}
                <input
                  type="text"
                  name="planTitle"
                  maxLength={120}
                  required
                  placeholder={t.plans.titlePlaceholder}
                  value={newPlanTitle}
                  onChange={(event) => setNewPlanTitle(event.target.value)}
                  disabled={busyAction !== null}
                />
              </label>
              <label>
                {t.plans.descriptionLabel}
                <textarea
                  name="planDescription"
                  maxLength={1000}
                  placeholder={t.plans.descriptionPlaceholder}
                  value={newPlanDescription}
                  onChange={(event) =>
                    setNewPlanDescription(event.target.value)
                  }
                  disabled={busyAction !== null}
                />
              </label>
              <label>
                {t.plans.startDateLabel}
                <input
                  type="date"
                  name="planStartDate"
                  required
                  value={newPlanStartDate}
                  onChange={(event) => setNewPlanStartDate(event.target.value)}
                  disabled={busyAction !== null}
                />
              </label>
              <label>
                {t.plans.frequencyLabel}
                <select
                  name="planFrequency"
                  value={newPlanFrequency}
                  onChange={(event) =>
                    setNewPlanFrequency(
                      event.target.value as PlanCheckInFrequency,
                    )
                  }
                  disabled={busyAction !== null}
                >
                  {PLAN_CHECK_IN_FREQUENCIES.map((freq) => (
                    <option key={freq} value={freq}>
                      {t.plans.frequencies[freq]}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="submit"
                disabled={busyAction !== null || !newPlanTitle.trim()}
              >
                {busyAction === "create-plan"
                  ? t.plans.creatingButton
                  : t.plans.createButton}
              </button>
            </form>

            {plans.length === 0 ? (
              <p>{t.plans.empty}</p>
            ) : (
              <ul>
                {plans.map((plan) => (
                  <li key={plan.id}>
                    <article>
                      <h3>{plan.title}</h3>
                      <p>
                        {t.plans.sourceTypes[plan.sourceType]} ·{" "}
                        {t.plans.statuses[plan.status]} · {plan.startDate} ·{" "}
                        {t.plans.frequencies[plan.checkInFrequency]}
                      </p>
                      {plan.description && <p>{plan.description}</p>}
                      <div>
                        {PLAN_STATUSES.map((status) => (
                          <button
                            key={status}
                            type="button"
                            aria-pressed={plan.status === status}
                            disabled={
                              busyAction !== null || plan.status === status
                            }
                            onClick={() =>
                              handleUpdatePlanStatus(plan.id, status)
                            }
                          >
                            {t.plans.statuses[status]}
                          </button>
                        ))}
                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={() => handleDeletePlan(plan.id)}
                        >
                          {t.plans.deleteButton}
                        </button>
                      </div>

                      <h4>{t.plans.actions.title}</h4>
                      {plan.actions.length === 0 ? (
                        <p>{t.plans.actions.empty}</p>
                      ) : (
                        <ul>
                          {plan.actions.map((act) => (
                            <li key={act.id}>
                              <span>
                                {act.title}（
                                {t.plans.actions.statuses[act.status]}）
                              </span>
                              <div>
                                {PLAN_ACTION_STATUSES.map((actStatus) => (
                                  <button
                                    key={actStatus}
                                    type="button"
                                    aria-pressed={act.status === actStatus}
                                    disabled={
                                      busyAction !== null ||
                                      act.status === actStatus
                                    }
                                    onClick={() =>
                                      handleUpdateActionStatus(
                                        plan.id,
                                        act.id,
                                        actStatus,
                                      )
                                    }
                                  >
                                    {t.plans.actions.statuses[actStatus]}
                                  </button>
                                ))}
                                <button
                                  type="button"
                                  disabled={busyAction !== null}
                                  onClick={() =>
                                    handleDeleteAction(plan.id, act.id)
                                  }
                                >
                                  {t.plans.actions.deleteButton}
                                </button>
                              </div>
                            </li>
                          ))}
                        </ul>
                      )}

                      <form
                        onSubmit={(event) => handleCreateAction(event, plan.id)}
                      >
                        <label>
                          {t.plans.actions.addLabel}
                          <input
                            type="text"
                            maxLength={120}
                            placeholder={t.plans.actions.addPlaceholder}
                            value={actionDrafts[plan.id] ?? ""}
                            onChange={(event) =>
                              setActionDrafts((prev) => ({
                                ...prev,
                                [plan.id]: event.target.value,
                              }))
                            }
                            disabled={busyAction !== null}
                          />
                        </label>
                        <button
                          type="submit"
                          disabled={
                            busyAction !== null ||
                            !(actionDrafts[plan.id] ?? "").trim()
                          }
                        >
                          {t.plans.actions.addButton}
                        </button>
                      </form>
                    </article>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </section>
  );
}
