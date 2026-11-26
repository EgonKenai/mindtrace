import { z } from "zod";

import { isValidTimeZone } from "@/lib/validation/journal";

export const appUserIdSchema = z.string().min(1).max(128).brand<"AppUserId">();
export type AppUserId = z.infer<typeof appUserIdSchema>;

// Parsing a scope is not authentication. Only a verified server principal may supply it.
export const userScopeSchema = z
  .object({ appUserId: appUserIdSchema })
  .strict();
export type UserScope = Readonly<z.infer<typeof userScopeSchema>>;

// Never round-trip sorting keys through Date: it discards sub-millisecond precision.
export const preciseInstantSchema = z
  .object({
    seconds: z.number().int().min(-62135596800).max(253402300799),
    nanoseconds: z.number().int().min(0).max(999999999),
  })
  .strict();
export type PreciseInstant = Readonly<z.infer<typeof preciseInstantSchema>>;

export const localDateSchema = z
  .string()
  .regex(/^(?!0000)\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const date = new Date(`${value}T00:00:00.000Z`);
    return (
      !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
    );
  });
export const timeZoneSchema = z
  .string()
  .min(1)
  .max(100)
  .refine(isValidTimeZone);
export const dataBackendSchema = z.enum(["firestore", "postgres"]);
export type DataBackend = z.infer<typeof dataBackendSchema>;

export class DataContractError extends Error {
  constructor(
    readonly code: "NOT_FOUND" | "INVALID_CURSOR" | "IDENTITY_CONFLICT",
  ) {
    super(code);
    this.name = "DataContractError";
  }
}

export function assertRowOwner(scope: UserScope, owner: AppUserId): void {
  if (scope.appUserId !== owner) throw new DataContractError("NOT_FOUND");
}

export function compareInstants(a: PreciseInstant, b: PreciseInstant): number {
  return a.seconds === b.seconds
    ? Math.sign(a.nanoseconds - b.nanoseconds)
    : Math.sign(a.seconds - b.seconds);
}

// A future adapter supplies transaction-bound repositories on ONE backend/client.
// No raw driver handles, cross-store transactions or client-supplied tenant settings.
export interface UserUnitOfWork<Repositories> {
  run<T>(
    scope: UserScope,
    operation: (repositories: Repositories) => Promise<T>,
  ): Promise<T>;
}
