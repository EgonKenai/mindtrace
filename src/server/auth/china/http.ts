import "server-only";
import { instantFromTimestamp } from "@/server/data/postgres/time";
import { AuthProviderError } from "../providers/contracts";
import { ChinaEmailAuthService } from "./service";
import { readChinaAuthJson } from "./body";
import {
  ChinaAuthError,
  ChinaRequestSecurity,
  cookie,
  opaque,
  preloginCookie,
  sessionCookie,
  setCookie,
} from "./security";

// Runtime integration must supply authenticated proxy/peer metadata. There is
// deliberately no X-Forwarded-For parser or permissive fallback in this module.
export type TrustedNetworkResolver = (request: Request) => Promise<string>;
export function createChinaAuthHandlers(
  service: ChinaEmailAuthService,
  security: ChinaRequestSecurity,
  network: TrustedNetworkResolver,
) {
  const json = (data: unknown, status = 200, cookies: string[] = []) => {
    const headers = new Headers({
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      Pragma: "no-cache",
    });
    for (const value of cookies) headers.append("Set-Cookie", value);
    return new Response(JSON.stringify(data), { status, headers });
  };
  const protect =
    (action: (request: Request) => Promise<Response>) =>
    async (request: Request) => {
      try {
        security.requireOrigin(request);
        if (request.method !== "POST") throw new ChinaAuthError("INVALID");
        return await action(request);
      } catch (error) {
        const limited =
          (error instanceof AuthProviderError &&
            error.code === "AUTH_RATE_LIMITED") ||
          (error instanceof ChinaAuthError && error.code === "RATE_LIMITED");
        // Account existence, wrong OTP, provider bodies and internal faults share one text.
        return json({ error: "AUTHENTICATION_FAILED" }, limited ? 429 : 400);
      }
    };
  const body = readChinaAuthJson;
  return Object.freeze({
    // Isolated handlers only: no src/app route imports or mounts these functions.
    begin: protect(async () => {
      const h = opaque();
      return json({ csrf: security.csrf(h, "prelogin") }, 200, [
        setCookie(preloginCookie, h, 600),
      ]);
    }),
    send: protect(async (request) => {
      const h = cookie(request, preloginCookie);
      security.verify(request, h, "prelogin");
      return json(
        await service.send(
          await body(request),
          h,
          await network(request),
          request.signal,
        ),
      );
    }),
    verify: protect(async (request) => {
      const h = cookie(request, preloginCookie);
      security.verify(request, h, "prelogin");
      const result = await service.finish(
        await body(request),
        h,
        await network(request),
        request.signal,
      );
      const age = Math.max(
        0,
        Math.min(
          604800,
          instantFromTimestamp(result.session.absoluteExpiresAt).seconds -
            Math.floor(Date.now() / 1000),
        ),
      );
      return json(
        { authenticated: true, csrf: security.csrf(result.handle, "session") },
        200,
        [
          setCookie(sessionCookie, result.handle, age),
          setCookie(preloginCookie, "", 0),
        ],
      );
    }),
    // POST+Origin and CSRF for all isolated operations, including status reads.
    session: protect(async (request) => {
      const h = cookie(request, sessionCookie);
      // Bootstrap new CSRF only after same-origin session verification.
      const access = await service.access(h);
      return json({
        authenticated: true,
        hasProductAccess: access.hasProductAccess,
        hasAiAccess: access.hasAiAccess,
        csrf: security.csrf(h, "session"),
      });
    }),
    touch: protect(async (request) => {
      const h = cookie(request, sessionCookie);
      security.verify(request, h, "session");
      await service.access(h, true);
      return json({ authenticated: true });
    }),
    logout: protect(async (request) => {
      const h = cookie(request, sessionCookie);
      security.verify(request, h, "session");
      await service.logout(h);
      return json({ authenticated: false }, 200, [
        setCookie(sessionCookie, "", 0),
      ]);
    }),
  });
}
