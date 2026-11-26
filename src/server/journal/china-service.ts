import "server-only";
import type { JournalEntry } from "@/features/journal/model";
import {
  createJournalEntryInputSchema,
  updateJournalEntryInputSchema,
  listJournalEntriesQuerySchema,
  parseOccurredAt,
  getLocalDateForTimeZone,
} from "@/lib/validation/journal";
import {
  journalRecordSchema,
  type JournalRecord,
  type JournalRepository,
  type UpdateJournalRecord,
} from "@/server/data/contracts/journal";
import {
  preciseInstantSchema,
  timeZoneSchema,
  userScopeSchema,
  type PreciseInstant,
  type UserScope,
} from "@/server/data/contracts/shared";
import { parseRepositoryData } from "@/server/data/postgres/repository-data";

export class ChinaJournalError extends Error {
  constructor(
    readonly code:
      | "UNAUTHENTICATED"
      | "CONSENT_REQUIRED"
      | "NOT_FOUND"
      | "INVALID_REQUEST"
      | "UNAVAILABLE",
  ) {
    super(code);
  }
}
export type JournalContext = { scope: UserScope; timeZone: string };
export function journalInstantIso(value: PreciseInstant): string {
  const instant = preciseInstantSchema.parse(value);
  // Only whole seconds pass through Date; fractional precision remains integer text.
  const base = new Date(instant.seconds * 1000).toISOString().slice(0, 19);
  const digits = String(instant.nanoseconds).padStart(9, "0");
  return `${base}.${instant.nanoseconds % 1000000 === 0 ? digits.slice(0, 3) : digits}Z`;
}
export function serializeChinaJournal(value: JournalRecord): JournalEntry {
  const parsed = journalRecordSchema.safeParse(value);
  if (!parsed.success) throw new ChinaJournalError("UNAVAILABLE");
  const r = parsed.data;
  return {
    id: r.id,
    mood: r.mood,
    stress: r.stress,
    energy: r.energy,
    sleepHours: r.sleepHours,
    sleepQuality: r.sleepQuality,
    eventTags: r.eventTags,
    note: r.note,
    localDate: r.localDate,
    timeZone: r.timeZone,
    revision: r.revision,
    occurredAt: journalInstantIso(r.occurredAt),
    createdAt: journalInstantIso(r.createdAt),
    updatedAt: journalInstantIso(r.updatedAt),
  };
}
function context(value: JournalContext) {
  return {
    scope: userScopeSchema.parse(value.scope),
    timeZone: timeZoneSchema.parse(value.timeZone),
  };
}
function snapshot(value: string, timeZone: string) {
  const date = parseOccurredAt(value),
    milliseconds = date.getTime();
  const seconds = Math.floor(milliseconds / 1000);
  return {
    occurredAt: {
      seconds,
      nanoseconds: (milliseconds - seconds * 1000) * 1000000,
    },
    localDate: getLocalDateForTimeZone(date, timeZone),
    timeZone,
  };
}
export class ChinaJournalService {
  constructor(private readonly repository: JournalRepository) {}
  async create(trusted: JournalContext, input: unknown) {
    const c = context(trusted);
    const parsed = parseRepositoryData(createJournalEntryInputSchema, input);
    return serializeChinaJournal(
      await this.repository.create(c.scope, {
        ...parsed,
        ...snapshot(parsed.occurredAt, c.timeZone),
      }),
    );
  }
  async list(trusted: JournalContext, input: unknown) {
    const c = context(trusted),
      parsed = listJournalEntriesQuerySchema.parse(input);
    const result = await this.repository.list(c.scope, parsed);
    return {
      entries: result.entries.map(serializeChinaJournal),
      nextCursor: result.nextCursor,
    };
  }
  async get(trusted: JournalContext, id: string) {
    const c = context(trusted),
      result = await this.repository.get(c.scope, id);
    if (!result) throw new ChinaJournalError("NOT_FOUND");
    return serializeChinaJournal(result);
  }
  async update(trusted: JournalContext, id: string, input: unknown) {
    const c = context(trusted);
    const { occurredAt, ...fields } = parseRepositoryData(
      updateJournalEntryInputSchema,
      input,
    );
    const patch: UpdateJournalRecord =
      occurredAt === undefined
        ? fields
        : { ...fields, ...snapshot(occurredAt, c.timeZone) };
    const result = await this.repository.update(c.scope, id, patch);
    if (!result) throw new ChinaJournalError("NOT_FOUND");
    return serializeChinaJournal(result);
  }
  async delete(trusted: JournalContext, id: string) {
    const c = context(trusted);
    if (!(await this.repository.delete(c.scope, id)))
      throw new ChinaJournalError("NOT_FOUND");
    return { deleted: true };
  }
}
