import { NextRequest, NextResponse } from "next/server";

import { demoReflectionRequestSchema } from "@/lib/validation/demo-feedback";
import { assertSameOrigin } from "@/server/http/origin";
import { apiErrorResponse, InvalidRequestError } from "@/server/http/responses";
import { demoRateLimiter } from "@/server/ai/demo-rate-limit";
import {
  createDemoDiagnostic,
  generateDemoReflection,
  logDemoDiagnostic,
} from "@/server/services/demo-feedback-service";

export const runtime = "nodejs";

const DEMO_REFLECTION_COOKIE = "mindtrace_demo_reflections";
const DEMO_REFLECTION_LIMIT = 3;
const DEMO_REFLECTION_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24;

function getDemoReflectionCount(request: NextRequest): number {
  const rawValue = request.cookies.get(DEMO_REFLECTION_COOKIE)?.value;
  const parsed = Number.parseInt(rawValue ?? "0", 10);

  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function setDemoReflectionCount(response: NextResponse, count: number): void {
  response.cookies.set(DEMO_REFLECTION_COOKIE, String(count), {
    httpOnly: true,
    maxAge: DEMO_REFLECTION_COOKIE_MAX_AGE_SECONDS,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
  });
}

async function handlePost(
  request: NextRequest,
  diagnostic: ReturnType<typeof createDemoDiagnostic>,
) {
  let release: (() => void) | null = null;
  try {
    assertSameOrigin(request);

    const currentCount = getDemoReflectionCount(request);

    if (currentCount >= DEMO_REFLECTION_LIMIT) {
      return NextResponse.json(
        {
          error: {
            code: "DEMO_LIMIT_REACHED",
          },
        },
        { status: 429 },
      );
    }

    release = demoRateLimiter.acquire();
    if (!release) {
      return NextResponse.json(
        { error: { code: "DEMO_LIMIT_REACHED" } },
        {
          status: 429,
          headers: { "Retry-After": "600", "Cache-Control": "no-store" },
        },
      );
    }
    if (!request.headers.get("content-type")?.includes("application/json")) {
      throw new InvalidRequestError();
    }
    const reader = request.body?.getReader();
    if (!reader) throw new InvalidRequestError();
    const chunks: Uint8Array[] = [];
    let size = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let rawBody: unknown;
    try {
      rawBody = await Promise.race([
        (async () => {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > 8192) throw new InvalidRequestError();
            chunks.push(value);
          }
          return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
        })(),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new InvalidRequestError()), 5000);
        }),
      ]);
    } catch {
      throw new InvalidRequestError();
    } finally {
      clearTimeout(timer);
      await reader.cancel().catch(() => {});
    }
    const body = demoReflectionRequestSchema.parse(rawBody);
    const reflection = await generateDemoReflection(body.note, body.locale, {
      diagnosticLogger: (completed) => Object.assign(diagnostic, completed),
    });
    const response = NextResponse.json(
      {
        data: {
          reflection,
          remaining: Math.max(0, DEMO_REFLECTION_LIMIT - currentCount - 1),
        },
      },
      { headers: { "Cache-Control": "no-store" } },
    );

    setDemoReflectionCount(response, currentCount + 1);

    return response;
  } catch (error) {
    return apiErrorResponse(error);
  } finally {
    release?.();
  }
}

export async function POST(request: NextRequest) {
  const startedAt = performance.now();
  const diagnostic = createDemoDiagnostic();
  try {
    const response = await handlePost(request, diagnostic);
    if (
      response.status >= 400 &&
      diagnostic.failureKind === "unexpected_error"
    ) {
      diagnostic.failureKind = "request_rejected";
      diagnostic.reasonCodes = [
        response.status === 429
          ? "DEMO_LIMIT_REACHED"
          : response.status === 403
            ? "INVALID_ORIGIN"
            : response.status === 400
              ? "INVALID_REQUEST"
              : "INTERNAL_ERROR",
      ];
    }
    return response;
  } finally {
    diagnostic.durationMs = Math.max(
      0,
      Math.round(performance.now() - startedAt),
    );
    logDemoDiagnostic(diagnostic);
  }
}
