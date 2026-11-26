import {
  journalEntryToFormValues,
  parseJournalFormValues,
  type JournalEntryFormValues,
} from "@/features/journal/form-state";
import type { JournalEntry } from "@/features/journal/model";
import type { UpdateJournalEntryInput } from "@/lib/validation/journal";

export function chinaJournalFormInput(
  values: JournalEntryFormValues,
  initial?: JournalEntry,
) {
  const result = parseJournalFormValues(values);
  if (!result.success) return result;
  const patch: UpdateJournalEntryInput = { ...result.data };
  // Avoid rounding a persisted precise instant when a text-only edit leaves the date control unchanged.
  if (
    initial &&
    values.occurredAt === journalEntryToFormValues(initial).occurredAt
  )
    delete patch.occurredAt;
  return { success: true as const, data: patch };
}
