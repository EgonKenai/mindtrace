"use client";

import {
  ChevronDown,
  History,
  LoaderCircle,
  Plus,
  RefreshCw,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

import { EntryList } from "@/features/journal/components/entry-list";
import { truncateJournalNote } from "@/features/journal/display";
import {
  appendJournalEntries,
  getEntryListViewState,
} from "@/features/journal/form-state";
import {
  JournalApiError,
  listJournalEntriesRequest,
} from "@/features/journal/journal-api";
import type { JournalEntry } from "@/features/journal/model";
import type { AppLocale } from "@/i18n/config";
import { useCurrentLocale, useMessages } from "@/i18n/use-messages";

export interface GlobalCalendarMonth {
  readonly year: number;
  readonly month: number; // 0-indexed (0 = Jan, 11 = Dec)
}

export interface GlobalCalendarCell {
  readonly dateKey: string;
  readonly day: number;
  readonly entries: readonly JournalEntry[];
}

export function shiftGlobalCalendarMonth(
  current: GlobalCalendarMonth,
  delta: number,
): GlobalCalendarMonth {
  const shifted = new Date(Date.UTC(current.year, current.month + delta, 1));
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth(),
  };
}

export function parseLocalDateToMonth(
  localDate: string,
): GlobalCalendarMonth | null {
  const match = /^(\d{4})-(\d{2})-\d{2}$/.exec(localDate);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  if (!Number.isInteger(year) || month < 0 || month > 11) return null;
  return { year, month };
}

export function formatGlobalCalendarMonthTitle(
  year: number,
  month: number,
  locale: AppLocale,
): string {
  if (locale === "zh-CN") {
    return `${year} 年 ${month + 1} 月`;
  }
  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, month, 1)));
}

export function buildGlobalCalendarMonthGrid(
  year: number,
  month: number,
  entries: readonly JournalEntry[],
): {
  readonly leadingEmptyCount: number;
  readonly cells: readonly GlobalCalendarCell[];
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
  const cells: GlobalCalendarCell[] = [];
  for (let day = 1; day <= daysInMonth; day += 1) {
    const dateKey = `${year}-${monthStr}-${String(day).padStart(2, "0")}`;
    cells.push({
      dateKey,
      day,
      entries: byDate.get(dateKey) ?? [],
    });
  }
  return { leadingEmptyCount, cells };
}

export function GlobalHistoryCalendar({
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
  const locale = useCurrentLocale();
  const messages = useMessages();
  const calendarCopy = messages.journal.history.calendar;

  const { leadingEmptyCount, cells } = buildGlobalCalendarMonthGrid(
    year,
    month,
    entries,
  );
  const selectedCell =
    selectedDate !== null
      ? (cells.find((cell) => cell.dateKey === selectedDate) ?? null)
      : null;

  return (
    <section className="global-calendar" aria-label={calendarCopy.heading}>
      <div className="global-calendar-header">
        <button
          type="button"
          className="secondary-button global-calendar-nav-btn"
          onClick={onPrevMonth}
        >
          {calendarCopy.prevMonth}
        </button>
        <h2 className="global-calendar-title">
          {formatGlobalCalendarMonthTitle(year, month, locale)}
        </h2>
        <button
          type="button"
          className="secondary-button global-calendar-nav-btn"
          onClick={onNextMonth}
        >
          {calendarCopy.nextMonth}
        </button>
      </div>

      <div className="global-calendar-weekdays" aria-hidden="true">
        {calendarCopy.weekdays.map((dayLabel) => (
          <span key={dayLabel}>{dayLabel}</span>
        ))}
      </div>

      <div className="global-calendar-grid">
        {Array.from({ length: leadingEmptyCount }, (_, index) => (
          <div
            key={`empty-${index}`}
            className="global-cal-spacer"
            aria-hidden="true"
          />
        ))}
        {cells.map((cell) => {
          const count = cell.entries.length;
          if (count > 0) {
            const isSelected = selectedDate === cell.dateKey;
            return (
              <button
                key={cell.dateKey}
                type="button"
                className={`global-cal-day global-cal-day-has${isSelected ? " global-cal-day-selected" : ""}`}
                aria-pressed={isSelected}
                aria-label={`${cell.dateKey} ${calendarCopy.hasEntry} ${calendarCopy.entriesCount(count)}`}
                onClick={() => onSelectDate(cell.dateKey)}
              >
                <span className="global-cal-day-num">{cell.day}</span>
                <span
                  className="global-cal-dot global-cal-dot-has"
                  aria-hidden="true"
                />
              </button>
            );
          }

          return (
            <div
              key={cell.dateKey}
              className="global-cal-day global-cal-day-empty"
              aria-label={`${cell.dateKey} ${calendarCopy.noEntry}`}
            >
              <span className="global-cal-day-num">{cell.day}</span>
              <span
                className="global-cal-dot global-cal-dot-empty"
                aria-hidden="true"
              />
            </div>
          );
        })}
      </div>

      <div className="global-calendar-legend">
        <span>
          <span
            className="global-cal-dot global-cal-dot-has"
            aria-hidden="true"
          />
          {calendarCopy.hasEntry}
        </span>
        <span>
          <span
            className="global-cal-dot global-cal-dot-empty"
            aria-hidden="true"
          />
          {calendarCopy.noEntry}
        </span>
      </div>

      {selectedCell && selectedCell.entries.length > 0 && (
        <section
          className="global-calendar-day-entries"
          aria-labelledby="global-calendar-selected-heading"
          aria-live="polite"
        >
          <h3 id="global-calendar-selected-heading">
            {selectedCell.dateKey} · {calendarCopy.selectedDayHeading}
            {selectedCell.entries.length > 1
              ? ` (${calendarCopy.entriesCount(selectedCell.entries.length)})`
              : ""}
          </h3>
          <ul className="global-calendar-entry-list">
            {selectedCell.entries.map((item) => {
              const trimmedNote = item.note.trim();
              const preview =
                trimmedNote.length > 0
                  ? truncateJournalNote(trimmedNote, 120)
                  : null;
              return (
                <li key={item.id} className="global-calendar-entry-item">
                  <div className="global-calendar-entry-meta">
                    <span>
                      {messages.journal.form.moodLabel} {item.mood}/10
                    </span>
                    <span>
                      {messages.journal.form.stressLabel} {item.stress}/10
                    </span>
                    <span>
                      {messages.journal.form.energyLabel} {item.energy}/10
                    </span>
                    <span>
                      {messages.journal.form.sleepHoursLabel} {item.sleepHours}
                      {messages.trends.units.hours}
                    </span>
                  </div>
                  <p className="global-calendar-entry-preview">
                    {preview ?? messages.journal.history.noteEmpty}
                  </p>
                  <Link
                    className="global-calendar-entry-link"
                    href={`/${locale}/entries/${item.id}`}
                  >
                    {calendarCopy.viewDetail}
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </section>
  );
}

function getCurrentUtcMonth(): GlobalCalendarMonth {
  const now = new Date();
  return {
    year: now.getUTCFullYear(),
    month: now.getUTCMonth(),
  };
}

export function JournalHistory() {
  const router = useRouter();
  const locale = useCurrentLocale();
  const zhCN = useMessages();
  const [entries, setEntries] = useState<JournalEntry[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [initialError, setInitialError] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState(false);
  const [calendarMonth, setCalendarMonth] =
    useState<GlobalCalendarMonth>(getCurrentUtcMonth);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);

  const syncInitialCalendarSelection = useCallback(
    (loadedEntries: readonly JournalEntry[]) => {
      if (loadedEntries.length === 0) return;
      const latestDate = loadedEntries[0].localDate;
      const parsedMonth = parseLocalDateToMonth(latestDate);
      if (parsedMonth) {
        setCalendarMonth(parsedMonth);
      }
      setSelectedDate(latestDate);
    },
    [],
  );

  const redirectForAccessError = useCallback(
    (requestError: JournalApiError): boolean => {
      if (requestError.code === "UNAUTHENTICATED") {
        router.replace(`/${locale}/login`);
        router.refresh();
        return true;
      }

      if (requestError.code === "CONSENT_REQUIRED") {
        router.replace(`/${locale}/onboarding/consent`);
        router.refresh();
        return true;
      }

      return false;
    },
    [locale, router],
  );

  const loadFirstPage = useCallback(
    async (signal?: AbortSignal) => {
      await Promise.resolve();
      setLoading(true);
      setInitialError(false);

      try {
        const result = await listJournalEntriesRequest(undefined, signal);
        setEntries(result.entries);
        setNextCursor(result.nextCursor);
        syncInitialCalendarSelection(result.entries);
      } catch (requestError) {
        if (signal?.aborted) {
          return;
        }

        if (
          requestError instanceof JournalApiError &&
          redirectForAccessError(requestError)
        ) {
          return;
        }

        setInitialError(true);
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [redirectForAccessError, syncInitialCalendarSelection],
  );

  useEffect(() => {
    const controller = new AbortController();

    void listJournalEntriesRequest(undefined, controller.signal)
      .then((result) => {
        setEntries(result.entries);
        setNextCursor(result.nextCursor);
        syncInitialCalendarSelection(result.entries);
      })
      .catch((requestError: unknown) => {
        if (controller.signal.aborted) {
          return;
        }

        if (
          requestError instanceof JournalApiError &&
          redirectForAccessError(requestError)
        ) {
          return;
        }

        setInitialError(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });

    return () => controller.abort();
  }, [redirectForAccessError, syncInitialCalendarSelection]);

  async function loadMore() {
    if (!nextCursor || loadingMore) {
      return;
    }

    setLoadingMore(true);
    setLoadMoreError(false);

    try {
      const result = await listJournalEntriesRequest(nextCursor);
      setEntries((currentEntries) =>
        appendJournalEntries(currentEntries, result.entries),
      );
      setNextCursor(result.nextCursor);
    } catch (requestError) {
      if (
        requestError instanceof JournalApiError &&
        redirectForAccessError(requestError)
      ) {
        return;
      }

      setLoadMoreError(true);
    } finally {
      setLoadingMore(false);
    }
  }

  const viewState = getEntryListViewState({
    entryCount: entries.length,
    error: initialError,
    loading,
  });

  if (viewState === "loading") {
    return (
      <div className="journal-status" role="status">
        <LoaderCircle aria-hidden="true" className="button-spinner" size={22} />
        <p>{zhCN.journal.history.loading}</p>
      </div>
    );
  }

  if (viewState === "error") {
    return (
      <section className="journal-empty-state" role="alert">
        <RefreshCw aria-hidden="true" size={28} />
        <h2>{zhCN.journal.history.errorTitle}</h2>
        <p>{zhCN.journal.errors.loadFailed}</p>
        <button
          className="secondary-button"
          onClick={() => void loadFirstPage()}
          type="button"
        >
          <RefreshCw aria-hidden="true" size={18} />
          {zhCN.common.retryAction}
        </button>
      </section>
    );
  }

  if (viewState === "empty") {
    return (
      <section className="journal-empty-state">
        <History aria-hidden="true" size={30} />
        <h2>{zhCN.journal.history.emptyTitle}</h2>
        <p>{zhCN.journal.history.emptyBody}</p>
        <Link className="primary-button button-link" href={`/${locale}/today`}>
          <Plus aria-hidden="true" size={18} />
          {zhCN.journal.actions.submit}
        </Link>
      </section>
    );
  }

  return (
    <div className="global-history-stack">
      <GlobalHistoryCalendar
        year={calendarMonth.year}
        month={calendarMonth.month}
        entries={entries}
        selectedDate={selectedDate}
        onPrevMonth={() =>
          setCalendarMonth((current) => shiftGlobalCalendarMonth(current, -1))
        }
        onNextMonth={() =>
          setCalendarMonth((current) => shiftGlobalCalendarMonth(current, 1))
        }
        onSelectDate={setSelectedDate}
      />
      <EntryList entries={entries} />
      <div className="pagination-actions">
        {loadMoreError && (
          <p className="form-error" role="alert">
            {zhCN.journal.errors.loadFailed}
          </p>
        )}
        {nextCursor ? (
          <button
            className="secondary-button"
            disabled={loadingMore}
            onClick={() => void loadMore()}
            type="button"
          >
            {loadingMore ? (
              <LoaderCircle
                aria-hidden="true"
                className="button-spinner"
                size={18}
              />
            ) : (
              <ChevronDown aria-hidden="true" size={18} />
            )}
            {loadingMore
              ? zhCN.journal.actions.loadingMore
              : zhCN.journal.actions.loadMore}
          </button>
        ) : (
          <p className="pagination-complete">{zhCN.journal.history.noMore}</p>
        )}
      </div>
    </div>
  );
}
