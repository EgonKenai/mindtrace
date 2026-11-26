"use client";
import { useEffect, useState } from "react";
import { cnFeedback as t } from "@/i18n/messages/cn-feedback";
import type { FeedbackSnapshot } from "@/server/data/postgres/feedback-repository";
import { feedbackResultSchema } from "@/lib/validation/ai-feedback";
async function load(
  entryId: string,
  generate: boolean,
  signal?: AbortSignal,
): Promise<FeedbackSnapshot> {
  const session = await fetch("/api/cn/auth/session", {
    method: "POST",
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
export function ChinaFeedback({ entryId }: { entryId: string }) {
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
        <>
          <p style={{ whiteSpace: "pre-wrap" }}>{state.result.reflection}</p>
          <ul>
            {state.result.suggestions.map((value, i) => (
              <li key={i}>{value}</li>
            ))}
          </ul>
          <p>{state.result.disclaimer}</p>
        </>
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
