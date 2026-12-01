"use client";
import Link from "next/link";
import { ChinaFeedback } from "./feedback";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
} from "react";
import { useRouter } from "next/navigation";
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

export type ChinaScoreMetric = "mood" | "stress" | "energy" | "sleepQuality";

export function clampChinaScore(rawValue: string): number {
  const parsed = Number(rawValue);
  if (!Number.isFinite(parsed)) return 5;
  return Math.min(10, Math.max(1, Math.round(parsed)));
}

export function getChinaScoreLevelLabel(
  metric: ChinaScoreMetric,
  rawValue: string | number,
): string {
  const score =
    typeof rawValue === "number"
      ? Math.min(10, Math.max(1, Math.round(rawValue)))
      : clampChinaScore(rawValue);
  const levels = t.scoreLevels[metric];
  if (score <= 3) return levels.low;
  if (score <= 6) return levels.mid;
  return levels.high;
}

export function ChinaScoreSlider({
  id,
  name,
  label,
  value,
  onChange,
}: {
  readonly id: string;
  readonly name: ChinaScoreMetric;
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
}) {
  const score = clampChinaScore(value);
  const levelLabel = getChinaScoreLevelLabel(name, score);
  const progressPercent = `${((score - 1) / 9) * 100}%`;

  return (
    <div className="journal-field cn-score-slider-field">
      <label className="journal-field-label" htmlFor={id}>
        {label}
      </label>
      <div className="cn-score-slider-row">
        <input
          className="cn-score-range"
          id={id}
          name={name}
          type="range"
          min={1}
          max={10}
          step={1}
          value={score}
          aria-valuetext={`${score} ${t.scoreUnit}，${levelLabel}`}
          onChange={(event) => onChange(event.target.value)}
          style={
            {
              "--cn-slider-percent": progressPercent,
            } as CSSProperties
          }
        />
        <output className="cn-score-readout" htmlFor={id}>
          <strong className="cn-score-number">{score}</strong>
          <span className="cn-score-status">{levelLabel}</span>
        </output>
      </div>
    </div>
  );
}

export interface ChinaCalendarMonth {
  readonly year: number;
  readonly month: number; // 0-indexed (0 = Jan, 11 = Dec)
}

export type ChinaCalendarMoodTone = "low" | "mid" | "high" | "empty";

export interface ChinaCalendarCell {
  readonly dateKey: string;
  readonly day: number;
  readonly entries: readonly JournalEntry[];
  readonly moodTone: ChinaCalendarMoodTone;
}

export function getChinaCalendarMoodTone(
  entries: readonly JournalEntry[],
): ChinaCalendarMoodTone {
  if (entries.length === 0) return "empty";
  const avg =
    entries.reduce((sum, item) => sum + item.mood, 0) / entries.length;
  const rounded = Math.round(avg);
  if (rounded <= 3) return "low";
  if (rounded <= 6) return "mid";
  return "high";
}

function getCalendarMoodToneLabel(tone: ChinaCalendarMoodTone): string {
  if (tone === "low") return t.calendar.moodLow;
  if (tone === "mid") return t.calendar.moodMid;
  if (tone === "high") return t.calendar.moodHigh;
  return t.calendar.noEntry;
}

export function shiftCalendarMonth(
  current: ChinaCalendarMonth,
  delta: number,
): ChinaCalendarMonth {
  const shifted = new Date(Date.UTC(current.year, current.month + delta, 1));
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth(),
  };
}

export function buildChinaCalendarMonthGrid(
  year: number,
  month: number,
  entries: readonly JournalEntry[],
): {
  readonly leadingEmptyCount: number;
  readonly cells: readonly ChinaCalendarCell[];
} {
  const byDate = new Map<string, JournalEntry[]>();
  for (const item of entries) {
    const bucket = byDate.get(item.localDate);
    if (bucket) bucket.push(item);
    else byDate.set(item.localDate, [item]);
  }
  const firstDayUtc = new Date(Date.UTC(year, month, 1));
  // Convert Sunday=0..Saturday=6 into Monday=0..Sunday=6.
  const leadingEmptyCount = (firstDayUtc.getUTCDay() + 6) % 7;
  const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const monthStr = String(month + 1).padStart(2, "0");
  const cells: ChinaCalendarCell[] = [];
  for (let day = 1; day <= daysInMonth; day += 1) {
    const dateKey = `${year}-${monthStr}-${String(day).padStart(2, "0")}`;
    const dayEntries = byDate.get(dateKey) ?? [];
    cells.push({
      dateKey,
      day,
      entries: dayEntries,
      moodTone: getChinaCalendarMoodTone(dayEntries),
    });
  }
  return { leadingEmptyCount, cells };
}

export function ChinaHistoryCalendar({
  year,
  month,
  entries,
  selectedDate,
  onPrevMonth,
  onNextMonth,
  onSelectDate,
}: {
  readonly year: number;
  readonly month: number;
  readonly entries: readonly JournalEntry[];
  readonly selectedDate: string | null;
  readonly onPrevMonth: () => void;
  readonly onNextMonth: () => void;
  readonly onSelectDate: (dateKey: string) => void;
}) {
  const { leadingEmptyCount, cells } = buildChinaCalendarMonthGrid(
    year,
    month,
    entries,
  );
  const selectedCell =
    selectedDate !== null
      ? (cells.find((cell) => cell.dateKey === selectedDate) ?? null)
      : null;

  return (
    <div className="cn-calendar">
      <div className="cn-calendar-header">
        <button
          type="button"
          className="secondary-button"
          onClick={onPrevMonth}
        >
          {t.calendar.prevMonth}
        </button>
        <h2 className="cn-calendar-title">
          {year} 年 {month + 1} 月
        </h2>
        <button
          type="button"
          className="secondary-button"
          onClick={onNextMonth}
        >
          {t.calendar.nextMonth}
        </button>
      </div>

      <div className="cn-calendar-weekdays" aria-hidden="true">
        {t.calendar.weekdays.map((dayLabel) => (
          <span key={dayLabel}>{dayLabel}</span>
        ))}
      </div>

      <div className="cn-calendar-grid">
        {Array.from({ length: leadingEmptyCount }, (_, index) => (
          <div
            key={`empty-${index}`}
            className="cn-cal-spacer"
            aria-hidden="true"
          />
        ))}
        {cells.map((cell) => {
          const count = cell.entries.length;
          if (count > 0) {
            const isSelected = selectedDate === cell.dateKey;
            const toneLabel = getCalendarMoodToneLabel(cell.moodTone);
            return (
              <button
                key={cell.dateKey}
                type="button"
                className={`cn-cal-day cn-cal-day-has cn-cal-mood-${cell.moodTone}${isSelected ? " cn-cal-day-selected" : ""}`}
                aria-pressed={isSelected}
                aria-label={`${cell.dateKey} ${toneLabel} ${count} ${t.calendar.entriesCountSuffix}`}
                onClick={() => onSelectDate(cell.dateKey)}
              >
                <span className="cn-cal-day-num">{cell.day}</span>
              </button>
            );
          }
          return (
            <div
              key={cell.dateKey}
              className="cn-cal-day cn-cal-day-empty"
              aria-label={`${cell.dateKey} ${t.calendar.noEntry}`}
            >
              <span className="cn-cal-day-num">{cell.day}</span>
            </div>
          );
        })}
      </div>

      <div className="cn-calendar-legend">
        <span>
          <span
            className="cn-cal-swatch cn-cal-swatch-low"
            aria-hidden="true"
          />
          {t.calendar.moodLow}
        </span>
        <span>
          <span
            className="cn-cal-swatch cn-cal-swatch-mid"
            aria-hidden="true"
          />
          {t.calendar.moodMid}
        </span>
        <span>
          <span
            className="cn-cal-swatch cn-cal-swatch-high"
            aria-hidden="true"
          />
          {t.calendar.moodHigh}
        </span>
        <span>
          <span
            className="cn-cal-swatch cn-cal-swatch-empty"
            aria-hidden="true"
          />
          {t.calendar.noEntry}
        </span>
      </div>

      {selectedCell && selectedCell.entries.length > 0 && (
        <section
          className="cn-calendar-day-entries"
          aria-labelledby="cn-calendar-selected-heading"
          aria-live="polite"
        >
          <h3 id="cn-calendar-selected-heading">
            {selectedCell.dateKey} · {t.calendar.selectedDayHeading}
            {selectedCell.entries.length > 1
              ? `（${selectedCell.entries.length} ${t.calendar.entriesCountSuffix}）`
              : ""}
          </h3>
          <div className="cn-calendar-summary-list">
            {selectedCell.entries.map((item) => {
              const entryTone = getChinaCalendarMoodTone([item]);
              const timeLabel = new Intl.DateTimeFormat("zh-CN", {
                timeStyle: "short",
                timeZone: item.timeZone,
              }).format(new Date(item.occurredAt));
              return (
                <article key={item.id} className="cn-calendar-summary-card">
                  <div className="cn-summary-card-head">
                    <span className="cn-summary-card-date">
                      {item.localDate} · {timeLabel}
                    </span>
                    <span
                      className={`cn-summary-mood-badge cn-cal-mood-${entryTone}`}
                    >
                      {messages.form.moodLabel} {item.mood}
                    </span>
                  </div>
                  <div className="cn-summary-scores">
                    <span className="cn-summary-score-chip">
                      {messages.form.moodLabel} {item.mood}
                    </span>
                    <span className="cn-summary-score-chip">
                      {messages.form.stressLabel} {item.stress}
                    </span>
                    <span className="cn-summary-score-chip">
                      {messages.form.energyLabel} {item.energy}
                    </span>
                    <span className="cn-summary-score-chip">
                      {t.calendar.sleepSummaryLabel} {item.sleepHours}h ·{" "}
                      {item.sleepQuality}
                      {t.scoreUnit}
                    </span>
                  </div>
                  {item.eventTags.length > 0 && (
                    <div className="cn-summary-tags">
                      {item.eventTags.map((tag) => (
                        <span key={tag} className="cn-summary-tag">
                          {messages.eventTags[tag]}
                        </span>
                      ))}
                    </div>
                  )}
                  {item.note.trim() && (
                    <p className="cn-summary-note">{item.note}</p>
                  )}
                  <div className="cn-summary-actions">
                    <Link
                      href={`/cn/auth/entries/${item.id}`}
                      className="cn-summary-detail-link"
                    >
                      {t.calendar.viewFullEntry}
                    </Link>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}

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
  const [calendarMonth, setCalendarMonth] = useState<ChinaCalendarMonth>(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  });
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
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
              limit: 50,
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
        : api<JournalEntryList>("list", { limit: 50 }, controller.signal);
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
          <ChinaHistoryCalendar
            year={calendarMonth.year}
            month={calendarMonth.month}
            entries={entries}
            selectedDate={selectedDate}
            onPrevMonth={() => {
              setSelectedDate(null);
              setCalendarMonth((current) => shiftCalendarMonth(current, -1));
            }}
            onNextMonth={() => {
              setSelectedDate(null);
              setCalendarMonth((current) => shiftCalendarMonth(current, 1));
            }}
            onSelectDate={(dateKey) =>
              setSelectedDate((current) =>
                current === dateKey ? null : dateKey,
              )
            }
          />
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
                  <ChinaScoreSlider
                    key={key}
                    id={`cn-${key}`}
                    name={key}
                    label={messages.form[`${key}Label`]}
                    value={values[key]}
                    onChange={(v) => field(key, v)}
                  />
                ),
              )}
            </div>
            <div className="journal-field cn-sleep-field">
              <label className="journal-field-label" htmlFor="cn-sleepHours">
                {t.sleep}
              </label>
              <input
                id="cn-sleepHours"
                type="number"
                name="sleepHours"
                aria-describedby="cn-sleepHours-hint"
                min={0}
                max={24}
                step="any"
                value={values.sleepHours}
                onChange={(e) => field("sleepHours", e.target.value)}
              />
              <div
                className="cn-sleep-presets"
                role="group"
                aria-label={t.sleepPresetsLabel}
              >
                {t.sleepPresets.map((preset) => {
                  const isActive =
                    values.sleepHours.trim() !== "" &&
                    Number(values.sleepHours) === Number(preset);
                  return (
                    <button
                      key={preset}
                      type="button"
                      className="cn-sleep-preset-btn"
                      aria-pressed={isActive}
                      onClick={() => field("sleepHours", preset)}
                    >
                      {preset}h
                    </button>
                  );
                })}
              </div>
              <small className="field-hint" id="cn-sleepHours-hint">
                {t.sleepHint}
              </small>
            </div>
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
