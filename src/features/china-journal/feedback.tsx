"use client";

import { useEffect, useState, type FormEvent } from "react";
import { z } from "zod";
import type { FeedbackResult } from "@/features/ai-feedback/model";
import { cnFeedback as t } from "@/i18n/messages/cn-feedback";
import { feedbackResultSchema } from "@/lib/validation/ai-feedback";
import {
  MAX_SUGGESTION_INDEX,
  suggestionOutcomeRecordSchema,
  suggestionOutcomeUpsertInputSchema,
  type SuggestionOutcomeRecord,
  type SuggestionOutcomeUpsertInput,
} from "@/lib/validation/feedback-outcome-safety";
import type { FeedbackSnapshot } from "@/server/data/postgres/feedback-repository";

export const SUGGESTION_RATING_VALUES = [1, 2, 3, 4, 5] as const;

export type ChinaFeedbackOutcomeClientErrorCode =
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "INVALID_REQUEST"
  | "NOT_FOUND"
  | "UNAVAILABLE";

const KNOWN_OUTCOME_ERROR_CODES = new Set<string>([
  "UNAUTHENTICATED",
  "FORBIDDEN",
  "INVALID_REQUEST",
  "NOT_FOUND",
  "UNAVAILABLE",
]);

export class ChinaFeedbackOutcomeClientError extends Error {
  constructor(readonly code: ChinaFeedbackOutcomeClientErrorCode) {
    super(code);
    this.name = "ChinaFeedbackOutcomeClientError";
  }
}

export interface SuggestionOutcomeDraft {
  readonly attempted: boolean;
  readonly helpfulnessRating: number | null;
}

const outcomeListResponseSchema = z.object({
  data: z.object({
    outcomes: z.array(suggestionOutcomeRecordSchema),
  }),
});

const outcomeSingleResponseSchema = z.object({
  data: z.object({
    outcome: suggestionOutcomeRecordSchema,
  }),
});

export function canCollectSuggestionOutcome(
  result: FeedbackResult | null | undefined,
  revision: number | undefined,
): boolean {
  if (
    typeof revision !== "number" ||
    !Number.isSafeInteger(revision) ||
    revision < 1
  ) {
    return false;
  }
  if (!result) return false;
  if (result.policyDecision !== "allow_generation") return false;
  if (result.status !== "generated") return false;
  const firstSuggestion = result.suggestions[MAX_SUGGESTION_INDEX];
  return (
    typeof firstSuggestion === "string" && firstSuggestion.trim().length > 0
  );
}

export function createInitialOutcomeDraft(
  outcome?: SuggestionOutcomeRecord | null,
): SuggestionOutcomeDraft {
  if (!outcome) {
    return { attempted: false, helpfulnessRating: null };
  }
  return {
    attempted: outcome.attempted,
    helpfulnessRating: outcome.attempted ? outcome.helpfulnessRating : null,
  };
}

export function updateOutcomeAttempted(
  draft: SuggestionOutcomeDraft,
  attempted: boolean,
): SuggestionOutcomeDraft {
  if (!attempted) {
    return { attempted: false, helpfulnessRating: null };
  }
  return {
    attempted: true,
    helpfulnessRating: draft.helpfulnessRating,
  };
}

export function updateOutcomeRating(
  draft: SuggestionOutcomeDraft,
  rating: number | null,
): SuggestionOutcomeDraft {
  if (!draft.attempted) {
    return { attempted: false, helpfulnessRating: null };
  }
  if (
    rating !== null &&
    (!Number.isInteger(rating) || rating < 1 || rating > 5)
  ) {
    return draft;
  }
  return {
    attempted: true,
    helpfulnessRating: rating,
  };
}

export function mapOutcomeErrorMessage(code: unknown): string {
  if (typeof code === "string" && KNOWN_OUTCOME_ERROR_CODES.has(code)) {
    return t.outcome.errors[code as ChinaFeedbackOutcomeClientErrorCode];
  }
  return t.outcome.errors.UNAVAILABLE;
}

function parseErrorCodeFromPayload(
  payload: unknown,
): ChinaFeedbackOutcomeClientErrorCode | null {
  if (
    typeof payload === "object" &&
    payload !== null &&
    "error" in payload &&
    typeof payload.error === "object" &&
    payload.error !== null &&
    "code" in payload.error &&
    typeof payload.error.code === "string" &&
    KNOWN_OUTCOME_ERROR_CODES.has(payload.error.code)
  ) {
    return payload.error.code as ChinaFeedbackOutcomeClientErrorCode;
  }
  return null;
}

function mapStatusToOutcomeErrorCode(
  status: number,
): ChinaFeedbackOutcomeClientErrorCode {
  if (status === 401) return "UNAUTHENTICATED";
  if (status === 403) return "FORBIDDEN";
  if (status === 400) return "INVALID_REQUEST";
  if (status === 404) return "NOT_FOUND";
  return "UNAVAILABLE";
}

async function fetchAiSessionCsrf(
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<string> {
  const session = await fetchImpl("/api/cn/auth/session", {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    signal,
  });
  if (!session.ok) {
    if (session.status === 401 || session.status === 400) {
      throw new ChinaFeedbackOutcomeClientError("UNAUTHENTICATED");
    }
    if (session.status === 403) {
      throw new ChinaFeedbackOutcomeClientError("FORBIDDEN");
    }
    throw new ChinaFeedbackOutcomeClientError("UNAVAILABLE");
  }
  let access: unknown;
  try {
    access = await session.json();
  } catch {
    throw new ChinaFeedbackOutcomeClientError("UNAVAILABLE");
  }
  if (
    typeof access !== "object" ||
    access === null ||
    !("hasAiAccess" in access) ||
    access.hasAiAccess !== true
  ) {
    throw new ChinaFeedbackOutcomeClientError("FORBIDDEN");
  }
  if (
    !("csrf" in access) ||
    typeof access.csrf !== "string" ||
    access.csrf.length === 0
  ) {
    throw new ChinaFeedbackOutcomeClientError("UNAVAILABLE");
  }
  return access.csrf;
}

async function readOutcomeError(
  response: Response,
): Promise<ChinaFeedbackOutcomeClientError> {
  try {
    const payload = await response.json();
    const parsedCode = parseErrorCodeFromPayload(payload);
    if (parsedCode) {
      return new ChinaFeedbackOutcomeClientError(parsedCode);
    }
  } catch {
    // Fall back to HTTP status mapping when body is not valid JSON.
  }
  return new ChinaFeedbackOutcomeClientError(
    mapStatusToOutcomeErrorCode(response.status),
  );
}

export async function loadSuggestionOutcome(
  entryId: string,
  revision: number,
  options?: { fetchImpl?: typeof fetch; signal?: AbortSignal },
): Promise<SuggestionOutcomeRecord | null> {
  if (!entryId.trim() || !Number.isSafeInteger(revision) || revision < 1) {
    throw new ChinaFeedbackOutcomeClientError("INVALID_REQUEST");
  }
  const fetchImpl = options?.fetchImpl ?? fetch;
  const csrf = await fetchAiSessionCsrf(fetchImpl, options?.signal);
  const query = new URLSearchParams({
    entryId,
    revision: String(revision),
  });
  const response = await fetchImpl(`/api/cn/feedback/outcome?${query}`, {
    method: "GET",
    credentials: "same-origin",
    cache: "no-store",
    signal: options?.signal,
    headers: {
      "x-mindtrace-csrf": csrf,
    },
  });
  if (!response.ok) {
    throw await readOutcomeError(response);
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new ChinaFeedbackOutcomeClientError("UNAVAILABLE");
  }
  const parsed = outcomeListResponseSchema.safeParse(payload);
  if (!parsed.success) {
    throw new ChinaFeedbackOutcomeClientError("UNAVAILABLE");
  }
  return (
    parsed.data.data.outcomes.find(
      (item) =>
        item.entryId === entryId &&
        item.revision === revision &&
        item.suggestionIndex === MAX_SUGGESTION_INDEX,
    ) ?? null
  );
}

export async function saveSuggestionOutcome(
  input: SuggestionOutcomeUpsertInput,
  options?: { fetchImpl?: typeof fetch; signal?: AbortSignal },
): Promise<SuggestionOutcomeRecord> {
  const parsedInput = suggestionOutcomeUpsertInputSchema.safeParse(input);
  if (!parsedInput.success) {
    throw new ChinaFeedbackOutcomeClientError("INVALID_REQUEST");
  }
  const fetchImpl = options?.fetchImpl ?? fetch;
  const csrf = await fetchAiSessionCsrf(fetchImpl, options?.signal);
  const response = await fetchImpl("/api/cn/feedback/outcome", {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    signal: options?.signal,
    headers: {
      "Content-Type": "application/json",
      "x-mindtrace-csrf": csrf,
    },
    body: JSON.stringify(parsedInput.data),
  });
  if (!response.ok) {
    throw await readOutcomeError(response);
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new ChinaFeedbackOutcomeClientError("UNAVAILABLE");
  }
  const parsed = outcomeSingleResponseSchema.safeParse(payload);
  if (!parsed.success) {
    throw new ChinaFeedbackOutcomeClientError("UNAVAILABLE");
  }
  return parsed.data.data.outcome;
}

async function load(
  entryId: string,
  generate: boolean,
  signal?: AbortSignal,
): Promise<FeedbackSnapshot> {
  const session = await fetch("/api/cn/auth/session", {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    signal,
  });
  if (!session.ok) throw new Error("REJECTED");
  const access = await session.json();
  if (!access.hasAiAccess) throw new Error("REJECTED");
  const response = await fetch(
    `/api/cn/feedback/${generate ? "generate" : "read"}`,
    {
      method: "POST",
      credentials: "same-origin",
      signal,
      cache: "no-store",
      headers: {
        "Content-Type": "application/json",
        "x-mindtrace-csrf": access.csrf,
      },
      body: JSON.stringify({ entryId }),
    },
  );
  if (!response.ok) throw new Error("REJECTED");
  const { data } = await response.json();
  if (data.result) data.result = feedbackResultSchema.parse(data.result);
  return data;
}

export interface ChinaSuggestionOutcomeFormProps {
  readonly draft: SuggestionOutcomeDraft;
  readonly loading: boolean;
  readonly saving: boolean;
  readonly statusMessage: string;
  readonly errorMessage: string;
  readonly onAttemptedChange: (attempted: boolean) => void;
  readonly onRatingChange: (rating: number | null) => void;
  readonly onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}

export function ChinaSuggestionOutcomeForm({
  draft,
  loading,
  saving,
  statusMessage,
  errorMessage,
  onAttemptedChange,
  onRatingChange,
  onSubmit,
}: ChinaSuggestionOutcomeFormProps) {
  const disabled = loading || saving;
  return (
    <form
      aria-labelledby="cn-suggestion-outcome-heading"
      aria-busy={disabled}
      onSubmit={onSubmit}
    >
      <h3 id="cn-suggestion-outcome-heading">{t.outcome.title}</h3>
      <p>{t.outcome.hint}</p>
      {loading && <p role="status">{t.outcome.loading}</p>}
      <fieldset disabled={disabled}>
        <legend>{t.outcome.attemptedLegend}</legend>
        <label>
          <input
            type="radio"
            name="cn-suggestion-attempted"
            value="yes"
            checked={draft.attempted}
            onChange={() => onAttemptedChange(true)}
          />
          {t.outcome.attemptedYes}
        </label>
        <label>
          <input
            type="radio"
            name="cn-suggestion-attempted"
            value="no"
            checked={!draft.attempted}
            onChange={() => onAttemptedChange(false)}
          />
          {t.outcome.attemptedNo}
        </label>
      </fieldset>
      <fieldset disabled={disabled || !draft.attempted}>
        <legend>{t.outcome.ratingLegend}</legend>
        <label>
          <input
            type="radio"
            name="cn-suggestion-rating"
            value=""
            checked={draft.helpfulnessRating === null}
            onChange={() => onRatingChange(null)}
          />
          {t.outcome.ratingNone}
        </label>
        {SUGGESTION_RATING_VALUES.map((score) => (
          <label key={score}>
            <input
              type="radio"
              name="cn-suggestion-rating"
              value={String(score)}
              checked={draft.helpfulnessRating === score}
              onChange={() => onRatingChange(score)}
            />
            {t.outcome.ratingOptions[score]}
          </label>
        ))}
      </fieldset>
      {!draft.attempted && <p>{t.outcome.ratingDisabledHint}</p>}
      {statusMessage && <p role="status">{statusMessage}</p>}
      {errorMessage && <p role="alert">{errorMessage}</p>}
      <button type="submit" disabled={disabled}>
        {saving ? t.outcome.saving : t.outcome.save}
      </button>
    </form>
  );
}

function ChinaSuggestionOutcomeSection({
  entryId,
  revision,
}: {
  entryId: string;
  revision: number;
}) {
  const [draft, setDraft] = useState<SuggestionOutcomeDraft>(() =>
    createInitialOutcomeDraft(null),
  );
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const [errorMessage, setErrorMessage] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    void loadSuggestionOutcome(entryId, revision, {
      signal: controller.signal,
    })
      .then((record) => {
        if (controller.signal.aborted) return;
        setDraft(createInitialOutcomeDraft(record));
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setErrorMessage(t.outcome.loadError);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [entryId, revision]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || loading) return;
    setSaving(true);
    setErrorMessage("");
    setStatusMessage("");
    try {
      const saved = await saveSuggestionOutcome({
        entryId,
        revision,
        suggestionIndex: MAX_SUGGESTION_INDEX,
        attempted: draft.attempted,
        helpfulnessRating: draft.attempted ? draft.helpfulnessRating : null,
      });
      setDraft(createInitialOutcomeDraft(saved));
      setStatusMessage(t.outcome.saved);
    } catch (error) {
      const code =
        error instanceof ChinaFeedbackOutcomeClientError
          ? error.code
          : "UNAVAILABLE";
      setErrorMessage(mapOutcomeErrorMessage(code));
    } finally {
      setSaving(false);
    }
  }

  return (
    <ChinaSuggestionOutcomeForm
      draft={draft}
      loading={loading}
      saving={saving}
      statusMessage={statusMessage}
      errorMessage={errorMessage}
      onAttemptedChange={(attempted) => {
        setDraft((current) => updateOutcomeAttempted(current, attempted));
        setStatusMessage("");
        setErrorMessage("");
      }}
      onRatingChange={(rating) => {
        setDraft((current) => updateOutcomeRating(current, rating));
        setStatusMessage("");
        setErrorMessage("");
      }}
      onSubmit={(event) => void handleSubmit(event)}
    />
  );
}

export function ChinaFeedbackResultView({
  entryId,
  revision,
  result,
}: {
  entryId: string;
  revision?: number;
  result: FeedbackResult;
}) {
  const showOutcome = canCollectSuggestionOutcome(result, revision);
  return (
    <>
      <p style={{ whiteSpace: "pre-wrap" }}>{result.reflection}</p>
      <ul>
        {result.suggestions.map((value, i) => (
          <li key={i}>{value}</li>
        ))}
      </ul>
      <p>{result.disclaimer}</p>
      {showOutcome && revision !== undefined && (
        <ChinaSuggestionOutcomeSection
          key={`${entryId}:${revision}`}
          entryId={entryId}
          revision={revision}
        />
      )}
    </>
  );
}

export function ChinaFeedback({
  entryId,
  revision,
}: {
  entryId: string;
  revision?: number;
}) {
  const [state, setState] = useState<FeedbackSnapshot>(),
    [error, setError] = useState(false),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void load(entryId, false, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setState(value);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(true);
      });
    return () => controller.abort();
  }, [entryId]);
  return (
    <section>
      <h2>{t.title}</h2>
      <p>{t.notice}</p>
      {error ? (
        <p role="alert">{t.unavailable}</p>
      ) : !state ? (
        <p role="status">{t.loading}</p>
      ) : state.result ? (
        <ChinaFeedbackResultView
          entryId={entryId}
          revision={revision}
          result={state.result}
        />
      ) : (
        <p>
          {state.state === "absent"
            ? t.empty
            : state.state === "failed"
              ? t.failed
              : t.pending}
        </p>
      )}
      {state?.state === "absent" && !error && (
        <button
          disabled={busy}
          onClick={async () => {
            if (busy) return;
            setBusy(true);
            try {
              setState(await load(entryId, true));
            } catch {
              setError(true);
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? t.generating : t.generate}
        </button>
      )}
    </section>
  );
}
