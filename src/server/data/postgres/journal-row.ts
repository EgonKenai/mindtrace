import "server-only";
import {
  journalRecordSchema,
  type JournalRecord,
  type JournalSummaryRecord,
  type JournalTrendRecord,
} from "../contracts/journal";
import type { UserScope } from "../contracts/shared";
import type { DatabaseRow } from "./connection";
import { PostgresError } from "./errors";
import { parseRepositoryData } from "./repository-data";
import { instantFromColumns } from "./time";

export const journalMetricColumns = `app_user_id,local_date::text AS local_date,
 mood::text AS mood,stress::text AS stress,energy::text AS energy,
 sleep_hours::text AS sleep_hours,sleep_quality::text AS sleep_quality`;
export const journalColumns = `${journalMetricColumns},entry_id,event_tags,note,time_zone,
 occurred_at_seconds::text AS occurred_at_seconds,occurred_at_nanoseconds::integer AS occurred_at_nanoseconds,
 created_at_seconds::text AS created_at_seconds,created_at_nanoseconds::integer AS created_at_nanoseconds,
 updated_at_seconds::text AS updated_at_seconds,updated_at_nanoseconds::integer AS updated_at_nanoseconds,
 revision::text AS revision`;

function normalizedDecimal(value: string): string {
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(value);
  if (!match) throw new PostgresError("invalid_data");
  let digits = (match[2] + (match[3] ?? "")).replace(/^0+/, "");
  if (!digits) return "0";
  let exponent = Number(match[4] ?? 0) - (match[3]?.length ?? 0);
  if (!Number.isSafeInteger(exponent)) throw new PostgresError("invalid_data");
  const trailing = /0+$/.exec(digits)?.[0].length ?? 0;
  digits = digits.slice(0, digits.length - trailing);
  exponent += trailing;
  return `${match[1]}${digits}e${exponent}`;
}

function numeric(value: unknown): number {
  if (typeof value !== "string" || value.length > 400)
    throw new PostgresError("invalid_data");
  const parsed = Number(value);
  if (
    !Number.isFinite(parsed) ||
    normalizedDecimal(value) !== normalizedDecimal(String(parsed))
  )
    throw new PostgresError("invalid_data");
  return parsed;
}

const trendSchema = journalRecordSchema.pick({
  localDate: true,
  mood: true,
  stress: true,
  energy: true,
  sleepHours: true,
  sleepQuality: true,
});
const summarySchema = trendSchema.extend({
  eventTags: journalRecordSchema.shape.eventTags,
});

export function assertJournalOwner(row: DatabaseRow, scope: UserScope): void {
  if (row.app_user_id !== scope.appUserId)
    throw new PostgresError("permission");
}

function metrics(row: DatabaseRow) {
  return {
    localDate: row.local_date,
    mood: numeric(row.mood),
    stress: numeric(row.stress),
    energy: numeric(row.energy),
    sleepHours: numeric(row.sleep_hours),
    sleepQuality: numeric(row.sleep_quality),
  };
}

export function mapJournalRow(
  row: DatabaseRow,
  scope: UserScope,
): JournalRecord {
  assertJournalOwner(row, scope);
  if (
    typeof row.revision !== "string" ||
    !/^[1-9]\d*$/.test(row.revision) ||
    !Number.isSafeInteger(Number(row.revision))
  )
    throw new PostgresError("invalid_data");
  return parseRepositoryData(journalRecordSchema, {
    ...metrics(row),
    id: row.entry_id,
    eventTags: row.event_tags,
    note: row.note,
    timeZone: row.time_zone,
    occurredAt: instantFromColumns(
      row.occurred_at_seconds,
      row.occurred_at_nanoseconds,
    ),
    createdAt: instantFromColumns(
      row.created_at_seconds,
      row.created_at_nanoseconds,
    ),
    updatedAt: instantFromColumns(
      row.updated_at_seconds,
      row.updated_at_nanoseconds,
    ),
    revision: Number(row.revision),
  });
}

export function mapJournalTrendRow(
  row: DatabaseRow,
  scope: UserScope,
): JournalTrendRecord {
  assertJournalOwner(row, scope);
  return parseRepositoryData(trendSchema, metrics(row));
}
export function mapJournalSummaryRow(
  row: DatabaseRow,
  scope: UserScope,
): JournalSummaryRecord {
  assertJournalOwner(row, scope);
  return parseRepositoryData(summarySchema, {
    ...metrics(row),
    eventTags: row.event_tags,
  });
}
