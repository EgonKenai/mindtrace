import "server-only";
import { consentSubmissionSchema } from "@/lib/validation/consent";
import { readChinaAuthJson } from "./body";
import { cookie, inspectChinaRequestOrigin, sessionCookie } from "./security";
import { resolveChinaRuntime } from "@/server/china-runtime/web-runtime";
// CSRF is checked by the existing handler before this callback is invoked.
export async function chinaRoute(
  request: Request,
  action: string,
): Promise<Response> {
  const fail = (status: number) =>
    Response.json(
      { error: "AUTHENTICATION_UNAVAILABLE" },
      { status, headers: { "Cache-Control": "no-store" } },
    );
  let runtime;
  try {
    runtime = resolveChinaRuntime();
  } catch {
    return fail(503);
  }
  if (!runtime) return fail(404);
  try {
    const originCheck = inspectChinaRequestOrigin(request, runtime.origin);
    if (!originCheck.matched) {
      console.warn(
        "[MindTrace China Auth Route]",
        JSON.stringify({
          event: "auth_route_rejected",
          action,
          rejectReason: originCheck.rejectReason,
          requestUrlOrigin: originCheck.requestUrlOrigin,
          requestUrlHost: originCheck.requestUrlHost,
          hasOriginHeader: originCheck.hasOriginHeader,
          originHeaderMatches: originCheck.originHeaderMatches,
          secFetchSite: originCheck.secFetchSite,
          hasXForwardedProto: originCheck.hasXForwardedProto,
          hasCfVisitor: originCheck.hasCfVisitor,
          hasXForwardedHost: originCheck.hasXForwardedHost,
          hasHostHeader: originCheck.hasHostHeader,
          hostIsLoopback: originCheck.hostIsLoopback,
        }),
      );
      return fail(400);
    }
    if (action === "consent") {
      // Reuse touch's Origin/CSRF/session validation without trusting a UID.
      const verified = await runtime.flow.handlers.touch(request);
      if (!verified.ok) return verified;
      const input = consentSubmissionSchema
        .strict()
        .parse(await readChinaAuthJson(request));
      const access = await runtime.flow.service.access(
        cookie(request, sessionCookie),
      );
      await runtime.recordConsent(access.scope, input);
      return Response.json(
        { hasProductAccess: true },
        { headers: { "Cache-Control": "no-store" } },
      );
    }
    const handlers = runtime.flow.handlers;
    if (
      action !== "begin" &&
      action !== "send" &&
      action !== "verify" &&
      action !== "session" &&
      action !== "touch" &&
      action !== "logout"
    )
      return fail(404);
    return await handlers[action](request);
  } catch {
    console.warn(
      "[MindTrace China Auth Route]",
      JSON.stringify({
        event: "auth_route_rejected",
        action,
        rejectReason: "unexpected_route_exception",
      }),
    );
    return fail(400);
  }
}
