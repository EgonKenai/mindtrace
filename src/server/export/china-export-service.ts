import "server-only";
import { z } from "zod";

import {
  userScopeSchema,
  type UserScope,
} from "@/server/data/contracts/shared";
import { PostgresError } from "@/server/data/postgres/errors";

import {
  buildChinaExportFilename,
  CHINA_EXPORT_FORMAT,
  CHINA_EXPORT_LIMITS,
  CHINA_EXPORT_REGION,
  CHINA_EXPORT_SCHEMA_VERSION,
  chinaExportRequestSchema,
  ChinaExportSchemaError,
  formatExportInstantIso,
  sanitizeChinaExportFeedbackMetadata,
  serializeChinaExportDocument,
  type ChinaAccountExportDocument,
} from "./china-export-schema";
import type {
  ChinaExportRepository,
  ChinaExportSnapshot,
} from "./postgres-export-repository";

export interface VerifiedChinaExportPrincipal {
  readonly scope: UserScope;
  readonly authenticatedAtSeconds: number;
}

export type ChinaExportServiceErrorCode =
  | "INVALID_REQUEST"
  | "UNAUTHENTICATED"
  | "RECENT_AUTH_REQUIRED"
  | "ACCOUNT_NOT_FOUND"
  | "ACCOUNT_NOT_ACTIVE"
  | "EXPORT_LIMIT_EXCEEDED"
  | "EXPORT_PAYLOAD_TOO_LARGE"
  | "FORBIDDEN_EXPORT_FIELD"
  | "INVALID_EXPORT_DATA"
  | "UNAVAILABLE";

export class ChinaExportServiceError extends Error {
  constructor(readonly code: ChinaExportServiceErrorCode) {
    super(code);
    this.name = "ChinaExportServiceError";
  }
}

export interface ChinaExportServiceOptions {
  readonly repository: ChinaExportRepository;
  readonly now?: () => Date;
  readonly recentAuthWindowSeconds?: number;
  readonly maxPayloadBytes?: number;
}

export interface ChinaExportResult {
  readonly filename: string;
  readonly contentType: "application/json; charset=utf-8";
  readonly document: ChinaAccountExportDocument;
  readonly json: string;
  readonly byteLength: number;
}

const principalSchema = z
  .object({
    scope: userScopeSchema,
    authenticatedAtSeconds: z.number().int().min(0).max(253402300799),
  })
  .strict();

const recentAuthWindowSchema = z.number().int().min(30).max(900);

const maxPayloadBytesSchema = z
  .number()
  .int()
  .min(1)
  .max(CHINA_EXPORT_LIMITS.maxPayloadBytes);

function assertRecentAuth(
  authenticatedAtSeconds: number,
  nowSeconds: number,
  windowSeconds: number,
): void {
  if (
    authenticatedAtSeconds > nowSeconds ||
    nowSeconds - authenticatedAtSeconds > windowSeconds
  ) {
    throw new ChinaExportServiceError("RECENT_AUTH_REQUIRED");
  }
}

function buildExportCandidate(
  snapshot: ChinaExportSnapshot,
  exportedAtIso: string,
): unknown {
  return {
    schemaVersion: CHINA_EXPORT_SCHEMA_VERSION,
    format: CHINA_EXPORT_FORMAT,
    region: CHINA_EXPORT_REGION,
    exportedAt: exportedAtIso,
    account: {
      status: snapshot.account.status,
      locale: snapshot.account.locale,
      timeZone: snapshot.account.timeZone,
      displayName: snapshot.account.displayName ?? null,
      safetyRegion: snapshot.account.safetyRegion ?? null,
      adultConfirmedAt: snapshot.account.adultConfirmedAt
        ? formatExportInstantIso(snapshot.account.adultConfirmedAt)
        : null,
      createdAt: snapshot.account.createdAt
        ? formatExportInstantIso(snapshot.account.createdAt)
        : null,
      updatedAt: snapshot.account.updatedAt
        ? formatExportInstantIso(snapshot.account.updatedAt)
        : null,
    },
    consents: {
      product: snapshot.productConsents.map((consent) => ({
        consentId: consent.consentId,
        privacyAccepted: consent.privacyAccepted,
        privacyVersion: consent.privacyVersion,
        productBoundaryAccepted: consent.productBoundaryAccepted,
        productBoundaryVersion: consent.productBoundaryVersion,
        locale: consent.locale,
        acceptedAt: formatExportInstantIso(consent.acceptedAt),
      })),
      aiProcessing: snapshot.aiConsents.map((consent) => ({
        consentId: consent.consentId,
        accepted: consent.accepted,
        aiProcessingVersion: consent.aiProcessingVersion,
        locale: consent.locale,
        decidedAt: formatExportInstantIso(consent.decidedAt),
      })),
    },
    journalEntries: snapshot.journalEntries.map((entry) => ({
      id: entry.id,
      occurredAt: formatExportInstantIso(entry.occurredAt),
      localDate: entry.localDate,
      timeZone: entry.timeZone,
      mood: entry.mood,
      stress: entry.stress,
      energy: entry.energy,
      sleepHours: entry.sleepHours,
      sleepQuality: entry.sleepQuality,
      eventTags: [...entry.eventTags],
      note: entry.note,
      revision: entry.revision,
      createdAt: formatExportInstantIso(entry.createdAt),
      updatedAt: formatExportInstantIso(entry.updatedAt),
    })),
    entryFeedback: snapshot.feedbackEntries.map((feedback) => ({
      entryId: feedback.entryId,
      revision: feedback.revision,
      result: feedback.result,
      metadata: sanitizeChinaExportFeedbackMetadata(feedback.metadata),
      generatedAt: formatExportInstantIso(feedback.generatedAt),
    })),
    suggestionOutcomes: (snapshot.suggestionOutcomes ?? []).map((outcome) => ({
      entryId: outcome.entryId,
      revision: outcome.revision,
      suggestionIndex: outcome.suggestionIndex,
      attempted: outcome.attempted,
      helpfulnessRating: outcome.helpfulnessRating,
      createdAt: formatExportInstantIso(outcome.createdAt),
      updatedAt: formatExportInstantIso(outcome.updatedAt),
    })),
  };
}

function mapExportError(error: unknown): ChinaExportServiceError {
  if (error instanceof ChinaExportServiceError) {
    return error;
  }
  if (error instanceof ChinaExportSchemaError) {
    return new ChinaExportServiceError(error.code);
  }
  if (error instanceof PostgresError) {
    if (error.category === "invalid_data") {
      return new ChinaExportServiceError("INVALID_EXPORT_DATA");
    }
    return new ChinaExportServiceError("UNAVAILABLE");
  }
  return new ChinaExportServiceError("UNAVAILABLE");
}

export class ChinaExportService {
  private readonly repository: ChinaExportRepository;
  private readonly now: () => Date;
  private readonly recentAuthWindowSeconds: number;
  private readonly maxPayloadBytes: number;

  constructor(options: ChinaExportServiceOptions) {
    const windowResult = recentAuthWindowSchema.safeParse(
      options.recentAuthWindowSeconds ??
        CHINA_EXPORT_LIMITS.defaultRecentAuthWindowSeconds,
    );
    if (!windowResult.success) {
      throw new ChinaExportServiceError("UNAVAILABLE");
    }

    const payloadLimitResult = maxPayloadBytesSchema.safeParse(
      options.maxPayloadBytes ?? CHINA_EXPORT_LIMITS.maxPayloadBytes,
    );
    if (!payloadLimitResult.success) {
      throw new ChinaExportServiceError("UNAVAILABLE");
    }

    this.repository = options.repository;
    this.now = options.now ?? (() => new Date());
    this.recentAuthWindowSeconds = windowResult.data;
    this.maxPayloadBytes = payloadLimitResult.data;
  }

  async exportAccountData(
    principalInput: VerifiedChinaExportPrincipal,
    requestInput: unknown = {},
    signal?: AbortSignal,
  ): Promise<ChinaExportResult> {
    try {
      const parsedRequest = chinaExportRequestSchema.safeParse(requestInput);
      if (!parsedRequest.success) {
        throw new ChinaExportServiceError("INVALID_REQUEST");
      }

      const parsedPrincipal = principalSchema.safeParse(principalInput);
      if (!parsedPrincipal.success) {
        throw new ChinaExportServiceError("UNAUTHENTICATED");
      }
      const principal = parsedPrincipal.data;

      const nowDate = this.now();
      const nowMs = nowDate.getTime();
      if (!Number.isFinite(nowMs) || nowMs < 0) {
        throw new ChinaExportServiceError("UNAVAILABLE");
      }
      const nowSeconds = Math.floor(nowMs / 1000);

      assertRecentAuth(
        principal.authenticatedAtSeconds,
        nowSeconds,
        this.recentAuthWindowSeconds,
      );

      const snapshot = await this.repository.readExportSnapshot(
        principal.scope,
        signal,
      );
      if (!snapshot) {
        throw new ChinaExportServiceError("ACCOUNT_NOT_FOUND");
      }

      if (snapshot.account.status !== "active") {
        throw new ChinaExportServiceError("ACCOUNT_NOT_ACTIVE");
      }

      const exportedAtIso = nowDate.toISOString();
      const candidate = buildExportCandidate(snapshot, exportedAtIso);
      const serialized = serializeChinaExportDocument(
        candidate,
        this.maxPayloadBytes,
      );
      const filename = buildChinaExportFilename(exportedAtIso);

      return {
        filename,
        contentType: "application/json; charset=utf-8",
        document: serialized.document,
        json: serialized.json,
        byteLength: serialized.byteLength,
      };
    } catch (error) {
      throw mapExportError(error);
    }
  }
}
