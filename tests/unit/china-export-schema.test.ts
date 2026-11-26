import { describe, expect, it } from "vitest";

import {
  assertNoForbiddenExportKeys,
  buildChinaExportFilename,
  CHINA_EXPORT_FORBIDDEN_FIELD_NAMES,
  CHINA_EXPORT_FORMAT,
  CHINA_EXPORT_LIMITS,
  CHINA_EXPORT_METADATA_ALLOWED_KEYS,
  CHINA_EXPORT_REGION,
  CHINA_EXPORT_SCHEMA_VERSION,
  chinaAccountExportDocumentSchema,
  chinaExportAccountSchema,
  chinaExportFeedbackEntrySchema,
  chinaExportFeedbackMetadataSchema,
  chinaExportJournalEntrySchema,
  chinaExportRequestSchema,
  chinaExportSuggestionOutcomeSchema,
  ChinaExportSchemaError,
  exportIsoTimestampSchema,
  formatExportInstantIso,
  sanitizeChinaExportFeedbackMetadata,
  serializeChinaExportDocument,
  type ChinaAccountExportDocument,
} from "@/server/export/china-export-schema";

function createValidDocument(): ChinaAccountExportDocument {
  return {
    schemaVersion: CHINA_EXPORT_SCHEMA_VERSION,
    format: CHINA_EXPORT_FORMAT,
    region: CHINA_EXPORT_REGION,
    exportedAt: "2026-11-26T06:00:00.000Z",
    account: {
      status: "active",
      locale: "zh-CN",
      timeZone: "Asia/Shanghai",
      displayName: "测试用户",
      safetyRegion: "CN",
      adultConfirmedAt: "2026-11-20T08:00:00.000Z",
      createdAt: "2026-11-20T07:55:00.000Z",
      updatedAt: "2026-11-25T10:15:30.123456789Z",
    },
    consents: {
      product: [
        {
          consentId: "2026-06-22-v1",
          privacyAccepted: true,
          privacyVersion: "2026-06-22-v1",
          productBoundaryAccepted: true,
          productBoundaryVersion: "2026-06-22-v1",
          locale: "zh-CN",
          acceptedAt: "2026-11-20T08:00:00.000Z",
        },
      ],
      aiProcessing: [
        {
          consentId: "ai-processing-2026-06-25-v2",
          accepted: true,
          aiProcessingVersion: "2026-06-25-v2",
          locale: "zh-CN",
          decidedAt: "2026-11-21T09:30:00.000Z",
        },
      ],
    },
    journalEntries: [
      {
        id: "entry-fictional-001",
        occurredAt: "2026-11-25T14:00:00.000Z",
        localDate: "2026-11-25",
        timeZone: "Asia/Shanghai",
        mood: 7,
        stress: 4,
        energy: 6,
        sleepHours: 7.5,
        sleepQuality: 8,
        eventTags: ["work", "health_routine"],
        note: "今天散步后感觉轻松了一些。",
        revision: 2,
        createdAt: "2026-11-25T14:01:00.000Z",
        updatedAt: "2026-11-25T14:05:00.000000123Z",
      },
    ],
    entryFeedback: [
      {
        entryId: "entry-fictional-001",
        revision: 2,
        result: {
          schemaVersion: "1",
          status: "generated",
          reflection: "你注意到散步之后状态有所缓和，这是一个值得留意的线索。",
          suggestions: ["下次感到紧绷时，可以尝试短时间到户外走动几分钟。"],
          disclaimer:
            "以上内容仅供自我反思参考，不构成医疗诊断、心理治疗或用药建议。",
          policyDecision: "allow_generation",
          reasonCodes: ["NORMAL_JOURNAL_CONTENT"],
        },
        metadata: {
          sourceType: "ai_generated",
          modelVersion: "qwen-plus",
          promptVersion: "feedback-v1",
          safetyPolicyVersion: "safety-v1",
        },
        generatedAt: "2026-11-25T14:06:00.000Z",
      },
    ],
    suggestionOutcomes: [
      {
        entryId: "entry-fictional-001",
        revision: 2,
        suggestionIndex: 0,
        attempted: true,
        helpfulnessRating: 4,
        createdAt: "2026-11-25T14:10:00.000Z",
        updatedAt: "2026-11-25T14:12:00.000Z",
      },
    ],
  };
}

describe("china-export-schema", () => {
  it("accepts a complete valid export document and preserves millisecond/nanosecond timestamps", () => {
    const document = createValidDocument();
    const serialized = serializeChinaExportDocument(document);

    expect(serialized.document).toEqual(document);
    expect(serialized.byteLength).toBe(
      Buffer.byteLength(serialized.json, "utf8"),
    );
    expect(serialized.byteLength).toBeGreaterThan(0);
    expect(JSON.parse(serialized.json)).toEqual(document);
  });

  it("formats PreciseInstant with millisecond alignment or 9-digit nanosecond precision", () => {
    expect(
      formatExportInstantIso({ seconds: 1764136800, nanoseconds: 250_000_000 }),
    ).toBe("2025-11-26T06:00:00.250Z");
    expect(
      formatExportInstantIso({ seconds: 1764136800, nanoseconds: 123 }),
    ).toBe("2025-11-26T06:00:00.000000123Z");
  });

  it("rejects invalid calendar timestamps and non-UTC offsets", () => {
    expect(
      exportIsoTimestampSchema.safeParse("2026-02-30T10:00:00.000Z").success,
    ).toBe(false);
    expect(
      exportIsoTimestampSchema.safeParse("2026-11-26T14:00:00.000+08:00")
        .success,
    ).toBe(false);
    expect(
      exportIsoTimestampSchema.safeParse("2026-11-26T14:00:00Z").success,
    ).toBe(false);
  });

  it("validates strict request body and rejects owner/unknown fields", () => {
    expect(chinaExportRequestSchema.parse({})).toEqual({ format: "json" });
    expect(chinaExportRequestSchema.parse({ format: "json" })).toEqual({
      format: "json",
    });
    expect(chinaExportRequestSchema.safeParse({ format: "csv" }).success).toBe(
      false,
    );
    expect(
      chinaExportRequestSchema.safeParse({
        format: "json",
        appUserId: "00000000-0000-4000-8000-000000000001",
      }).success,
    ).toBe(false);
    expect(
      chinaExportRequestSchema.safeParse({ uid: "other-user" }).success,
    ).toBe(false);
  });

  it("rejects any forbidden or unexpected fields across account, journal, feedback, and root schemas", () => {
    const valid = createValidDocument();

    expect(
      chinaExportAccountSchema.safeParse({
        ...valid.account,
        appUserId: "00000000-0000-4000-8000-000000000001",
      }).success,
    ).toBe(false);

    expect(
      chinaExportAccountSchema.safeParse({
        ...valid.account,
        email: "fictional@example.invalid",
      }).success,
    ).toBe(false);

    expect(
      chinaExportJournalEntrySchema.safeParse({
        ...valid.journalEntries[0],
        ownerId: "user-2",
      }).success,
    ).toBe(false);

    expect(
      chinaExportFeedbackEntrySchema.safeParse({
        ...valid.entryFeedback[0],
        operationId: "00000000-0000-4000-8000-000000000099",
      }).success,
    ).toBe(false);

    expect(
      chinaExportFeedbackMetadataSchema.safeParse({
        modelVersion: "qwen-plus",
        prompt: "secret system prompt",
      }).success,
    ).toBe(false);

    expect(
      chinaExportSuggestionOutcomeSchema.safeParse({
        ...valid.suggestionOutcomes[0],
        appUserId: "00000000-0000-4000-8000-000000000001",
      }).success,
    ).toBe(false);

    expect(
      chinaExportSuggestionOutcomeSchema.safeParse({
        ...valid.suggestionOutcomes[0],
        attempted: false,
        helpfulnessRating: 4,
      }).success,
    ).toBe(false);

    expect(
      chinaExportSuggestionOutcomeSchema.safeParse({
        ...valid.suggestionOutcomes[0],
        suggestionIndex: 1,
      }).success,
    ).toBe(false);

    expect(
      chinaAccountExportDocumentSchema.safeParse({
        ...valid,
        rawOutput: "leaked",
      }).success,
    ).toBe(false);

    expect(
      chinaAccountExportDocumentSchema.safeParse({
        ...valid,
        safetyEvents: [],
      }).success,
    ).toBe(false);
  });

  it("projects only whitelisted feedback metadata keys and strips secrets/control characters", () => {
    const projected = sanitizeChinaExportFeedbackMetadata({
      sourceType: " ai_generated ",
      modelVersion: "qwen-plus-2026",
      promptVersion: "feedback-v1",
      safetyPolicyVersion: "safety-v1",
      prompt: "NEVER EXPORT THIS",
      rawOutput: "NEVER EXPORT RAW MODEL OUTPUT",
      apiKey: "sk-fake-key",
      operationId: "00000000-0000-4000-8000-000000000001",
      nested: { secret: "x" },
    });

    expect(Object.keys(projected).sort()).toEqual(
      [...CHINA_EXPORT_METADATA_ALLOWED_KEYS].sort(),
    );
    expect(projected).toEqual({
      sourceType: "ai_generated",
      modelVersion: "qwen-plus-2026",
      promptVersion: "feedback-v1",
      safetyPolicyVersion: "safety-v1",
    });

    expect(
      sanitizeChinaExportFeedbackMetadata({
        modelVersion: "bad\u0000value",
        promptVersion: "   ",
        safetyPolicyVersion: "x".repeat(
          CHINA_EXPORT_LIMITS.maxMetadataValueLength + 1,
        ),
      }),
    ).toEqual({});

    expect(sanitizeChinaExportFeedbackMetadata(null)).toEqual({});
    expect(sanitizeChinaExportFeedbackMetadata(undefined)).toEqual({});
  });

  it("enforces deep recursive forbidden-key guard against all sensitive field names", () => {
    const valid = createValidDocument();
    expect(() => assertNoForbiddenExportKeys(valid)).not.toThrow();

    for (const forbidden of CHINA_EXPORT_FORBIDDEN_FIELD_NAMES) {
      expect(() =>
        assertNoForbiddenExportKeys({
          wrapper: [{ [forbidden]: "value" }],
        }),
      ).toThrowError(ChinaExportSchemaError);
    }
  });

  it("rejects documents exceeding maxPayloadBytes with EXPORT_PAYLOAD_TOO_LARGE", () => {
    const valid = createValidDocument();

    expect(() => serializeChinaExportDocument(valid, 128)).toThrowError(
      new ChinaExportSchemaError("EXPORT_PAYLOAD_TOO_LARGE"),
    );

    expect(() => serializeChinaExportDocument(valid, 0)).toThrowError(
      new ChinaExportSchemaError("INVALID_EXPORT_DATA"),
    );

    expect(() =>
      serializeChinaExportDocument(
        valid,
        CHINA_EXPORT_LIMITS.maxPayloadBytes + 1,
      ),
    ).toThrowError(new ChinaExportSchemaError("INVALID_EXPORT_DATA"));
  });

  it("builds deterministic ASCII-only download filenames without PII", () => {
    const filename = buildChinaExportFilename("2026-11-26T06:05:09.123456789Z");
    expect(filename).toBe("mindtrace-cn-export-2026-11-26T06-05-09Z.json");
    expect(filename.length).toBeLessThanOrEqual(
      CHINA_EXPORT_LIMITS.maxFilenameLength,
    );

    expect(() => buildChinaExportFilename("../evil.json")).toThrowError(
      new ChinaExportSchemaError("INVALID_EXPORT_DATA"),
    );
  });

  it("keeps export limits explicitly bounded and aligned with recent-auth policy", () => {
    expect(CHINA_EXPORT_LIMITS.defaultRecentAuthWindowSeconds).toBe(300);
    expect(CHINA_EXPORT_LIMITS.maxJournalEntries).toBe(20_000);
    expect(CHINA_EXPORT_LIMITS.maxFeedbackEntries).toBe(20_000);
    expect(CHINA_EXPORT_LIMITS.maxSuggestionOutcomes).toBe(20_000);
    expect(CHINA_EXPORT_LIMITS.maxPayloadBytes).toBe(32 * 1024 * 1024);
  });
});
