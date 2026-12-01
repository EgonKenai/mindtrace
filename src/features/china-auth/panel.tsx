"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { cnAuth as t } from "@/i18n/messages/cn-auth";
import { clearChinaNavState } from "@/features/china-public/nav";
import { ChinaThemeSelector } from "@/features/china-public/theme";

export type ChinaDeletionTaskState =
  | "requested"
  | "processing"
  | "retry_wait"
  | "reconciliation_required"
  | "failed";

export type ChinaDeletionClientStatus =
  | { readonly hasActiveRequest: false }
  | {
      readonly hasActiveRequest: true;
      readonly deletionId: string;
      readonly state: ChinaDeletionTaskState;
      readonly requestedAt: string;
      readonly scheduledAt: string;
      readonly taskVersion: string;
      readonly canCancel: boolean;
    };

export interface ChinaDeletionRequestResult {
  readonly deletionId: string;
  readonly state: "requested";
  readonly requestedAt: string;
  readonly scheduledAt: string;
  readonly taskVersion: string;
}

export interface ChinaDeletionCancelResult {
  readonly deletionId: string;
  readonly state: "cancelled";
  readonly cancelledAt: string;
  readonly taskVersion: string;
}

export class ChinaDeletionClientError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "ChinaDeletionClientError";
  }
}

export class ChinaExportClientError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "ChinaExportClientError";
  }
}

export interface ChinaExportDownloadResult {
  readonly filename: string;
  readonly blob: Blob;
}

export interface ExportDownloadRuntime {
  readonly createObjectURL: (blob: Blob) => string;
  readonly revokeObjectURL: (url: string) => void;
  readonly triggerAnchor: (url: string, filename: string) => void;
}

const DEFAULT_EXPORT_FILENAME = "mindtrace-export.json";
const SAFE_EXPORT_FILENAME_PATTERN = /^[a-zA-Z0-9-]{1,123}\.json$/;

export function mapDeletionErrorMessage(code: string): string {
  const table = t.deletion.errors as Readonly<Record<string, string>>;
  return table[code] ?? t.deletion.errors.UNAVAILABLE;
}

export function mapExportErrorMessage(code: string): string {
  const table = t.export.errors as Readonly<Record<string, string>>;
  return table[code] ?? t.export.errors.UNAVAILABLE;
}

export function parseSafeExportFilename(
  contentDisposition: string | null,
): string {
  if (!contentDisposition) return DEFAULT_EXPORT_FILENAME;
  const match = /filename=(?:"([^"]+)"|([^;\s]+))/i.exec(contentDisposition);
  const candidate = (match?.[1] ?? match?.[2] ?? "").trim();
  return SAFE_EXPORT_FILENAME_PATTERN.test(candidate)
    ? candidate
    : DEFAULT_EXPORT_FILENAME;
}

async function fetchSessionCsrf(
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
  createError: (code: string) => Error = (code) =>
    new ChinaDeletionClientError(code),
): Promise<string> {
  const response = await fetchImpl("/api/cn/auth/session", {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    signal,
  });
  if (!response.ok) {
    throw createError(
      response.status === 400 || response.status === 401
        ? "UNAUTHENTICATED"
        : "UNAVAILABLE",
    );
  }
  const payload = (await response.json()) as { csrf?: unknown };
  if (typeof payload.csrf !== "string" || payload.csrf.length === 0) {
    throw createError("UNAUTHENTICATED");
  }
  return payload.csrf;
}

export async function requestAccountExport(
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<ChinaExportDownloadResult> {
  const csrf = await fetchSessionCsrf(
    fetchImpl,
    signal,
    (code) => new ChinaExportClientError(code),
  );
  const response = await fetchImpl("/api/cn/account/export", {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    signal,
    headers: {
      "Content-Type": "application/json",
      "x-mindtrace-csrf": csrf,
    },
    body: JSON.stringify({}),
  });
  if (!response.ok) {
    let payload: { error?: { code?: unknown } } | null = null;
    try {
      payload = (await response.json()) as { error?: { code?: unknown } };
    } catch {
      payload = null;
    }
    const code =
      typeof payload?.error?.code === "string"
        ? payload.error.code
        : response.status === 401
          ? "UNAUTHENTICATED"
          : "UNAVAILABLE";
    throw new ChinaExportClientError(code);
  }
  const contentType = response.headers
    .get("content-type")
    ?.split(";")[0]
    .trim()
    .toLowerCase();
  if (contentType !== "application/json") {
    throw new ChinaExportClientError("UNAVAILABLE");
  }
  const filename = parseSafeExportFilename(
    response.headers.get("content-disposition"),
  );
  const blob = await response.blob();
  return { filename, blob };
}

function defaultExportDownloadRuntime(): ExportDownloadRuntime {
  return {
    createObjectURL: (blob) => URL.createObjectURL(blob),
    revokeObjectURL: (url) => URL.revokeObjectURL(url),
    triggerAnchor: (url, filename) => {
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      link.rel = "noopener noreferrer";
      link.style.display = "none";
      document.body.appendChild(link);
      try {
        link.click();
      } finally {
        link.remove();
      }
    },
  };
}

export function triggerExportBlobDownload(
  result: ChinaExportDownloadResult,
  runtime: ExportDownloadRuntime = defaultExportDownloadRuntime(),
): void {
  const safeFilename = parseSafeExportFilename(
    `attachment; filename="${result.filename}"`,
  );
  const objectUrl = runtime.createObjectURL(result.blob);
  try {
    runtime.triggerAnchor(objectUrl, safeFilename);
  } finally {
    runtime.revokeObjectURL(objectUrl);
  }
}

async function postDeletionApi<T>(
  action: "status" | "request" | "cancel",
  body: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<T> {
  const csrf = await fetchSessionCsrf(fetchImpl, signal);
  const response = await fetchImpl(`/api/cn/account/deletion/${action}`, {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    signal,
    headers: {
      "Content-Type": "application/json",
      "x-mindtrace-csrf": csrf,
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
          : "UNAVAILABLE";
    throw new ChinaDeletionClientError(code);
  }
  if (!payload || payload.data === undefined) {
    throw new ChinaDeletionClientError("UNAVAILABLE");
  }
  return payload.data;
}

export function fetchAccountDeletionStatus(
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<ChinaDeletionClientStatus> {
  return postDeletionApi<ChinaDeletionClientStatus>(
    "status",
    {},
    fetchImpl,
    signal,
  );
}

export function requestAccountDeletion(
  fetchImpl: typeof fetch = fetch,
): Promise<ChinaDeletionRequestResult> {
  return postDeletionApi<ChinaDeletionRequestResult>(
    "request",
    { confirmPermanentDeletion: true },
    fetchImpl,
  );
}

export function cancelAccountDeletion(
  deletionId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ChinaDeletionCancelResult> {
  return postDeletionApi<ChinaDeletionCancelResult>(
    "cancel",
    { deletionId },
    fetchImpl,
  );
}

export function ChinaAccountExportSection({
  fetchImpl = fetch,
  downloadRuntime,
}: {
  fetchImpl?: typeof fetch;
  downloadRuntime?: ExportDownloadRuntime;
}) {
  const e = t.export;
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [errorCode, setErrorCode] = useState<string | null>(null);

  async function handleExport() {
    if (busy) return;
    setBusy(true);
    setErrorCode(null);
    setFeedback("");
    try {
      const result = await requestAccountExport(fetchImpl);
      triggerExportBlobDownload(result, downloadRuntime);
      setFeedback(`${e.success}${result.filename}`);
    } catch (error) {
      setErrorCode(
        error instanceof ChinaExportClientError ? error.code : "UNAVAILABLE",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="cn-account-export-heading">
      <h2 id="cn-account-export-heading">{e.title}</h2>
      <p>{e.description}</p>
      <p>{e.recentAuthHint}</p>
      <button type="button" disabled={busy} onClick={handleExport}>
        {busy ? e.downloadingButton : e.downloadButton}
      </button>
      {feedback && (
        <p role="status" aria-live="polite">
          {feedback}
        </p>
      )}
      {errorCode && (
        <div role="alert">
          <p>{mapExportErrorMessage(errorCode)}</p>
          {(errorCode === "RECENT_AUTH_REQUIRED" ||
            errorCode === "UNAUTHENTICATED") && (
            <p>
              <Link href="/cn/auth/login">{e.reloginLink}</Link>
            </p>
          )}
        </div>
      )}
    </section>
  );
}

export function ChinaAccountDeletionSection({
  initialStatus,
  fetchImpl = fetch,
}: {
  initialStatus?: ChinaDeletionClientStatus;
  fetchImpl?: typeof fetch;
}) {
  const d = t.deletion;
  const [status, setStatus] = useState<ChinaDeletionClientStatus | null>(
    initialStatus ?? null,
  );
  const [loading, setLoading] = useState(initialStatus === undefined);
  const [busy, setBusy] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [submittedScheduledAt, setSubmittedScheduledAt] = useState<
    string | null
  >(null);

  useEffect(() => {
    if (initialStatus !== undefined) return;
    const controller = new AbortController();
    void fetchAccountDeletionStatus(fetchImpl, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) {
          setStatus(data);
          setErrorCode(null);
        }
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setErrorCode(
          error instanceof ChinaDeletionClientError
            ? error.code
            : "UNAVAILABLE",
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [fetchImpl, initialStatus]);

  async function refreshStatus() {
    if (busy) return;
    setBusy(true);
    setErrorCode(null);
    setFeedback("");
    try {
      const data = await fetchAccountDeletionStatus(fetchImpl);
      setStatus(data);
    } catch (error) {
      setErrorCode(
        error instanceof ChinaDeletionClientError ? error.code : "UNAVAILABLE",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleRequest(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !confirmed) return;
    setBusy(true);
    setErrorCode(null);
    setFeedback("");
    try {
      const result = await requestAccountDeletion(fetchImpl);
      setSubmittedScheduledAt(result.scheduledAt);
      setStatus({
        hasActiveRequest: true,
        deletionId: result.deletionId,
        state: result.state,
        requestedAt: result.requestedAt,
        scheduledAt: result.scheduledAt,
        taskVersion: result.taskVersion,
        canCancel: true,
      });
      setConfirmed(false);
      setFeedback(`${d.requestSuccess}${result.scheduledAt}`);
    } catch (error) {
      setErrorCode(
        error instanceof ChinaDeletionClientError ? error.code : "UNAVAILABLE",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleCancel() {
    if (busy || !status?.hasActiveRequest || !status.canCancel) return;
    setBusy(true);
    setErrorCode(null);
    setFeedback("");
    try {
      await cancelAccountDeletion(status.deletionId, fetchImpl);
      setStatus({ hasActiveRequest: false });
      setSubmittedScheduledAt(null);
      setFeedback(d.cancelSuccess);
    } catch (error) {
      setErrorCode(
        error instanceof ChinaDeletionClientError ? error.code : "UNAVAILABLE",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="cn-account-deletion-heading">
      <h2 id="cn-account-deletion-heading">{d.title}</h2>
      <p>{d.description}</p>
      <p>{d.coolingOffHint}</p>

      {loading ? (
        <p role="status" aria-live="polite">
          {d.loading}
        </p>
      ) : submittedScheduledAt ? (
        <div>
          <p role="status" aria-live="polite">
            {feedback}
          </p>
          <p>
            <Link href="/cn/auth/login">{d.reloginLink}</Link>
          </p>
        </div>
      ) : status?.hasActiveRequest ? (
        <div>
          <h3>{d.activeTitle}</h3>
          <dl>
            <dt>{d.statusLabel}</dt>
            <dd>{d.states[status.state]}</dd>
            <dt>{d.requestedAtLabel}</dt>
            <dd>{status.requestedAt}</dd>
            <dt>{d.scheduledAtLabel}</dt>
            <dd>{status.scheduledAt}</dd>
          </dl>
          {status.canCancel ? (
            <button type="button" disabled={busy} onClick={handleCancel}>
              {busy ? d.cancellingButton : d.cancelButton}
            </button>
          ) : (
            <p>{d.cannotCancelHint}</p>
          )}
          <button type="button" disabled={busy} onClick={refreshStatus}>
            {d.refreshButton}
          </button>
        </div>
      ) : (
        <form onSubmit={handleRequest}>
          <label>
            <input
              type="checkbox"
              name="confirmPermanentDeletion"
              checked={confirmed}
              onChange={(event) => setConfirmed(event.target.checked)}
              disabled={busy}
            />
            {d.confirmLabel}
          </label>
          <button type="submit" disabled={busy || !confirmed}>
            {busy ? d.requestingButton : d.requestButton}
          </button>
        </form>
      )}

      {feedback && !submittedScheduledAt && (
        <p role="status" aria-live="polite">
          {feedback}
        </p>
      )}
      {errorCode && (
        <div role="alert">
          <p>{mapDeletionErrorMessage(errorCode)}</p>
          {(errorCode === "RECENT_AUTH_REQUIRED" ||
            errorCode === "UNAUTHENTICATED") && (
            <p>
              <Link href="/cn/auth/login">{d.reloginLink}</Link>
            </p>
          )}
        </div>
      )}
    </section>
  );
}

export function ChinaAuthPanel({
  mode,
}: {
  mode: "login" | "register" | "onboarding" | "overview";
}) {
  const router = useRouter(),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [email, setEmail] = useState(""),
    [code, setCode] = useState(""),
    [challenge, setChallenge] = useState(""),
    [csrf, setCsrf] = useState("");
  async function api(action: string, body?: unknown, token?: string) {
    const r = await fetch(`/api/cn/auth/${action}`, {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { "x-mindtrace-csrf": token } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!r.ok) throw new Error(r.status === 429 ? t.limited : t.error);
    return r.json();
  }
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setMessage("");
    try {
      if (mode === "login" || mode === "register") {
        if (!challenge) {
          const submittedEmail = email.trim();
          const initial = await api("begin");
          setCsrf(initial.csrf);
          const sent = await api(
            "send",
            {
              email: submittedEmail,
              intent: mode === "register" ? "signup" : "signin",
              defaults: {
                locale: "zh-CN",
                timeZone:
                  Intl.DateTimeFormat().resolvedOptions().timeZone ||
                  "Asia/Shanghai",
              },
            },
            initial.csrf,
          );
          setEmail(submittedEmail);
          setCode("");
          setChallenge(sent.challenge);
          setMessage(t.sent);
        } else {
          await api("verify", { challenge, code: code.trim() }, csrf);
          const state = await api("session");
          router.replace(
            state.hasProductAccess ? "/cn/auth/today" : "/cn/auth/onboarding",
          );
          router.refresh();
        }
      } else {
        const state = await api("session");
        await api(
          "consent",
          {
            adultConfirmed: data.has("adult"),
            privacyAccepted: data.has("privacy"),
            productBoundaryAccepted: data.has("boundary"),
            aiProcessingAccepted: data.has("ai"),
            locale: "zh-CN",
            timeZone:
              Intl.DateTimeFormat().resolvedOptions().timeZone ||
              "Asia/Shanghai",
          },
          state.csrf,
        );
        router.replace("/cn/auth/today");
        router.refresh();
      }
    } catch (error) {
      setMessage(
        error instanceof Error && error.message === t.limited
          ? t.limited
          : t.error,
      );
      if (mode === "login" || mode === "register") {
        setChallenge("");
        setCsrf("");
        setCode("");
      }
    } finally {
      setBusy(false);
    }
  }
  async function logout() {
    if (busy) return;
    setBusy(true);
    try {
      const state = await api("session");
      await api("logout", undefined, state.csrf);
      clearChinaNavState();
      router.replace("/cn/auth/login");
      router.refresh();
    } catch {
      setMessage(t.error);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section>
      <h1>{t[mode]}</h1>
      {mode === "overview" ? (
        <>
          <p>{t.ready}</p>
          <p>{t.isolated}</p>
          <button disabled={busy} onClick={logout}>
            {t.logout}
          </button>
          <ChinaThemeSelector />
          <ChinaAccountExportSection />
          <ChinaAccountDeletionSection />
        </>
      ) : (
        <form onSubmit={submit}>
          {mode === "login" || mode === "register" ? (
            <>
              {!challenge ? (
                <label key="email-field">
                  {t.email}
                  <input
                    key="email"
                    name="email"
                    type="email"
                    autoComplete="email"
                    maxLength={254}
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    required
                    disabled={busy}
                  />
                </label>
              ) : (
                <>
                  {email && (
                    <p className="cn-auth-sent-email">
                      {t.sentTo}
                      <strong>{email}</strong>
                    </p>
                  )}
                  <label key="otp-field">
                    {t.code}
                    <input
                      key="otp"
                      name="code"
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      pattern="[0-9]{6}"
                      maxLength={6}
                      value={code}
                      onChange={(event) => setCode(event.target.value)}
                      required
                      disabled={busy}
                    />
                  </label>
                </>
              )}
            </>
          ) : (
            <>
              <details>
                <summary>{t.policyTitle}</summary>
                <p>{t.privacyNote}</p>
                <p>{t.aiNote}</p>
              </details>
              {(["adult", "privacy", "boundary", "ai"] as const).map((name) => (
                <label key={name}>
                  <input
                    type="checkbox"
                    name={name}
                    required={name !== "ai"}
                    disabled={busy}
                  />
                  {t[name]}
                </label>
              ))}
            </>
          )}
          <button disabled={busy}>
            {busy
              ? t.busy
              : mode === "onboarding"
                ? t.continue
                : challenge
                  ? t.verify
                  : t.send}
          </button>
        </form>
      )}
      <p role="status" aria-live="polite">
        {message}
      </p>
      <p>{t.safety}</p>
    </section>
  );
}
