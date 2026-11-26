"use client";
import Link from "next/link";
import { ChinaFeedback } from "./feedback";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { useRouter } from "next/navigation";
import { ScoreField } from "@/features/journal/components/score-field";
import {
  createDefaultJournalFormValues,
  journalEntryToFormValues,
  toggleJournalEventTag,
  countUnicodeCharacters,
  type JournalEntryFormValues,
} from "@/features/journal/form-state";
import {
  JOURNAL_EVENT_TAG_IDS,
  JOURNAL_NOTE_MAX_CHARACTERS,
  type JournalEntry,
  type JournalEntryList,
} from "@/features/journal/model";
import { getMessages } from "@/i18n/messages";
import { cnJournal as t } from "@/i18n/messages/cn-journal";
import { chinaJournalFormInput } from "./form";

const messages = getMessages("zh-CN").journal;
export function ChinaJournalPanel({
  mode,
  entryId,
}: {
  mode: "today" | "history" | "detail";
  entryId?: string;
}) {
  const router = useRouter();
  const [entries, setEntries] = useState<JournalEntry[]>([]),
    [entry, setEntry] = useState<JournalEntry>();
  const [cursor, setCursor] = useState<string | null>(null),
    [loading, setLoading] = useState(mode !== "today");
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [message, setMessage] = useState(""),
    [editing, setEditing] = useState(false),
    [confirm, setConfirm] = useState(false);
  const [values, setValues] = useState(createDefaultJournalFormValues);
  const lock = useRef(false),
    dialog = useRef<HTMLDialogElement>(null);
  const api = useCallback(
    async <T,>(
      action: string,
      body: unknown,
      signal?: AbortSignal,
    ): Promise<T> => {
      const session = await fetch("/api/cn/auth/session", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        signal,
      });
      if (!session.ok) {
        router.replace("/cn/auth/login");
        throw new Error("SESSION");
      }
      const state = await session.json();
      if (!state.hasProductAccess) {
        router.replace("/cn/auth/onboarding");
        throw new Error("CONSENT");
      }
      const result = await fetch(`/api/cn/journal/${action}`, {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        signal,
        headers: {
          "Content-Type": "application/json",
          "x-mindtrace-csrf": state.csrf,
        },
        body: JSON.stringify(body),
      });
      if (result.status === 401) router.replace("/cn/auth/login");
      if (result.status === 403) router.replace("/cn/auth/onboarding");
      if (!result.ok)
        throw new Error(
          result.status === 404
            ? t.missing
            : result.status === 400
              ? t.invalid
              : t.error,
        );
      const data = (await result.json()).data;
      return (
        ["create", "get", "update"].includes(action) ? data.entry : data
      ) as T;
    },
    [router],
  );
  const load = useCallback(
    async (next?: string, signal?: AbortSignal) => {
      if (signal?.aborted) return;
      setLoading(true);
      setError("");
      try {
        if (mode === "detail")
          setEntry(await api<JournalEntry>("get", { entryId }, signal));
        else {
          const result = await api<JournalEntryList>(
            "list",
            {
              limit: 10,
              ...(next ? { cursor: next } : {}),
            },
            signal,
          );
          if (signal?.aborted) return;
          setEntries((current) =>
            next
              ? [
                  ...current,
                  ...result.entries.filter(
                    (e) => !current.some((old) => old.id === e.id),
                  ),
                ]
              : result.entries,
          );
          setCursor(result.nextCursor);
        }
      } catch (e) {
        if (signal?.aborted) return;
        setError(
          e instanceof Error && [t.missing, t.invalid].includes(e.message)
            ? e.message
            : t.error,
        );
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [api, mode, entryId],
  );
  useEffect(() => {
    if (mode === "today") return;
    const controller = new AbortController();
    const request =
      mode === "detail"
        ? api<JournalEntry>("get", { entryId }, controller.signal)
        : api<JournalEntryList>("list", { limit: 10 }, controller.signal);
    void request
      .then((value) => {
        if (controller.signal.aborted) return;
        if ("entries" in value) {
          setEntries(value.entries);
          setCursor(value.nextCursor);
        } else setEntry(value);
      })
      .catch((e) => {
        if (!controller.signal.aborted)
          setError(
            e instanceof Error && [t.missing, t.invalid].includes(e.message)
              ? e.message
              : t.error,
          );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [mode, entryId, api]);
  useEffect(() => {
    if (confirm) dialog.current?.showModal();
  }, [confirm]);
  function field<K extends keyof JournalEntryFormValues>(
    key: K,
    value: JournalEntryFormValues[K],
  ) {
    setValues((v) => ({ ...v, [key]: value }));
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (lock.current) return;
    const input = chinaJournalFormInput(values, editing ? entry : undefined);
    if (!input.success) {
      setError(t.invalid);
      return;
    }
    lock.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const saved = await api<JournalEntry>(
        editing ? "update" : "create",
        editing ? { entryId, input: input.data } : input.data,
      );
      setEntry(saved);
      setMessage(t.saved);
      setEditing(false);
      if (mode === "today") router.push(`/cn/auth/entries/${saved.id}`);
    } catch (e) {
      setError(
        e instanceof Error && e.message === t.invalid ? t.invalid : t.error,
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function remove() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await api("delete", { entryId });
      router.replace("/cn/auth/history");
    } catch {
      setError(t.error);
    } finally {
      lock.current = false;
      setBusy(false);
      dialog.current?.close();
      setConfirm(false);
    }
  }
  const title =
    mode === "today"
      ? t.today
      : mode === "history"
        ? t.history
        : editing
          ? t.edit
          : t.detail;
  return (
    <section className="journal-page" aria-busy={busy || loading}>
      <h1>{title}</h1>
      <p>{t.intro}</p>
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {loading && <p role="status">{t.loading}</p>}
      {error && mode !== "today" && (
        <button
          className="secondary-button"
          disabled={loading || busy}
          onClick={() => void load()}
        >
          {t.retry}
        </button>
      )}
      {mode === "history" && !loading && !error && entries.length === 0 && (
        <p>
          {t.empty} <Link href="/cn/auth/today">{t.today}</Link>
        </p>
      )}
      {mode === "history" && (
        <>
          <ul>
            {entries.map((e) => (
              <li key={e.id}>
                <Link href={`/cn/auth/entries/${e.id}`}>
                  {e.localDate} · {messages.form.moodLabel} {e.mood}
                </Link>
                <p style={{ overflowWrap: "anywhere", whiteSpace: "pre-wrap" }}>
                  {e.note}
                </p>
              </li>
            ))}
          </ul>
          {cursor && (
            <button
              className="secondary-button"
              disabled={loading || busy}
              onClick={() => void load(cursor)}
            >
              {t.more}
            </button>
          )}
        </>
      )}
      {mode === "detail" && entry && !editing && (
        <>
          <dl>
            <dt>{t.occurred}</dt>
            <dd>
              {new Intl.DateTimeFormat("zh-CN", {
                dateStyle: "medium",
                timeStyle: "short",
                timeZone: entry.timeZone,
              }).format(new Date(entry.occurredAt))}
            </dd>
            <dt>{t.day}</dt>
            <dd>{entry.localDate}</dd>
            <dt>{t.zone}</dt>
            <dd>{entry.timeZone}</dd>
            {(["mood", "stress", "energy", "sleepQuality"] as const).map(
              (key) => (
                <div key={key}>
                  <dt>{messages.form[`${key}Label`]}</dt>
                  <dd>{entry[key]}</dd>
                </div>
              ),
            )}
            <dt>{t.sleep}</dt>
            <dd>{entry.sleepHours}</dd>
            <dt>{t.tags}</dt>
            <dd>
              {entry.eventTags.map((tag) => messages.eventTags[tag]).join("、")}
            </dd>
          </dl>
          <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
            {entry.note}
          </p>
          <ChinaFeedback
            key={`${entry.id}:${entry.revision}`}
            entryId={entry.id}
            revision={entry.revision}
          />
          <div className="home-actions">
            <button
              className="primary-button"
              disabled={busy}
              onClick={() => {
                setValues(journalEntryToFormValues(entry));
                setEditing(true);
                setError("");
              }}
            >
              {t.edit}
            </button>
            <button
              className="secondary-button"
              disabled={busy}
              onClick={() => setConfirm(true)}
            >
              {t.remove}
            </button>
          </div>
        </>
      )}
      {(mode === "today" || editing) && (
        <form className="journal-form" noValidate onSubmit={submit}>
          <fieldset
            disabled={busy}
            className="journal-form"
            style={{ minWidth: 0, margin: 0, padding: 0, border: 0 }}
          >
            <div className="score-grid">
              {(["mood", "stress", "energy", "sleepQuality"] as const).map(
                (key) => (
                  <ScoreField
                    key={key}
                    id={`cn-${key}`}
                    name={key}
                    label={messages.form[`${key}Label`]}
                    hint={t.scoreHint}
                    value={values[key]}
                    onChange={(v) => field(key, v)}
                  />
                ),
              )}
            </div>
            <label className="journal-field">
              {t.sleep}
              <input
                type="number"
                name="sleepHours"
                min={0}
                max={24}
                step="any"
                value={values.sleepHours}
                onChange={(e) => field("sleepHours", e.target.value)}
              />
            </label>
            <label className="journal-field">
              {t.date}
              <input
                type="datetime-local"
                name="occurredAt"
                value={values.occurredAt}
                onChange={(e) => field("occurredAt", e.target.value)}
              />
            </label>
            <fieldset className="journal-field">
              <legend>{t.tags}</legend>
              <p>{messages.form.eventTagsHint}</p>
              <div className="tag-selector">
                {JOURNAL_EVENT_TAG_IDS.map((tag) => (
                  <label className="tag-option" key={tag}>
                    <input
                      type="checkbox"
                      checked={values.eventTags.includes(tag)}
                      disabled={
                        !values.eventTags.includes(tag) &&
                        values.eventTags.length >= 5
                      }
                      onChange={() =>
                        field(
                          "eventTags",
                          toggleJournalEventTag(values.eventTags, tag),
                        )
                      }
                    />
                    {messages.eventTags[tag]}
                  </label>
                ))}
              </div>
            </fieldset>
            <label className="journal-field">
              {t.note}
              <textarea
                name="note"
                rows={5}
                value={values.note}
                onChange={(e) => field("note", e.target.value)}
              />
              <small>
                {countUnicodeCharacters(values.note)} /{" "}
                {JOURNAL_NOTE_MAX_CHARACTERS}
              </small>
            </label>
            <div className="home-actions">
              <button className="primary-button" disabled={busy}>
                {busy ? t.busy : editing ? t.saveChanges : t.save}
              </button>
              {editing && (
                <button
                  className="secondary-button"
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setEditing(false);
                    setError("");
                  }}
                >
                  {t.cancel}
                </button>
              )}
            </div>
          </fieldset>
        </form>
      )}
      {confirm && (
        <dialog
          ref={dialog}
          aria-labelledby="cn-delete-title"
          onCancel={(e) => {
            if (busy) e.preventDefault();
            else setConfirm(false);
          }}
        >
          <h2 id="cn-delete-title">{t.deleteTitle}</h2>
          <p>{t.deleteBody}</p>
          <div className="home-actions">
            <button
              disabled={busy}
              onClick={() => {
                dialog.current?.close();
                setConfirm(false);
              }}
            >
              {t.close}
            </button>
            <button disabled={busy} onClick={() => void remove()}>
              {t.confirm}
            </button>
          </div>
        </dialog>
      )}
      <p>{t.safety}</p>
    </section>
  );
}
