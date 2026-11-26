import { z } from "zod";

import type { AccountDefaults } from "./account";
import {
  appUserIdSchema,
  preciseInstantSchema,
  type AppUserId,
} from "./shared";

export const externalIdentitySchema = z
  .object({
    provider: z.enum(["firebase", "cloudbase"]),
    issuer: z.string().min(1).max(256),
    subject: z.string().min(1).max(512),
  })
  .strict();
export type ExternalIdentity = Readonly<z.infer<typeof externalIdentitySchema>>;
export const firebaseIdentitySchema = externalIdentitySchema.extend({
  provider: z.literal("firebase"),
  subject: z.string().min(1).max(128),
});
export const cloudBaseIdentitySchema = externalIdentitySchema.extend({
  provider: z.literal("cloudbase"),
});
export type FirebaseIdentity = Readonly<z.infer<typeof firebaseIdentitySchema>>;
export type CloudBaseIdentity = Readonly<
  z.infer<typeof cloudBaseIdentitySchema>
>;

export const identityMappingSchema = z
  .object({
    identity: externalIdentitySchema,
    appUserId: appUserIdSchema,
    createdAt: preciseInstantSchema,
  })
  .strict();
export type IdentityMapping = Readonly<z.infer<typeof identityMappingSchema>>;

// Tuple encoding avoids collisions from delimiter characters in opaque subjects.
export function identityKey(identity: ExternalIdentity): string {
  const parsed = externalIdentitySchema.parse(identity);
  return JSON.stringify([parsed.provider, parsed.issuer, parsed.subject]);
}

export function matchesIdentity(
  identity: ExternalIdentity,
  mapping: IdentityMapping,
): boolean {
  return identityKey(identity) === identityKey(mapping.identity);
}

// Only an authorized legacy registration/import may call this; it is NOT account linking.
export function legacyFirebaseAppUserId(identity: FirebaseIdentity): AppUserId {
  return appUserIdSchema.parse(firebaseIdentitySchema.parse(identity).subject);
}

// UUID must come from a cryptographic server generator; no browser-supplied identifier.
export function chinaAppUserIdFromUuid(uuid: string): AppUserId {
  const parsed = z
    .string()
    .regex(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    )
    .parse(uuid);
  return appUserIdSchema.parse(`cn_${parsed.toLowerCase()}`);
}

export interface IdentityRepository {
  // All identities come from server-side verification, never from request body claims.
  resolve(identity: ExternalIdentity): Promise<IdentityMapping | null>;
  // Account + mapping creation is atomic and idempotent by the full identity tuple.
  // Existing appUserId collisions must fail, never claim/link an account by UID or email.
  registerLegacyFirebase(
    identity: FirebaseIdentity,
    defaults: AccountDefaults,
  ): Promise<IdentityMapping>;
  provisionChina(
    identity: CloudBaseIdentity,
    defaults: AccountDefaults,
  ): Promise<IdentityMapping>;
}
