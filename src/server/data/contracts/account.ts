import { z } from "zod";

import { supportedLocales } from "@/i18n/config";
import type {
  AiProcessingConsentSubmission,
  ConsentSubmission,
} from "@/lib/validation/consent";
import {
  CONSENT_VERSIONS,
  CURRENT_AI_PROCESSING_CONSENT_ID,
  CURRENT_PRODUCT_CONSENT_ID,
} from "@/server/consent/constants";

import { preciseInstantSchema, timeZoneSchema, type UserScope } from "./shared";

export const accountDefaultsSchema = z
  .object({ locale: z.enum(supportedLocales), timeZone: timeZoneSchema })
  .strict();
export type AccountDefaults = z.infer<typeof accountDefaultsSchema>;
export const accountDataSchema = z
  .object({
    adultConfirmedAt: preciseInstantSchema.optional(),
    createdAt: preciseInstantSchema.optional(),
    displayName: z.string().nullable().optional(),
    locale: z.string(),
    safetyRegion: z.string().nullable().optional(),
    status: z.enum(["active", "deletion_requested"]),
    timeZone: timeZoneSchema,
    updatedAt: preciseInstantSchema.optional(),
  })
  .strict();
export type AccountData = z.infer<typeof accountDataSchema>;

export const productConsentDataSchema = z
  .object({
    consentId: z.string().min(1),
    privacyAccepted: z.boolean(),
    privacyVersion: z.string().min(1),
    productBoundaryAccepted: z.boolean(),
    productBoundaryVersion: z.string().min(1),
    acceptedAt: preciseInstantSchema,
    locale: z.enum(supportedLocales),
  })
  .strict();
export type ProductConsentData = z.infer<typeof productConsentDataSchema>;
export const aiProcessingConsentDataSchema = z
  .object({
    consentId: z.string().min(1),
    accepted: z.boolean(),
    aiProcessingVersion: z.string().min(1),
    decidedAt: preciseInstantSchema,
    locale: z.enum(supportedLocales),
  })
  .strict();
export type AiProcessingConsentData = z.infer<
  typeof aiProcessingConsentDataSchema
>;

export interface AccountAccessSnapshot {
  account: AccountData | null;
  productConsent: ProductConsentData | null;
  aiConsent: AiProcessingConsentData | null;
}

export function evaluateConsentAccess(snapshot: AccountAccessSnapshot): {
  hasProductAccess: boolean;
  hasAiAccess: boolean;
} {
  const { account, productConsent, aiConsent } = snapshot;
  const hasProductAccess =
    account?.status === "active" &&
    Boolean(account.adultConfirmedAt) &&
    productConsent?.consentId === CURRENT_PRODUCT_CONSENT_ID &&
    productConsent.privacyAccepted &&
    productConsent.privacyVersion === CONSENT_VERSIONS.privacy &&
    productConsent.productBoundaryAccepted &&
    productConsent.productBoundaryVersion === CONSENT_VERSIONS.productBoundary;
  const hasAiAccess =
    hasProductAccess &&
    aiConsent?.consentId === CURRENT_AI_PROCESSING_CONSENT_ID &&
    aiConsent.accepted &&
    aiConsent.aiProcessingVersion === CONSENT_VERSIONS.aiProcessing;
  return {
    hasProductAccess: Boolean(hasProductAccess),
    hasAiAccess: Boolean(hasAiAccess),
  };
}

export interface AccountRepository {
  get(scope: UserScope): Promise<AccountData | null>;
  // Creates only if absent; must not reset preferences or deletion state.
  ensure(scope: UserScope, defaults: AccountDefaults): Promise<AccountData>;
  getAccessSnapshot(scope: UserScope): Promise<AccountAccessSnapshot>;
  // Atomically persists account/adult confirmation/preferences and both consent records.
  // Versions and timestamps are server-controlled; deletion_requested cannot be reactivated.
  recordConsent(scope: UserScope, input: ConsentSubmission): Promise<void>;
  // Accepted AND rejected decisions are persisted separately from basic product access.
  recordAiProcessingConsent(
    scope: UserScope,
    input: AiProcessingConsentSubmission,
  ): Promise<void>;
}
