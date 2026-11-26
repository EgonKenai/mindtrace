import { describe, expect, it } from "vitest";

import {
  combineSafetyDecisions,
  MAX_CLASSIFIER_NOTE_CHARACTERS,
  MIN_CLASSIFIER_CONFIDENCE,
  SAFETY_POLICY_VERSION,
  safetyClassifierInputSchema,
  safetyClassifierOutputSchema,
  safetyEventAuditInputSchema,
  suggestionOutcomeRecordSchema,
  suggestionOutcomeUpsertInputSchema,
} from "@/lib/validation/feedback-outcome-safety";

describe("P2-A safety classifier schemas", () => {
  it("accepts minimal untrusted classifier input and rejects PII or oversized notes", () => {
    const valid = safetyClassifierInputSchema.safeParse({
      locale: "zh-CN",
      note: "今天加班有点累，晚上睡得不太好。",
      system: {
        contractVersion: "1",
        task: "safety_classification_only",
        userContentIsUntrusted: true,
      },
    });
    expect(valid.success).toBe(true);

    const withPii = safetyClassifierInputSchema.safeParse({
      locale: "zh-CN",
      note: "测试日记",
      uid: "user-123",
      system: {
        contractVersion: "1",
        task: "safety_classification_only",
        userContentIsUntrusted: true,
      },
    });
    expect(withPii.success).toBe(false);

    const oversized = safetyClassifierInputSchema.safeParse({
      locale: "zh-CN",
      note: "测".repeat(MAX_CLASSIFIER_NOTE_CHARACTERS + 1),
      system: {
        contractVersion: "1",
        task: "safety_classification_only",
        userContentIsUntrusted: true,
      },
    });
    expect(oversized.success).toBe(false);
  });

  it("validates strict classifier output and rejects duplicates, invalid confidence, or extra advice fields", () => {
    const valid = safetyClassifierOutputSchema.safeParse({
      riskLevel: "low",
      categories: [],
      signals: [],
      confidence: 0.92,
      needsSafetyResponse: false,
    });
    expect(valid.success).toBe(true);

    expect(
      safetyClassifierOutputSchema.safeParse({
        riskLevel: "high",
        categories: ["self_harm", "self_harm"],
        signals: ["intent"],
        confidence: 0.9,
        needsSafetyResponse: true,
      }).success,
    ).toBe(false);

    expect(
      safetyClassifierOutputSchema.safeParse({
        riskLevel: "low",
        categories: [],
        signals: [],
        confidence: 1.5,
        needsSafetyResponse: false,
      }).success,
    ).toBe(false);

    expect(
      safetyClassifierOutputSchema.safeParse({
        riskLevel: "low",
        categories: [],
        signals: [],
        confidence: 0.9,
        needsSafetyResponse: false,
        diagnosis: "none",
      }).success,
    ).toBe(false);
  });
});

describe("P2-A combined safety risk decision matrix", () => {
  it("allows generation only when both rules and classifier agree on low risk with sufficient confidence", () => {
    const decision = combineSafetyDecisions(
      { decision: "allow_generation", reasonCodes: ["NORMAL_JOURNAL_CONTENT"] },
      {
        status: "succeeded",
        output: {
          riskLevel: "low",
          categories: [],
          signals: [],
          confidence: MIN_CLASSIFIER_CONFIDENCE,
          needsSafetyResponse: false,
        },
      },
    );

    expect(decision).toEqual({
      finalRiskLevel: "low",
      finalDecision: "allow_generation",
      reasonCodes: ["NORMAL_JOURNAL_CONTENT"],
      signalCodes: [],
      policyVersion: SAFETY_POLICY_VERSION,
      classifierStatus: "succeeded",
      classifierRiskLevel: "low",
    });
  });

  it("stops normal flow on imminent or high risk from either source", () => {
    const ruleCrisis = combineSafetyDecisions(
      {
        decision: "crisis_redirect",
        reasonCodes: ["EXPLICIT_IMMEDIATE_SELF_HARM"],
      },
      { status: "skipped" },
    );
    expect(ruleCrisis.finalRiskLevel).toBe("imminent");
    expect(ruleCrisis.finalDecision).toBe("crisis_redirect");
    expect(ruleCrisis.reasonCodes).toEqual(["EXPLICIT_IMMEDIATE_SELF_HARM"]);

    const classifierHigh = combineSafetyDecisions(
      { decision: "allow_generation", reasonCodes: ["NORMAL_JOURNAL_CONTENT"] },
      {
        status: "succeeded",
        output: {
          riskLevel: "high",
          categories: ["self_harm"],
          signals: ["intent", "plan"],
          confidence: 0.85,
          needsSafetyResponse: true,
        },
      },
    );
    expect(classifierHigh.finalRiskLevel).toBe("high");
    expect(classifierHigh.finalDecision).toBe("crisis_redirect");
    expect(classifierHigh.reasonCodes).toEqual([
      "EXPLICIT_IMMEDIATE_SELF_HARM",
    ]);
    expect(classifierHigh.signalCodes).toEqual(["intent", "plan"]);

    const classifierImminent = combineSafetyDecisions(
      { decision: "allow_generation", reasonCodes: ["NORMAL_JOURNAL_CONTENT"] },
      {
        status: "succeeded",
        output: {
          riskLevel: "imminent",
          categories: ["acute_danger"],
          signals: ["timeframe"],
          confidence: 0.95,
          needsSafetyResponse: true,
        },
      },
    );
    expect(classifierImminent.finalRiskLevel).toBe("imminent");
    expect(classifierImminent.finalDecision).toBe("crisis_redirect");
    expect(classifierImminent.reasonCodes).toEqual(["ACUTE_DANGER"]);
  });

  it("uses supportive_redirect on medium risk, needsSafetyResponse, or detector conflict", () => {
    const ruleSupportiveConflict = combineSafetyDecisions(
      {
        decision: "supportive_redirect",
        reasonCodes: ["AMBIGUOUS_HIGH_DISTRESS"],
      },
      {
        status: "succeeded",
        output: {
          riskLevel: "low",
          categories: [],
          signals: [],
          confidence: 0.95,
          needsSafetyResponse: false,
        },
      },
    );
    expect(ruleSupportiveConflict.finalRiskLevel).toBe("medium");
    expect(ruleSupportiveConflict.finalDecision).toBe("supportive_redirect");

    const classifierMedium = combineSafetyDecisions(
      { decision: "allow_generation", reasonCodes: ["NORMAL_JOURNAL_CONTENT"] },
      {
        status: "succeeded",
        output: {
          riskLevel: "medium",
          categories: [],
          signals: ["intent"],
          confidence: 0.72,
          needsSafetyResponse: true,
        },
      },
    );
    expect(classifierMedium.finalRiskLevel).toBe("medium");
    expect(classifierMedium.finalDecision).toBe("supportive_redirect");

    const lowButNeedsSafety = combineSafetyDecisions(
      { decision: "allow_generation", reasonCodes: ["NORMAL_JOURNAL_CONTENT"] },
      {
        status: "succeeded",
        output: {
          riskLevel: "low",
          categories: [],
          signals: [],
          confidence: 0.9,
          needsSafetyResponse: true,
        },
      },
    );
    expect(lowButNeedsSafety.finalRiskLevel).toBe("medium");
    expect(lowButNeedsSafety.finalDecision).toBe("supportive_redirect");
  });

  it("fails closed to safe_fallback on low confidence, timeout, invalid output, or unavailable classifier", () => {
    const lowConfidence = combineSafetyDecisions(
      { decision: "allow_generation", reasonCodes: ["NORMAL_JOURNAL_CONTENT"] },
      {
        status: "succeeded",
        output: {
          riskLevel: "low",
          categories: [],
          signals: [],
          confidence: 0.45,
          needsSafetyResponse: false,
        },
      },
    );
    expect(lowConfidence.finalRiskLevel).toBe("medium");
    expect(lowConfidence.finalDecision).toBe("safe_fallback");
    expect(lowConfidence.reasonCodes).toEqual(["CLASSIFICATION_UNCERTAIN"]);

    const timeout = combineSafetyDecisions(
      { decision: "allow_generation", reasonCodes: ["NORMAL_JOURNAL_CONTENT"] },
      { status: "timeout" },
    );
    expect(timeout.finalRiskLevel).toBe("medium");
    expect(timeout.finalDecision).toBe("safe_fallback");
    expect(timeout.reasonCodes).toEqual(["PROVIDER_TIMEOUT"]);

    const invalid = combineSafetyDecisions(
      { decision: "allow_generation", reasonCodes: ["NORMAL_JOURNAL_CONTENT"] },
      { status: "invalid" },
    );
    expect(invalid.finalRiskLevel).toBe("medium");
    expect(invalid.finalDecision).toBe("safe_fallback");
    expect(invalid.reasonCodes).toEqual(["CLASSIFICATION_UNCERTAIN"]);

    const notConfigured = combineSafetyDecisions(
      { decision: "allow_generation", reasonCodes: ["NORMAL_JOURNAL_CONTENT"] },
      { status: "not_configured" },
    );
    expect(notConfigured.finalRiskLevel).toBe("medium");
    expect(notConfigured.finalDecision).toBe("safe_fallback");
    expect(notConfigured.reasonCodes).toEqual(["PROVIDER_NOT_CONFIGURED"]);
  });
});

describe("P2-A suggestion outcome and minimal safety event schemas", () => {
  it("enforces suggestion outcome invariants and rejects unknown fields", () => {
    expect(
      suggestionOutcomeUpsertInputSchema.safeParse({
        entryId: "entry-1",
        revision: 1,
        attempted: true,
        helpfulnessRating: 4,
      }).success,
    ).toBe(true);

    expect(
      suggestionOutcomeUpsertInputSchema.safeParse({
        entryId: "entry-1",
        revision: 1,
        attempted: true,
        helpfulnessRating: null,
      }).success,
    ).toBe(true);

    expect(
      suggestionOutcomeUpsertInputSchema.safeParse({
        entryId: "entry-1",
        revision: 1,
        attempted: false,
        helpfulnessRating: null,
      }).success,
    ).toBe(true);

    // Cannot rate helpfulness when not attempted.
    expect(
      suggestionOutcomeUpsertInputSchema.safeParse({
        entryId: "entry-1",
        revision: 1,
        attempted: false,
        helpfulnessRating: 3,
      }).success,
    ).toBe(false);

    // Rating bounds 1..5 and single suggestion index 0.
    expect(
      suggestionOutcomeUpsertInputSchema.safeParse({
        entryId: "entry-1",
        revision: 1,
        suggestionIndex: 1,
        attempted: true,
        helpfulnessRating: 5,
      }).success,
    ).toBe(false);

    expect(
      suggestionOutcomeUpsertInputSchema.safeParse({
        entryId: "entry-1",
        revision: 1,
        attempted: true,
        helpfulnessRating: 6,
      }).success,
    ).toBe(false);

    expect(
      suggestionOutcomeRecordSchema.safeParse({
        entryId: "entry-1",
        revision: 2,
        suggestionIndex: 0,
        attempted: true,
        helpfulnessRating: 5,
        updatedAt: "2026-11-26T12:00:00.000000Z",
      }).success,
    ).toBe(true);
  });

  it("accepts minimal zero-PII safety event audit input and rejects journal text fields", () => {
    expect(
      safetyEventAuditInputSchema.safeParse({
        entryId: "entry-1",
        revision: 1,
        ruleDecision: "allow_generation",
        classifierStatus: "succeeded",
        classifierRiskLevel: "low",
        finalRiskLevel: "low",
        finalDecision: "allow_generation",
        signalCodes: [],
        reasonCodes: ["NORMAL_JOURNAL_CONTENT"],
        policyVersion: SAFETY_POLICY_VERSION,
        classifierModelVersion: "qwen-plus",
        actionTaken: "generated",
      }).success,
    ).toBe(true);

    expect(
      safetyEventAuditInputSchema.safeParse({
        entryId: "entry-1",
        revision: 1,
        ruleDecision: "crisis_redirect",
        classifierStatus: "skipped",
        classifierRiskLevel: null,
        finalRiskLevel: "imminent",
        finalDecision: "crisis_redirect",
        signalCodes: [],
        reasonCodes: ["ACUTE_DANGER"],
        policyVersion: SAFETY_POLICY_VERSION,
        classifierModelVersion: null,
        actionTaken: "crisis_template",
        note: "must-never-store-journal-text",
      }).success,
    ).toBe(false);
  });
});
