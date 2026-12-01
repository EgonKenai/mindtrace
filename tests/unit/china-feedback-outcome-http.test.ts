import { describe, expect, it, vi } from "vitest";

import {
  ChinaRequestSecurity,
  opaque,
  sessionCookie,
} from "@/server/auth/china/security";
import { handleChinaFeedbackOutcome } from "@/server/journal/china-feedback-http";

const PUBLIC_ORIGIN = "https://preview.trycloudflare.com";
const SESSION_HANDLE = opaque();

function makeSecurity() {
  return new ChinaRequestSecurity(
    PUBLIC_ORIGIN,
    "test-deploy",
    Buffer.alloc(32, 7),
  );
}

describe("China feedback outcome HTTP reverse-proxy origin verification (offline)", () => {
  it("accepts POST /api/cn/feedback/outcome with rating 4 behind cloudflared loopback HTTPS proxy", async () => {
    const security = makeSecurity();
    const csrf = security.csrf(SESSION_HANDLE, "session");
    const recordSuggestionOutcome = vi.fn(async (_handle, input) => ({
      ...input,
      updatedAt: "2026-11-27T05:00:00.000Z",
    }));
    const listSuggestionOutcomes = vi.fn(async () => []);

    const request = new Request(
      "https://127.0.0.1:3000/api/cn/feedback/outcome",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: `${sessionCookie}=${SESSION_HANDLE}`,
          origin: PUBLIC_ORIGIN,
          "sec-fetch-site": "same-origin",
          "x-forwarded-proto": "https",
          "x-forwarded-host": "127.0.0.1:3000",
          "x-mindtrace-csrf": csrf,
        },
        body: JSON.stringify({
          entryId: "entry-proxy-1",
          revision: 1,
          suggestionIndex: 0,
          attempted: true,
          helpfulnessRating: 4,
        }),
      },
    );

    const response = await handleChinaFeedbackOutcome(request, {
      feedback: { recordSuggestionOutcome, listSuggestionOutcomes },
      security,
    });

    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      data?: { outcome?: { attempted: boolean; helpfulnessRating: number } };
    };
    expect(payload.data?.outcome?.attempted).toBe(true);
    expect(payload.data?.outcome?.helpfulnessRating).toBe(4);
    expect(recordSuggestionOutcome).toHaveBeenCalledTimes(1);
  });

  it("accepts GET /api/cn/feedback/outcome behind cloudflared HTTP loopback proxy without Origin header", async () => {
    const security = makeSecurity();
    const csrf = security.csrf(SESSION_HANDLE, "session");
    const recordSuggestionOutcome = vi.fn();
    const listSuggestionOutcomes = vi.fn(async () => [
      {
        entryId: "entry-proxy-1",
        revision: 1,
        suggestionIndex: 0 as const,
        attempted: true,
        helpfulnessRating: 4,
        updatedAt: "2026-11-27T05:00:00.000Z",
      },
    ]);

    const request = new Request(
      "http://127.0.0.1:3000/api/cn/feedback/outcome?entryId=entry-proxy-1&revision=1",
      {
        method: "GET",
        headers: {
          cookie: `${sessionCookie}=${SESSION_HANDLE}`,
          "sec-fetch-site": "same-origin",
          "x-forwarded-proto": "https",
          "x-forwarded-host": "preview.trycloudflare.com",
          "x-mindtrace-csrf": csrf,
        },
      },
    );

    const response = await handleChinaFeedbackOutcome(request, {
      feedback: { recordSuggestionOutcome, listSuggestionOutcomes },
      security,
    });

    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      data?: { outcomes?: Array<{ helpfulnessRating: number }> };
    };
    expect(payload.data?.outcomes?.[0]?.helpfulnessRating).toBe(4);
    expect(listSuggestionOutcomes).toHaveBeenCalledTimes(1);
  });

  it("still rejects cross-origin POST /api/cn/feedback/outcome with 400 INVALID_REQUEST", async () => {
    const security = makeSecurity();
    const csrf = security.csrf(SESSION_HANDLE, "session");
    const recordSuggestionOutcome = vi.fn();
    const listSuggestionOutcomes = vi.fn();

    const request = new Request(
      "https://evil.example/api/cn/feedback/outcome",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: `${sessionCookie}=${SESSION_HANDLE}`,
          origin: "https://evil.example",
          "sec-fetch-site": "cross-site",
          "x-mindtrace-csrf": csrf,
        },
        body: JSON.stringify({
          entryId: "entry-proxy-1",
          revision: 1,
          suggestionIndex: 0,
          attempted: true,
          helpfulnessRating: 4,
        }),
      },
    );

    const response = await handleChinaFeedbackOutcome(request, {
      feedback: { recordSuggestionOutcome, listSuggestionOutcomes },
      security,
    });

    expect(response.status).toBe(400);
    expect(recordSuggestionOutcome).not.toHaveBeenCalled();
  });
});
