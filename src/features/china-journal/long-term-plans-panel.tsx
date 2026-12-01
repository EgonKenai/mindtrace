"use client";

import Link from "next/link";
import { ChevronDown, Info } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

import {
  LONG_TERM_SUMMARY_WINDOWS,
  type LongTermEventAttribution,
  type LongTermInsightReasonCode,
  type LongTermProvenStrategies,
  type LongTermProvenStrategyItem,
  type LongTermSleepComparison,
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

export function mapSafeFallbackReasonMessage(
  reasonCodes: readonly string[],
): string {
  const table = t.fallbackReasons as Readonly<Record<string, string>>;
  for (const code of reasonCodes) {
    if (code in table) {
      return table[code];
    }
  }
  return t.fallbackReasons.DEFAULT;
}

export interface ChinaSectionFeedbackNotice {
  readonly kind: "status" | "error";
  readonly message: string;
  readonly code?: string;
  readonly showSafetyLink?: boolean;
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
  const data = await postChinaApi<{
    summary: LongTermSummary;
    provenStrategies?: LongTermProvenStrategies;
  }>(
    "/api/cn/long-term/summary",
    { window, locale: "zh-CN" },
    fetchImpl,
    signal,
  );
  if (data.provenStrategies && !data.summary.provenStrategies) {
    return {
      ...data.summary,
      provenStrategies: data.provenStrategies,
    };
  }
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

export async function deleteChinaLongTermInsight(
  insightId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const data = await postChinaApi<{ deleted: boolean }>(
    "/api/cn/long-term/insights-delete",
    { insightId },
    fetchImpl,
  );
  return data.deleted;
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

export async function deleteChinaPlanSuggestion(
  suggestionId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const data = await postChinaApi<{ deleted: boolean }>(
    "/api/cn/plans/suggestions-delete",
    { suggestionId },
    fetchImpl,
  );
  return data.deleted;
}

export interface ChinaLongTermPlansPanelProps {
  readonly fetchImpl?: typeof fetch;
  readonly initialWindow?: LongTermSummaryWindow;
  readonly initialSummary?: LongTermSummary | null;
  readonly initialInsights?: readonly ChinaLongTermInsightRecord[];
  readonly initialPlans?: readonly ChinaActionPlanRecord[];
  readonly initialSuggestions?: readonly ChinaPlanSuggestionRecord[];
  readonly initialErrorCode?: string | null;
  readonly initialInsightNotice?: ChinaSectionFeedbackNotice | null;
  readonly initialSuggestionNotice?: ChinaSectionFeedbackNotice | null;
}

function windowLabel(days: LongTermSummaryWindow): string {
  if (days === 7) return t.windows.days7;
  if (days === 14) return t.windows.days14;
  return t.windows.days30;
}

export function formatSignedDelta(delta: number): string {
  if (!Number.isFinite(delta) || delta === 0) return "0.0";
  const fixed = Math.abs(delta).toFixed(1);
  return delta > 0 ? `+${fixed}` : `-${fixed}`;
}

export function formatProvenStrategyStars(rating: number): string {
  const filled = Math.max(0, Math.min(5, Math.round(rating)));
  return `${"★".repeat(filled)}${"☆".repeat(5 - filled)}`;
}

export function formatProvenStrategyScore(rating: number): string {
  if (!Number.isFinite(rating)) return "—";
  return Number.isInteger(rating) ? String(rating) : rating.toFixed(1);
}

const MAX_PREFILL_PLAN_TITLE_CHARS = 48;
const MAX_PREFILL_PLAN_DESCRIPTION_CHARS = 900;

export function buildPlanDraftFromProvenStrategy(
  item: Pick<
    LongTermProvenStrategyItem,
    "suggestion" | "latestLocalDate" | "latestNote"
  >,
): { readonly title: string; readonly description: string } {
  const cleanSuggestion = item.suggestion.trim().replace(/\s+/g, " ");
  const suggestionChars = Array.from(cleanSuggestion);
  const title =
    suggestionChars.length <= MAX_PREFILL_PLAN_TITLE_CHARS
      ? cleanSuggestion
      : `${suggestionChars.slice(0, MAX_PREFILL_PLAN_TITLE_CHARS - 1).join("")}…`;

  const notePart =
    item.latestNote && item.latestNote.trim().length > 0
      ? `\n${t.provenStrategies.noteLabel}（${item.latestLocalDate}）：${item.latestNote.trim()}`
      : "";
  const rawDescription = `${cleanSuggestion}${notePart}`;
  const descriptionChars = Array.from(rawDescription);
  const description =
    descriptionChars.length <= MAX_PREFILL_PLAN_DESCRIPTION_CHARS
      ? rawDescription
      : `${descriptionChars.slice(0, MAX_PREFILL_PLAN_DESCRIPTION_CHARS - 1).join("")}…`;

  return { title, description };
}

export type ChinaDeltaTone = "positive" | "caution" | "neutral";

export function getEventDeltaTone(
  metric: "mood" | "stress" | "energy",
  delta: number,
): ChinaDeltaTone {
  if (!Number.isFinite(delta) || Math.abs(delta) < 0.5) return "neutral";
  if (metric === "stress") {
    return delta >= 0.5 ? "caution" : "positive";
  }
  return delta >= 0.5 ? "positive" : "caution";
}

function formatSleepMetricPhrase(delta: number): string {
  if (!Number.isFinite(delta) || delta === 0) {
    return t.patternDiscovery.sleepEqual;
  }
  const absFixed = Math.abs(delta).toFixed(1);
  if (delta > 0) {
    return `${t.patternDiscovery.sleepHigherPrefix}+${absFixed}${t.patternDiscovery.sleepScoreUnit}`;
  }
  return `${t.patternDiscovery.sleepLowerPrefix}${absFixed}${t.patternDiscovery.sleepScoreUnit}`;
}

export function formatSleepComparisonCopy(
  comparison: LongTermSleepComparison,
): string {
  const { thresholdHours, sufficientCount, insufficientCount } = comparison;
  if (comparison.energyDelta === 0 && comparison.moodDelta === 0) {
    return `${t.patternDiscovery.sleepLeadPrefix}${thresholdHours}${t.patternDiscovery.sleepLeadMid}${sufficientCount}${t.patternDiscovery.sleepBothEqualMid}${insufficientCount}${t.patternDiscovery.sleepBothEqualSuffix}`;
  }
  return `${t.patternDiscovery.sleepLeadPrefix}${thresholdHours}${t.patternDiscovery.sleepLeadMid}${sufficientCount}${t.patternDiscovery.sleepLeadUnit}${insufficientCount}${t.patternDiscovery.sleepLeadAfterCount}${formatSleepMetricPhrase(comparison.energyDelta)}${t.patternDiscovery.sleepMoodPrefix}${formatSleepMetricPhrase(comparison.moodDelta)}。`;
}

function getOrderedEventMetrics(item: LongTermEventAttribution) {
  const metrics = [
    {
      key: "mood" as const,
      label: t.patternDiscovery.moodLabel,
      average: item.moodAverage,
      delta: item.moodDelta,
    },
    {
      key: "stress" as const,
      label: t.patternDiscovery.stressLabel,
      average: item.stressAverage,
      delta: item.stressDelta,
    },
    {
      key: "energy" as const,
      label: t.patternDiscovery.energyLabel,
      average: item.energyAverage,
      delta: item.energyDelta,
    },
  ];
  return metrics.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
}

export function ChinaLongTermPlansPanel({
  fetchImpl = fetch,
  initialWindow = 7,
  initialSummary,
  initialInsights,
  initialPlans,
  initialSuggestions,
  initialErrorCode = null,
  initialInsightNotice = null,
  initialSuggestionNotice = null,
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
  const [pendingDeleteKey, setPendingDeleteKey] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState("");
  const [errorCode, setErrorCode] = useState<string | null>(initialErrorCode);
  const [insightNotice, setInsightNotice] =
    useState<ChinaSectionFeedbackNotice | null>(initialInsightNotice);
  const [suggestionNotice, setSuggestionNotice] =
    useState<ChinaSectionFeedbackNotice | null>(initialSuggestionNotice);

  const [newPlanTitle, setNewPlanTitle] = useState("");
  const [newPlanDescription, setNewPlanDescription] = useState("");
  const [newPlanStartDate, setNewPlanStartDate] = useState(getTodayLocalDate);
  const [newPlanFrequency, setNewPlanFrequency] =
    useState<PlanCheckInFrequency>("weekly");
  const [actionDrafts, setActionDrafts] = useState<Record<string, string>>({});
  const createPlanFormRef = useRef<HTMLFormElement | null>(null);
  const createPlanTitleInputRef = useRef<HTMLInputElement | null>(null);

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

  function handleClientError(
    error: unknown,
    onSectionNotice?: (notice: ChinaSectionFeedbackNotice) => void,
  ) {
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
    onSectionNotice?.({
      kind: "error",
      code,
      message: mapLongTermPlansErrorMessage(code),
    });
  }

  async function handleGenerateInsight() {
    if (busyAction) return;
    setBusyAction("generate-insight");
    setErrorCode(null);
    setStatusMessage("");
    setInsightNotice(null);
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
        setInsightNotice({
          kind: "error",
          message: t.insights.insufficientNotice,
        });
      } else if (result.status === "safe_fallback") {
        const message = result.insight
          ? t.insights.fallbackNotice
          : mapSafeFallbackReasonMessage(result.reasonCodes);
        setStatusMessage(message);
        setInsightNotice({
          kind: result.insight ? "status" : "error",
          message,
          showSafetyLink: result.reasonCodes.includes(
            "CRISIS_OR_HIGH_RISK_SIGNAL",
          ),
        });
      } else {
        setStatusMessage(t.insights.generatedSuccess);
        setInsightNotice({
          kind: "status",
          message: t.insights.generatedSuccess,
        });
      }
    } catch (error) {
      handleClientError(error, setInsightNotice);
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

  async function handleDeleteInsight(insightId: string) {
    if (busyAction) return;
    setBusyAction(`insight-delete-${insightId}`);
    setErrorCode(null);
    setStatusMessage("");
    try {
      await deleteChinaLongTermInsight(insightId, fetchImpl);
      setInsights((prev) => prev.filter((item) => item.id !== insightId));
      setPendingDeleteKey((current) =>
        current === `insight:${insightId}` ? null : current,
      );
      setStatusMessage(t.insights.deletedSuccess);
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
    setSuggestionNotice(null);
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
        setSuggestionNotice({
          kind: "error",
          message: t.suggestions.insufficientNotice,
        });
      } else if (result.status === "safe_fallback") {
        const message = result.suggestion
          ? t.suggestions.fallbackNotice
          : mapSafeFallbackReasonMessage(result.reasonCodes);
        setStatusMessage(message);
        setSuggestionNotice({
          kind: result.suggestion ? "status" : "error",
          message,
          showSafetyLink: result.reasonCodes.includes(
            "CRISIS_OR_HIGH_RISK_SIGNAL",
          ),
        });
      } else {
        setStatusMessage(t.suggestions.generatedSuccess);
        setSuggestionNotice({
          kind: "status",
          message: t.suggestions.generatedSuccess,
        });
      }
    } catch (error) {
      handleClientError(error, setSuggestionNotice);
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

  async function handleDeleteSuggestion(suggestionId: string) {
    if (busyAction) return;
    setBusyAction(`suggestion-delete-${suggestionId}`);
    setErrorCode(null);
    setStatusMessage("");
    try {
      await deleteChinaPlanSuggestion(suggestionId, fetchImpl);
      setSuggestions((prev) => prev.filter((item) => item.id !== suggestionId));
      setPendingDeleteKey((current) =>
        current === `suggestion:${suggestionId}` ? null : current,
      );
      setStatusMessage(t.suggestions.deletedSuccess);
    } catch (error) {
      handleClientError(error);
    } finally {
      setBusyAction(null);
    }
  }

  function handlePrefillPlanFromStrategy(item: LongTermProvenStrategyItem) {
    const draft = buildPlanDraftFromProvenStrategy(item);
    setNewPlanTitle(draft.title);
    setNewPlanDescription(draft.description);
    setErrorCode(null);
    setStatusMessage(t.provenStrategies.prefilledNotice);
    createPlanFormRef.current?.scrollIntoView({
      behavior: "smooth",
      block: "start",
    });
    createPlanTitleInputRef.current?.focus({ preventScroll: true });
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
      <details className="cn-boundary-disclosure">
        <summary className="cn-boundary-summary">
          <span className="cn-boundary-summary-label">
            <Info size={16} aria-hidden="true" />
            <span>{t.boundaryDisclosureTitle}</span>
          </span>
          <ChevronDown
            className="cn-boundary-chevron"
            size={16}
            aria-hidden="true"
          />
        </summary>
        <div className="cn-boundary-content">
          <p role="note">{t.safetyDisclaimer}</p>
          <p>{t.aiBoundaryNote}</p>
        </div>
      </details>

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
                setInsightNotice(null);
                setSuggestionNotice(null);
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

          <section
            className="cn-proven-strategies"
            aria-labelledby="cn-proven-strategies-heading"
          >
            <div className="cn-proven-strategies-head">
              <h2 id="cn-proven-strategies-heading">
                {t.provenStrategies.title}
              </h2>
              <p className="cn-proven-strategies-sub">
                {t.provenStrategies.subtitle}
              </p>
            </div>
            {(() => {
              const proven = summary?.provenStrategies;
              const effective = proven?.effective ?? [];
              const lessEffective = proven?.lessEffective ?? [];
              const hasAny = effective.length > 0 || lessEffective.length > 0;

              if (!hasAny) {
                return (
                  <p className="cn-proven-empty">
                    {t.provenStrategies.emptyAll}{" "}
                    <Link href="/cn/auth/history">
                      {t.provenStrategies.historyLink}
                    </Link>
                  </p>
                );
              }

              return (
                <div className="cn-proven-strategies-body">
                  {effective.length > 0 ? (
                    <ul
                      className="cn-proven-list"
                      aria-label={t.provenStrategies.effectiveLabel}
                    >
                      {effective.map((item) => (
                        <li
                          key={`${item.latestEntryId}-${item.suggestion}`}
                          className="cn-proven-card"
                        >
                          <div className="cn-proven-card-top">
                            <p className="cn-proven-suggestion">
                              {item.suggestion}
                            </p>
                            <div className="cn-proven-badges">
                              <span
                                className="cn-proven-rating"
                                aria-label={`${formatProvenStrategyScore(item.averageRating)} ${t.provenStrategies.ratingUnit}`}
                              >
                                <span
                                  className="cn-proven-stars"
                                  aria-hidden="true"
                                >
                                  {formatProvenStrategyStars(
                                    item.averageRating,
                                  )}
                                </span>{" "}
                                <span>
                                  {formatProvenStrategyScore(
                                    item.averageRating,
                                  )}{" "}
                                  {t.provenStrategies.ratingUnit}
                                </span>
                              </span>
                              {item.attemptCount > 1 && (
                                <span className="cn-proven-attempts">
                                  {t.provenStrategies.attemptCountPrefix}
                                  {item.attemptCount}
                                  {t.provenStrategies.attemptCountSuffix}
                                </span>
                              )}
                            </div>
                          </div>
                          {item.latestNote && (
                            <p className="cn-proven-note">
                              <span className="cn-proven-note-label">
                                {t.provenStrategies.noteLabel}：
                              </span>
                              {item.latestNote}
                            </p>
                          )}
                          <div className="cn-proven-card-footer">
                            <span className="cn-proven-meta">
                              {item.latestLocalDate} ·{" "}
                              <Link
                                href={`/cn/auth/entries/${encodeURIComponent(item.latestEntryId)}`}
                                className="cn-proven-entry-link"
                              >
                                {t.provenStrategies.viewEntryLink}
                              </Link>
                            </span>
                            <button
                              type="button"
                              className="secondary-button cn-proven-prefill-btn"
                              disabled={busyAction !== null}
                              onClick={() =>
                                handlePrefillPlanFromStrategy(item)
                              }
                            >
                              {t.provenStrategies.prefillPlanButton}
                            </button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="cn-proven-empty">
                      {t.provenStrategies.emptyEffectiveOnly}
                    </p>
                  )}

                  {lessEffective.length > 0 && (
                    <details className="cn-dismissed-disclosure cn-proven-less-disclosure">
                      <summary className="cn-dismissed-summary">
                        <span>
                          {t.provenStrategies.lessEffectiveToggle} (
                          {lessEffective.length})
                        </span>
                        <ChevronDown
                          className="cn-dismissed-chevron"
                          size={16}
                          aria-hidden="true"
                        />
                      </summary>
                      <ul className="cn-dismissed-list cn-proven-less-list">
                        {lessEffective.map((item) => (
                          <li
                            key={`${item.latestEntryId}-${item.suggestion}`}
                            className="cn-proven-less-item"
                          >
                            <div className="cn-proven-less-head">
                              <span className="cn-proven-less-text">
                                {item.suggestion}
                              </span>
                              <span className="cn-proven-less-rating">
                                {formatProvenStrategyScore(item.averageRating)}{" "}
                                {t.provenStrategies.ratingUnit}
                                {item.attemptCount > 1
                                  ? ` · ${t.provenStrategies.attemptCountPrefix}${item.attemptCount}${t.provenStrategies.attemptCountSuffix}`
                                  : ""}
                              </span>
                            </div>
                            {item.latestNote && (
                              <p className="cn-proven-note">
                                <span className="cn-proven-note-label">
                                  {t.provenStrategies.noteLabel}：
                                </span>
                                {item.latestNote}
                              </p>
                            )}
                            <span className="cn-proven-meta">
                              {item.latestLocalDate} ·{" "}
                              <Link
                                href={`/cn/auth/entries/${encodeURIComponent(item.latestEntryId)}`}
                                className="cn-proven-entry-link"
                              >
                                {t.provenStrategies.viewEntryLink}
                              </Link>
                            </span>
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </div>
              );
            })()}
          </section>

          <section
            className="cn-pattern-discovery"
            aria-labelledby="cn-pattern-discovery-heading"
          >
            <div className="cn-pattern-discovery-head">
              <h2 id="cn-pattern-discovery-heading">
                {t.patternDiscovery.title}
              </h2>
              <p className="cn-pattern-discovery-sub">
                {t.patternDiscovery.subtitle}
              </p>
            </div>
            {(() => {
              const discovery = summary?.patternDiscovery;
              const eventAttributions = discovery?.eventAttributions ?? [];
              const sleepComparison = discovery?.sleepComparison ?? null;
              const hasAnyPattern =
                eventAttributions.length > 0 || sleepComparison !== null;

              if (!hasAnyPattern) {
                return (
                  <p className="cn-pattern-empty">
                    {t.patternDiscovery.emptyAll}
                  </p>
                );
              }

              return (
                <div className="cn-pattern-discovery-body">
                  <div className="cn-pattern-block">
                    <h3>{t.patternDiscovery.eventsTitle}</h3>
                    {eventAttributions.length > 0 ? (
                      <div className="cn-event-attr-list">
                        {eventAttributions.map((item) => {
                          const orderedMetrics = getOrderedEventMetrics(item);
                          return (
                            <article
                              key={item.tag}
                              className="cn-event-attr-card"
                            >
                              <div className="cn-event-attr-head">
                                <strong className="cn-event-attr-tag">
                                  {eventTagLabels[item.tag] ?? item.tag}
                                </strong>
                                <span className="cn-event-attr-count">
                                  {t.patternDiscovery.countPrefix}
                                  {item.count}
                                  {t.patternDiscovery.countSuffix}
                                </span>
                              </div>
                              <div className="cn-event-attr-metrics">
                                {orderedMetrics.map((metric) => {
                                  const tone = getEventDeltaTone(
                                    metric.key,
                                    metric.delta,
                                  );
                                  return (
                                    <span
                                      key={metric.key}
                                      className={`cn-delta-chip cn-delta-${tone}`}
                                    >
                                      {metric.label} {metric.average.toFixed(1)}
                                      ，{t.patternDiscovery.versusOverall}{" "}
                                      {formatSignedDelta(metric.delta)}
                                    </span>
                                  );
                                })}
                              </div>
                            </article>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="cn-pattern-empty">
                        {t.patternDiscovery.emptyEvents}
                      </p>
                    )}
                  </div>

                  <div className="cn-pattern-block">
                    <h3>{t.patternDiscovery.sleepTitle}</h3>
                    {sleepComparison ? (
                      <div className="cn-sleep-comparison-card">
                        <p className="cn-sleep-comparison-text">
                          {formatSleepComparisonCopy(sleepComparison)}
                        </p>
                      </div>
                    ) : (
                      <p className="cn-pattern-empty">
                        {t.patternDiscovery.emptySleep}
                      </p>
                    )}
                  </div>

                  <p className="cn-pattern-footnote">
                    {t.patternDiscovery.nonCausalHint}
                  </p>
                </div>
              );
            })()}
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
            {insightNotice && (
              <div
                role={insightNotice.kind === "error" ? "alert" : "status"}
                aria-live="polite"
              >
                <p>{insightNotice.message}</p>
                {insightNotice.code === "AI_CONSENT_REQUIRED" && (
                  <p>
                    <Link href="/cn/auth/overview">{t.overviewLink}</Link>
                  </p>
                )}
                {insightNotice.showSafetyLink && (
                  <p>
                    <Link href="/cn/safety">{t.safetyLink}</Link>
                  </p>
                )}
              </div>
            )}
            {(() => {
              const visibleInsights = insights.filter(
                (item) => item.status !== "dismissed",
              );
              const dismissedInsights = insights.filter(
                (item) => item.status === "dismissed",
              );
              return (
                <>
                  {visibleInsights.length === 0 ? (
                    <p>{t.insights.empty}</p>
                  ) : (
                    <ul>
                      {visibleInsights.map((insight) => (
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
                                    <li key={`${insight.id}-s-${idx}`}>
                                      {item}
                                    </li>
                                  ))}
                                </ul>
                              </div>
                            )}
                            {insight.watchPoints.length > 0 && (
                              <div>
                                <h4>{t.insights.watchPointsLabel}</h4>
                                <ul>
                                  {insight.watchPoints.map((item, idx) => (
                                    <li key={`${insight.id}-w-${idx}`}>
                                      {item}
                                    </li>
                                  ))}
                                </ul>
                              </div>
                            )}
                            {insight.gentleSuggestions.length > 0 && (
                              <div>
                                <h4>{t.insights.suggestionsLabel}</h4>
                                <ul>
                                  {insight.gentleSuggestions.map(
                                    (item, idx) => (
                                      <li key={`${insight.id}-g-${idx}`}>
                                        <strong>{item.title}</strong>：
                                        {item.description}
                                      </li>
                                    ),
                                  )}
                                </ul>
                              </div>
                            )}
                            {insight.status === "draft" && (
                              <div className="home-actions">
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
                                    handleInsightTransition(
                                      insight.id,
                                      "dismiss",
                                    )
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

                  {dismissedInsights.length > 0 && (
                    <details className="cn-dismissed-disclosure">
                      <summary className="cn-dismissed-summary">
                        <span>
                          {t.insights.dismissedTogglePrefix} (
                          {dismissedInsights.length})
                        </span>
                        <ChevronDown
                          className="cn-dismissed-chevron"
                          size={16}
                          aria-hidden="true"
                        />
                      </summary>
                      <ul className="cn-dismissed-list">
                        {dismissedInsights.map((insight) => {
                          const deleteKey = `insight:${insight.id}`;
                          const isConfirming = pendingDeleteKey === deleteKey;
                          return (
                            <li key={insight.id} className="cn-dismissed-item">
                              <div className="cn-dismissed-item-info">
                                <strong className="cn-dismissed-item-title">
                                  {insight.title}
                                </strong>
                                <span className="cn-dismissed-item-meta">
                                  {insight.startDate} — {insight.endDate} ·{" "}
                                  {t.insights.statuses[insight.status]}
                                </span>
                              </div>
                              <div className="cn-dismissed-item-actions">
                                {isConfirming ? (
                                  <>
                                    <button
                                      type="button"
                                      className="cn-danger-confirm-btn"
                                      disabled={busyAction !== null}
                                      onClick={() =>
                                        handleDeleteInsight(insight.id)
                                      }
                                    >
                                      {t.insights.confirmDeleteButton}
                                    </button>
                                    <button
                                      type="button"
                                      className="secondary-button cn-compact-btn"
                                      disabled={busyAction !== null}
                                      onClick={() => setPendingDeleteKey(null)}
                                    >
                                      {t.insights.cancelDeleteButton}
                                    </button>
                                  </>
                                ) : (
                                  <button
                                    type="button"
                                    className="cn-danger-ghost-btn"
                                    disabled={busyAction !== null}
                                    onClick={() =>
                                      setPendingDeleteKey(deleteKey)
                                    }
                                  >
                                    {t.insights.deleteButton}
                                  </button>
                                )}
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    </details>
                  )}
                </>
              );
            })()}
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
            {suggestionNotice && (
              <div
                role={suggestionNotice.kind === "error" ? "alert" : "status"}
                aria-live="polite"
              >
                <p>{suggestionNotice.message}</p>
                {suggestionNotice.code === "AI_CONSENT_REQUIRED" && (
                  <p>
                    <Link href="/cn/auth/overview">{t.overviewLink}</Link>
                  </p>
                )}
                {suggestionNotice.showSafetyLink && (
                  <p>
                    <Link href="/cn/safety">{t.safetyLink}</Link>
                  </p>
                )}
              </div>
            )}
            {(() => {
              const visibleSuggestions = suggestions.filter(
                (item) => item.status !== "dismissed",
              );
              const dismissedSuggestions = suggestions.filter(
                (item) => item.status === "dismissed",
              );
              return (
                <>
                  {visibleSuggestions.length === 0 ? (
                    <p>{t.suggestions.empty}</p>
                  ) : (
                    <ul>
                      {visibleSuggestions.map((suggestion) => (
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
                              {t.suggestions.rationaleLabel}：
                              {suggestion.rationale}
                            </p>
                            <h4>{t.suggestions.actionsLabel}</h4>
                            <ul>
                              {suggestion.suggestedActions.map((act, idx) => (
                                <li key={`${suggestion.id}-act-${idx}`}>
                                  <strong>{act.title}</strong>
                                  {act.description
                                    ? `：${act.description}`
                                    : ""}
                                  （{t.suggestions.dueInDaysPrefix}
                                  {act.suggestedDueInDays}
                                  {t.suggestions.dueInDaysSuffix}）
                                </li>
                              ))}
                            </ul>
                            {suggestion.status === "draft" && (
                              <div className="home-actions">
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

                  {dismissedSuggestions.length > 0 && (
                    <details className="cn-dismissed-disclosure">
                      <summary className="cn-dismissed-summary">
                        <span>
                          {t.suggestions.dismissedTogglePrefix} (
                          {dismissedSuggestions.length})
                        </span>
                        <ChevronDown
                          className="cn-dismissed-chevron"
                          size={16}
                          aria-hidden="true"
                        />
                      </summary>
                      <ul className="cn-dismissed-list">
                        {dismissedSuggestions.map((suggestion) => {
                          const deleteKey = `suggestion:${suggestion.id}`;
                          const isConfirming = pendingDeleteKey === deleteKey;
                          return (
                            <li
                              key={suggestion.id}
                              className="cn-dismissed-item"
                            >
                              <div className="cn-dismissed-item-info">
                                <strong className="cn-dismissed-item-title">
                                  {suggestion.title}
                                </strong>
                                <span className="cn-dismissed-item-meta">
                                  {suggestion.startDate} — {suggestion.endDate}{" "}
                                  · {t.suggestions.statuses[suggestion.status]}
                                </span>
                              </div>
                              <div className="cn-dismissed-item-actions">
                                {isConfirming ? (
                                  <>
                                    <button
                                      type="button"
                                      className="cn-danger-confirm-btn"
                                      disabled={busyAction !== null}
                                      onClick={() =>
                                        handleDeleteSuggestion(suggestion.id)
                                      }
                                    >
                                      {t.suggestions.confirmDeleteButton}
                                    </button>
                                    <button
                                      type="button"
                                      className="secondary-button cn-compact-btn"
                                      disabled={busyAction !== null}
                                      onClick={() => setPendingDeleteKey(null)}
                                    >
                                      {t.suggestions.cancelDeleteButton}
                                    </button>
                                  </>
                                ) : (
                                  <button
                                    type="button"
                                    className="cn-danger-ghost-btn"
                                    disabled={busyAction !== null}
                                    onClick={() =>
                                      setPendingDeleteKey(deleteKey)
                                    }
                                  >
                                    {t.suggestions.deleteButton}
                                  </button>
                                )}
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    </details>
                  )}
                </>
              );
            })()}
          </section>

          <section aria-labelledby="cn-action-plans-heading">
            <h2 id="cn-action-plans-heading">{t.plans.title}</h2>
            <form
              ref={createPlanFormRef}
              id="cn-create-manual-plan-form"
              onSubmit={handleCreatePlan}
            >
              <h3>{t.plans.createTitle}</h3>
              <label>
                {t.plans.titleLabel}
                <input
                  ref={createPlanTitleInputRef}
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
