import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  createJournalRecordSchema,
  journalListQuerySchema,
  journalRecordSchema,
  updateJournalRecordSchema,
  type CreateJournalRecord,
  type JournalListQuery,
  type JournalRepository,
  type UpdateJournalRecord,
} from "../contracts/journal";
import {
  localDateSchema,
  userScopeSchema,
  type UserScope,
} from "../contracts/shared";
import { PostgresPool, type DatabaseRow } from "./connection";
import { PostgresError } from "./errors";
import { decodeJournalCursor, encodeJournalCursor } from "./journal-cursor";
import {
  assertJournalOwner,
  journalColumns,
  journalMetricColumns,
  mapJournalRow,
  mapJournalSummaryRow,
  mapJournalTrendRow,
} from "./journal-row";
import { parseRepositoryData } from "./repository-data";
import { instantToColumns } from "./time";
import { createUserTransactions } from "./transaction";

const order = `occurred_at_seconds DESC,occurred_at_nanoseconds DESC,created_at_seconds DESC,created_at_nanoseconds DESC,entry_id COLLATE "C" DESC`;
const dateRangeSchema = z
  .object({ start: localDateSchema, end: localDateSchema })
  .strict()
  .refine((value) => value.start <= value.end);
const fields = [
  ["mood", "mood"],
  ["stress", "stress"],
  ["energy", "energy"],
  ["sleepHours", "sleep_hours"],
  ["sleepQuality", "sleep_quality"],
  ["eventTags", "event_tags"],
  ["note", "note"],
] as const;

function onlyRow(rows: DatabaseRow[], scope: UserScope, id: string) {
  if (rows.length === 0) return null;
  if (rows.length !== 1 || rows[0].entry_id !== id)
    throw new PostgresError("invalid_data");
  return mapJournalRow(rows[0], scope);
}

export class PostgresJournalRepository implements JournalRepository {
  private readonly transactions;
  constructor(pool: PostgresPool) {
    this.transactions = createUserTransactions(pool);
  }

  create(scope: UserScope, input: CreateJournalRecord) {
    const owner = parseRepositoryData(userScopeSchema, scope);
    const parsed = parseRepositoryData(createJournalRecordSchema, input);
    const time = instantToColumns(parsed.occurredAt);
    const id = randomUUID();
    return this.transactions.runActive(owner, async (tx) => {
      const result = await tx.query(
        `INSERT INTO mindtrace.journal_entries(app_user_id,entry_id,mood,stress,energy,sleep_hours,sleep_quality,event_tags,note,occurred_at_seconds,occurred_at_nanoseconds,local_date,time_zone)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING ${journalColumns}`,
        [
          owner.appUserId,
          id,
          parsed.mood,
          parsed.stress,
          parsed.energy,
          parsed.sleepHours,
          parsed.sleepQuality,
          parsed.eventTags,
          parsed.note,
          time.seconds,
          time.nanoseconds,
          parsed.localDate,
          parsed.timeZone,
        ],
      );
      const record = onlyRow(result.rows, owner, id);
      if (!record) throw new PostgresError("transaction");
      return record;
    });
  }

  get(scope: UserScope, entryId: string) {
    const owner = parseRepositoryData(userScopeSchema, scope);
    const id = parseRepositoryData(journalRecordSchema.shape.id, entryId);
    return this.transactions.runActive(owner, async (tx) => {
      const result = await tx.query(
        `SELECT ${journalColumns} FROM mindtrace.journal_entries WHERE app_user_id=$1 AND entry_id=$2`,
        [owner.appUserId, id],
      );
      return onlyRow(result.rows, owner, id);
    });
  }

  list(scope: UserScope, input: JournalListQuery) {
    const owner = parseRepositoryData(userScopeSchema, scope);
    const parsed = parseRepositoryData(journalListQuerySchema, input);
    const cursor = parsed.cursor
      ? decodeJournalCursor(owner, parsed.cursor)
      : null;
    return this.transactions.runActive(owner, async (tx) => {
      const values: unknown[] = [owner.appUserId];
      let boundary = "";
      if (cursor) {
        const occurred = instantToColumns(cursor.occurredAt),
          created = instantToColumns(cursor.createdAt);
        values.push(
          occurred.seconds,
          occurred.nanoseconds,
          created.seconds,
          created.nanoseconds,
          cursor.entryId,
        );
        boundary = `AND (occurred_at_seconds,occurred_at_nanoseconds,created_at_seconds,created_at_nanoseconds,entry_id COLLATE "C") < ($2::bigint,$3::integer,$4::bigint,$5::integer,$6::text COLLATE "C")`;
      }
      values.push(parsed.limit + 1);
      const result = await tx.query(
        `SELECT ${journalColumns} FROM mindtrace.journal_entries WHERE app_user_id=$1 ${boundary} ORDER BY ${order} LIMIT $${values.length}`,
        values,
      );
      if (result.rows.length > parsed.limit + 1)
        throw new PostgresError("invalid_data");
      const records = result.rows.map((row) => mapJournalRow(row, owner));
      const entries = records.slice(0, parsed.limit);
      return {
        entries,
        nextCursor:
          records.length > parsed.limit
            ? encodeJournalCursor(owner, entries[entries.length - 1])
            : null,
      };
    });
  }

  update(scope: UserScope, entryId: string, input: UpdateJournalRecord) {
    const owner = parseRepositoryData(userScopeSchema, scope);
    const id = parseRepositoryData(journalRecordSchema.shape.id, entryId);
    const parsed = parseRepositoryData(updateJournalRecordSchema, input);
    const values: unknown[] = [owner.appUserId, id];
    const assignments: string[] = [];
    const add = (column: string, value: unknown) => {
      values.push(value);
      assignments.push(`${column}=$${values.length}`);
    };
    for (const [key, column] of fields)
      if (parsed[key] !== undefined) add(column, parsed[key]);
    if (parsed.occurredAt) {
      const instant = instantToColumns(parsed.occurredAt);
      add("occurred_at_seconds", instant.seconds);
      add("occurred_at_nanoseconds", instant.nanoseconds);
      add("local_date", parsed.localDate);
      add("time_zone", parsed.timeZone);
    }
    if (assignments.length === 0) throw new PostgresError("invalid_data");
    return this.transactions.runActive(owner, async (tx) => {
      // Existing row-locking trigger increments OLD.revision and stamps updated time.
      const result = await tx.query(
        `UPDATE mindtrace.journal_entries SET ${assignments.join(",")} WHERE app_user_id=$1 AND entry_id=$2 RETURNING ${journalColumns}`,
        values,
      );
      return onlyRow(result.rows, owner, id);
    });
  }

  delete(scope: UserScope, entryId: string) {
    const owner = parseRepositoryData(userScopeSchema, scope);
    const id = parseRepositoryData(journalRecordSchema.shape.id, entryId);
    return this.transactions.runActive(owner, async (tx) => {
      // PostgreSQL FKs cascade locally. Firestore analysis/safety domains are NOT migrated.
      const result = await tx.query(
        "DELETE FROM mindtrace.journal_entries WHERE app_user_id=$1 AND entry_id=$2 RETURNING app_user_id,entry_id",
        [owner.appUserId, id],
      );
      if (result.rows.length === 0) return false;
      if (result.rows.length !== 1 || result.rows[0].entry_id !== id)
        throw new PostgresError("invalid_data");
      assertJournalOwner(result.rows[0], owner);
      return true;
    });
  }

  listTrendRecords(scope: UserScope, startDate: string, endDate: string) {
    const owner = parseRepositoryData(userScopeSchema, scope);
    const range = parseRepositoryData(dateRangeSchema, {
      start: startDate,
      end: endDate,
    });
    return this.transactions.runActive(owner, async (tx) => {
      const result = await tx.query(
        `SELECT ${journalMetricColumns} FROM mindtrace.journal_entries WHERE app_user_id=$1 AND local_date >= $2::date AND local_date <= $3::date ORDER BY local_date ASC,${order}`,
        [owner.appUserId, range.start, range.end],
      );
      return result.rows.map((row) => mapJournalTrendRow(row, owner));
    });
  }

  listSummaryRecords(scope: UserScope, startDate: string, endDate: string) {
    const owner = parseRepositoryData(userScopeSchema, scope);
    const range = parseRepositoryData(dateRangeSchema, {
      start: startDate,
      end: endDate,
    });
    return this.transactions.runActive(owner, async (tx) => {
      const result = await tx.query(
        `SELECT ${journalMetricColumns},event_tags FROM mindtrace.journal_entries WHERE app_user_id=$1 AND local_date >= $2::date AND local_date <= $3::date ORDER BY local_date ASC,${order}`,
        [owner.appUserId, range.start, range.end],
      );
      return result.rows.map((row) => mapJournalSummaryRow(row, owner));
    });
  }
}
