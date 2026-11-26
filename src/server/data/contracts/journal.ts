import { z } from "zod";

import type { JournalEntry } from "@/features/journal/model";
import {
  createJournalEntryInputSchema,
  listJournalEntriesQuerySchema,
} from "@/lib/validation/journal";

import {
  dataBackendSchema,
  DataContractError,
  localDateSchema,
  preciseInstantSchema,
  timeZoneSchema,
  type DataBackend,
  type UserScope,
} from "./shared";

// Reuse existing field rules; only the server computes the date/timezone snapshot.
export const createJournalRecordSchema = createJournalEntryInputSchema
  .omit({ occurredAt: true })
  .extend({
    occurredAt: preciseInstantSchema,
    localDate: localDateSchema,
    timeZone: timeZoneSchema,
  })
  .strict();
export type CreateJournalRecord = z.infer<typeof createJournalRecordSchema>;
export const updateJournalRecordSchema = createJournalRecordSchema
  .partial()
  .refine((input) => Object.keys(input).length > 0)
  .refine((input) => {
    const keys = [input.occurredAt, input.localDate, input.timeZone];
    return (
      keys.every((value) => value === undefined) ||
      keys.every((value) => value !== undefined)
    );
  });
export type UpdateJournalRecord = z.infer<typeof updateJournalRecordSchema>;
export const journalRecordSchema = createJournalRecordSchema.extend({
  id: z.string().min(1).max(128),
  createdAt: preciseInstantSchema,
  updatedAt: preciseInstantSchema,
  revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
});
export type JournalRecord = z.infer<typeof journalRecordSchema>;
// Public response remains the existing ISO-string model, not an SDK record.
export type JournalApiEntry = JournalEntry;
export type JournalTrendRecord = Pick<
  JournalRecord,
  "localDate" | "mood" | "stress" | "energy" | "sleepHours" | "sleepQuality"
>;
export type JournalSummaryRecord = JournalTrendRecord &
  Pick<JournalRecord, "eventTags">;
export const journalListQuerySchema = listJournalEntriesQuerySchema;
export type JournalListQuery = z.infer<typeof journalListQuerySchema>;
export interface JournalPage {
  entries: JournalRecord[];
  nextCursor: string | null;
}

export const JOURNAL_SORT_ORDER = [
  "occurredAt:desc",
  "createdAt:desc",
  "id:desc",
] as const;
// Future v3 envelope only: existing Firestore v2 codec is not changed or wired here.
export const journalCursorSchema = z
  .object({
    version: z.literal(3),
    backend: dataBackendSchema,
    ownerScope: z.string().regex(/^[a-f0-9]{32}$/),
    occurredAt: preciseInstantSchema,
    createdAt: preciseInstantSchema,
    entryId: z.string().min(1).max(128),
  })
  .strict();
export type JournalCursor = z.infer<typeof journalCursorSchema>;

export function validateCursorScope(
  value: unknown,
  expected: {
    backend: DataBackend;
    ownerScope: string;
  },
): JournalCursor {
  const parsed = journalCursorSchema.safeParse(value);
  if (
    !parsed.success ||
    parsed.data.backend !== expected.backend ||
    parsed.data.ownerScope !== expected.ownerScope
  )
    throw new DataContractError("INVALID_CURSOR");
  return parsed.data;
}

export interface JournalRepository {
  // Every method scopes storage queries, not merely post-filters a global result.
  create(scope: UserScope, input: CreateJournalRecord): Promise<JournalRecord>;
  get(scope: UserScope, entryId: string): Promise<JournalRecord | null>;
  // Keyset order above, limit+1, opaque validated owner/backend-bound cursor; no OFFSET.
  list(scope: UserScope, input: JournalListQuery): Promise<JournalPage>;
  // Atomically increments the CURRENT revision; no client expectedRevision in this phase.
  // Missing and another user's entry both return null. Server times/owners are immutable.
  update(
    scope: UserScope,
    entryId: string,
    input: UpdateJournalRecord,
  ): Promise<JournalRecord | null>;
  // Missing/other owner both return false; clean all implemented dependent data.
  delete(scope: UserScope, entryId: string): Promise<boolean>;
  listTrendRecords(
    scope: UserScope,
    startDate: string,
    endDate: string,
  ): Promise<JournalTrendRecord[]>;
  listSummaryRecords(
    scope: UserScope,
    startDate: string,
    endDate: string,
  ): Promise<JournalSummaryRecord[]>;
}
