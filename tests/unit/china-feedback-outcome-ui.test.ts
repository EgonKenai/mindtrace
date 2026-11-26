import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { FeedbackResult } from "@/features/ai-feedback/model";
import {
  canCollectSuggestionOutcome,
  ChinaFeedbackOutcomeClientError,
  ChinaFeedbackResultView,
  ChinaSuggestionOutcomeForm,
  createInitialOutcomeDraft,
  loadSuggestionOutcome,
  mapOutcomeErrorMessage,
  saveSuggestionOutcome,
  updateOutcomeAttempted,
  updateOutcomeRating,
} from "@/features/china-journal/feedback";
import { cnFeedback } from "@/i18n/messages/cn-feedback";

function makeFeedbackResult(
  overrides: Partial<FeedbackResult> = {},
): FeedbackResult {
  return {
    schemaVersion: "1",
    policyDecision: "allow_generation",
    status: "generated",
    reasonCodes: ["NORMAL_JOURNAL_CONTENT"],
    reflection: "今天的工作节奏偏紧，注意到你已经记录了自己的感受。",
    suggestions: ["睡前留出十分钟远离屏幕，帮助自己慢慢放松。"],
    disclaimer: "仅供参考，不构成医疗诊断或治疗建议。",
    ...overrides,
  };
}

describe("China suggestion outcome UI & client helpers (offline)", () => {
  it("only allows suggestion outcome collection for normal generated feedback with a suggestion and valid revision", () => {
    expect(canCollectSuggestionOutcome(makeFeedbackResult(), 1)).toBe(true);
    expect(canCollectSuggestionOutcome(makeFeedbackResult(), 3)).toBe(true);

    // High-risk / crisis / supportive / safe_fallback must NEVER show outcome rating controls.
    expect(
      canCollectSuggestionOutcome(
        makeFeedbackResult({
          policyDecision: "crisis_redirect",
          status: "crisis_redirect",
          reasonCodes: ["EXPLICIT_IMMEDIATE_SELF_HARM"],
          suggestions: ["联系身边的支持资源。"],
        }),
        1,
      ),
    ).toBe(false);

    expect(
      canCollectSuggestionOutcome(
        makeFeedbackResult({
          policyDecision: "supportive_redirect",
          status: "supportive_redirect",
          reasonCodes: ["AMBIGUOUS_HIGH_DISTRESS"],
          suggestions: ["与信任的人聊一聊。"],
        }),
        1,
      ),
    ).toBe(false);

    expect(
      canCollectSuggestionOutcome(
        makeFeedbackResult({
          policyDecision: "safe_fallback",
          status: "safe_fallback",
          reasonCodes: ["PROVIDER_TIMEOUT"],
          suggestions: ["先休息片刻。"],
        }),
        1,
      ),
    ).toBe(false);

    // Missing suggestion or invalid revision must also hide outcome controls.
    expect(
      canCollectSuggestionOutcome(makeFeedbackResult({ suggestions: [] }), 1),
    ).toBe(false);
    expect(
      canCollectSuggestionOutcome(
        makeFeedbackResult({ suggestions: ["   "] }),
        1,
      ),
    ).toBe(false);
    expect(canCollectSuggestionOutcome(makeFeedbackResult(), undefined)).toBe(
      false,
    );
    expect(canCollectSuggestionOutcome(makeFeedbackResult(), 0)).toBe(false);
    expect(canCollectSuggestionOutcome(null, 1)).toBe(false);
  });

  it("clears helpfulnessRating when switching attempted from true to false and blocks rating while not attempted", () => {
    const initial = createInitialOutcomeDraft(null);
    expect(initial).toEqual({ attempted: false, helpfulnessRating: null });

    // Cannot set rating when attempted is false.
    expect(updateOutcomeRating(initial, 5)).toEqual({
      attempted: false,
      helpfulnessRating: null,
    });

    // Enable attempted, then set a valid 1-5 rating.
    const attempted = updateOutcomeAttempted(initial, true);
    expect(attempted).toEqual({ attempted: true, helpfulnessRating: null });
    const rated = updateOutcomeRating(attempted, 4);
    expect(rated).toEqual({ attempted: true, helpfulnessRating: 4 });

    // Invalid out-of-range rating is ignored.
    expect(updateOutcomeRating(rated, 6)).toEqual({
      attempted: true,
      helpfulnessRating: 4,
    });
    expect(updateOutcomeRating(rated, 0)).toEqual({
      attempted: true,
      helpfulnessRating: 4,
    });

    // Switching back to not attempted clears helpfulnessRating to null.
    const cleared = updateOutcomeAttempted(rated, false);
    expect(cleared).toEqual({ attempted: false, helpfulnessRating: null });

    // Hydrating from an existing record preserves attempted + rating.
    expect(
      createInitialOutcomeDraft({
        entryId: "entry-1",
        revision: 2,
        suggestionIndex: 0,
        attempted: true,
        helpfulnessRating: 5,
        updatedAt: "2026-11-26T12:00:00.000Z",
      }),
    ).toEqual({ attempted: true, helpfulnessRating: 5 });
  });

  it("loads existing suggestion outcome via GET /api/cn/feedback/outcome with CSRF and same-origin headers", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const mockFetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        calls.push({ url, init });
        if (url === "/api/cn/auth/session") {
          return Response.json({
            hasAiAccess: true,
            csrf: "synthetic-outcome-csrf",
          });
        }
        if (url === "/api/cn/feedback/outcome?entryId=entry-1&revision=2") {
          return Response.json({
            data: {
              outcomes: [
                {
                  entryId: "entry-1",
                  revision: 2,
                  suggestionIndex: 0,
                  attempted: true,
                  helpfulnessRating: 4,
                  updatedAt: "2026-11-26T12:00:00.000Z",
                },
              ],
            },
          });
        }
        return new Response(null, { status: 404 });
      },
    ) as unknown as typeof fetch;

    const record = await loadSuggestionOutcome("entry-1", 2, {
      fetchImpl: mockFetch,
    });
    expect(record).toEqual({
      entryId: "entry-1",
      revision: 2,
      suggestionIndex: 0,
      attempted: true,
      helpfulnessRating: 4,
      updatedAt: "2026-11-26T12:00:00.000Z",
    });

    expect(calls).toHaveLength(2);
    expect(calls[0].url).toBe("/api/cn/auth/session");
    expect(calls[0].init?.method).toBe("POST");
    expect(calls[0].init?.credentials).toBe("same-origin");
    expect(calls[0].init?.cache).toBe("no-store");

    expect(calls[1].url).toBe(
      "/api/cn/feedback/outcome?entryId=entry-1&revision=2",
    );
    expect(calls[1].init?.method).toBe("GET");
    expect(calls[1].init?.credentials).toBe("same-origin");
    expect(calls[1].init?.cache).toBe("no-store");
    expect(
      (calls[1].init?.headers as Record<string, string>)["x-mindtrace-csrf"],
    ).toBe("synthetic-outcome-csrf");
  });

  it("saves attempted+rated and not-attempted+null outcomes via POST /api/cn/feedback/outcome", async () => {
    const bodies: string[] = [];
    const mockFetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/cn/auth/session") {
          return Response.json({
            hasAiAccess: true,
            csrf: "synthetic-post-csrf",
          });
        }
        if (url === "/api/cn/feedback/outcome") {
          expect(init?.method).toBe("POST");
          expect(init?.credentials).toBe("same-origin");
          expect(init?.cache).toBe("no-store");
          expect(
            (init?.headers as Record<string, string>)["x-mindtrace-csrf"],
          ).toBe("synthetic-post-csrf");
          expect(
            (init?.headers as Record<string, string>)["Content-Type"],
          ).toBe("application/json");
          const rawBody = String(init?.body ?? "");
          bodies.push(rawBody);
          const parsed = JSON.parse(rawBody);
          return Response.json({
            data: {
              outcome: {
                ...parsed,
                updatedAt: "2026-11-26T12:10:00.000Z",
              },
            },
          });
        }
        return new Response(null, { status: 404 });
      },
    ) as unknown as typeof fetch;

    const savedRated = await saveSuggestionOutcome(
      {
        entryId: "entry-2",
        revision: 1,
        suggestionIndex: 0,
        attempted: true,
        helpfulnessRating: 5,
      },
      { fetchImpl: mockFetch },
    );
    expect(savedRated.attempted).toBe(true);
    expect(savedRated.helpfulnessRating).toBe(5);

    const savedNotAttempted = await saveSuggestionOutcome(
      {
        entryId: "entry-2",
        revision: 1,
        suggestionIndex: 0,
        attempted: false,
        helpfulnessRating: null,
      },
      { fetchImpl: mockFetch },
    );
    expect(savedNotAttempted.attempted).toBe(false);
    expect(savedNotAttempted.helpfulnessRating).toBeNull();

    expect(bodies.map((b) => JSON.parse(b))).toEqual([
      {
        entryId: "entry-2",
        revision: 1,
        suggestionIndex: 0,
        attempted: true,
        helpfulnessRating: 5,
      },
      {
        entryId: "entry-2",
        revision: 1,
        suggestionIndex: 0,
        attempted: false,
        helpfulnessRating: null,
      },
    ]);

    // Rejects invalid client input (attempted: false with rating) before hitting fetch.
    const spyFetch = vi.fn() as unknown as typeof fetch;
    await expect(
      saveSuggestionOutcome(
        {
          entryId: "entry-2",
          revision: 1,
          suggestionIndex: 0,
          attempted: false,
          helpfulnessRating: 3,
        },
        { fetchImpl: spyFetch },
      ),
    ).rejects.toEqual(new ChinaFeedbackOutcomeClientError("INVALID_REQUEST"));
    expect(spyFetch).not.toHaveBeenCalled();
  });

  it("maps session, AI access, and API errors to Simplified Chinese copy without leaking raw errors", async () => {
    const noAiFetch = vi.fn(async () =>
      Response.json({ hasAiAccess: false, csrf: "synthetic-csrf" }),
    ) as unknown as typeof fetch;

    await expect(
      loadSuggestionOutcome("entry-1", 1, { fetchImpl: noAiFetch }),
    ).rejects.toEqual(new ChinaFeedbackOutcomeClientError("FORBIDDEN"));

    const unauthFetch = vi.fn(
      async () => new Response(null, { status: 401 }),
    ) as unknown as typeof fetch;
    await expect(
      saveSuggestionOutcome(
        {
          entryId: "entry-1",
          revision: 1,
          suggestionIndex: 0,
          attempted: false,
          helpfulnessRating: null,
        },
        { fetchImpl: unauthFetch },
      ),
    ).rejects.toEqual(new ChinaFeedbackOutcomeClientError("UNAUTHENTICATED"));

    const codes = [
      "UNAUTHENTICATED",
      "FORBIDDEN",
      "INVALID_REQUEST",
      "NOT_FOUND",
      "UNAVAILABLE",
    ] as const;

    for (const code of codes) {
      const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === "/api/cn/auth/session") {
          return Response.json({ hasAiAccess: true, csrf: "synthetic-csrf" });
        }
        return Response.json({ error: { code } }, { status: 400 });
      }) as unknown as typeof fetch;

      await expect(
        saveSuggestionOutcome(
          {
            entryId: "entry-1",
            revision: 1,
            suggestionIndex: 0,
            attempted: true,
            helpfulnessRating: 3,
          },
          { fetchImpl: mockFetch },
        ),
      ).rejects.toEqual(new ChinaFeedbackOutcomeClientError(code));
      expect(mapOutcomeErrorMessage(code)).toBe(
        cnFeedback.outcome.errors[code],
      );
    }

    expect(mapOutcomeErrorMessage("UNKNOWN_DB_FAILURE")).toBe(
      cnFeedback.outcome.errors.UNAVAILABLE,
    );
  });

  it("renders accessible outcome form for normal feedback and hides it for crisis/supportive/fallback templates", () => {
    const normalHtml = renderToStaticMarkup(
      createElement(ChinaFeedbackResultView, {
        entryId: "entry-1",
        revision: 1,
        result: makeFeedbackResult(),
      }),
    );
    expect(normalHtml).toContain('id="cn-suggestion-outcome-heading"');
    expect(normalHtml).toContain(cnFeedback.outcome.title);
    expect(normalHtml).toContain(cnFeedback.outcome.attemptedLegend);
    expect(normalHtml).toContain(cnFeedback.outcome.ratingLegend);

    for (const decision of [
      "crisis_redirect",
      "supportive_redirect",
      "safe_fallback",
    ] as const) {
      const nonNormalHtml = renderToStaticMarkup(
        createElement(ChinaFeedbackResultView, {
          entryId: "entry-1",
          revision: 1,
          result: makeFeedbackResult({
            policyDecision: decision,
            status: decision,
          }),
        }),
      );
      expect(nonNormalHtml).not.toContain("cn-suggestion-outcome-heading");
      expect(nonNormalHtml).not.toContain("cn-suggestion-attempted");
      expect(nonNormalHtml).not.toContain("cn-suggestion-rating");
    }

    const notAttemptedFormHtml = renderToStaticMarkup(
      createElement(ChinaSuggestionOutcomeForm, {
        draft: { attempted: false, helpfulnessRating: null },
        loading: false,
        saving: false,
        statusMessage: "",
        errorMessage: cnFeedback.outcome.errors.NOT_FOUND,
        onAttemptedChange: () => undefined,
        onRatingChange: () => undefined,
        onSubmit: () => undefined,
      }),
    );
    expect(notAttemptedFormHtml).toContain(
      cnFeedback.outcome.ratingDisabledHint,
    );
    expect(notAttemptedFormHtml).toContain('role="alert"');
    expect(notAttemptedFormHtml).toContain(cnFeedback.outcome.errors.NOT_FOUND);

    const attemptedFormHtml = renderToStaticMarkup(
      createElement(ChinaSuggestionOutcomeForm, {
        draft: { attempted: true, helpfulnessRating: 5 },
        loading: false,
        saving: false,
        statusMessage: cnFeedback.outcome.saved,
        errorMessage: "",
        onAttemptedChange: () => undefined,
        onRatingChange: () => undefined,
        onSubmit: () => undefined,
      }),
    );
    expect(attemptedFormHtml).not.toContain(
      cnFeedback.outcome.ratingDisabledHint,
    );
    expect(attemptedFormHtml).toContain('role="status"');
    expect(attemptedFormHtml).toContain(cnFeedback.outcome.saved);
    expect(attemptedFormHtml).toContain(cnFeedback.outcome.ratingOptions[5]);
  });

  it("keeps feedback component isolated from runtime server/Firebase modules and hardcoded Chinese copy", () => {
    const feedbackSource = readFileSync(
      "src/features/china-journal/feedback.tsx",
      "utf8",
    );
    // Only type-only import from @/server/ is allowed.
    const runtimeServerImport = /import\s+(?!type\s)[^;]*["']@\/server\//.test(
      feedbackSource,
    );
    expect(runtimeServerImport).toBe(false);
    expect(feedbackSource).not.toContain("firebase");
    // No hardcoded CJK characters in component/business logic.
    expect(/[\u4e00-\u9fff]/.test(feedbackSource)).toBe(false);

    const panelSource = readFileSync(
      "src/features/china-journal/panel.tsx",
      "utf8",
    );
    expect(panelSource).toContain("revision={entry.revision}");
  });
});
