import "server-only";

import { cookies } from "next/headers";

import { getMarketConfig } from "@/config/market";
import { chinaPageAccess } from "@/server/auth/china/page-access";
import { sessionCookie } from "@/server/auth/china/security";

export interface RootRedirectOptions {
  readonly getSessionHandle?: () => Promise<string | undefined>;
  readonly checkChinaAccess?: typeof chinaPageAccess;
}

/**
 * Resolves the server-side redirect target for the root path `/`.
 * Only when the explicit server deployment variable `APP_MARKET === "cn"`
 * does `/` route into the isolated China mainland namespace (`/cn` for
 * unauthenticated visitors, or directly to `/cn/auth/today` / `/cn/auth/onboarding`
 * when a valid session cookie is present).
 * Never switches markets based on IP address or browser language headers.
 */
export async function resolveRootRedirectPath(
  appMarket: string | undefined = process.env.APP_MARKET,
  options?: RootRedirectOptions,
): Promise<string> {
  if (appMarket === "cn") {
    const handle = options?.getSessionHandle
      ? await options.getSessionHandle()
      : (await cookies()).get(sessionCookie)?.value;
    if (handle) {
      const access = await (options?.checkChinaAccess ?? chinaPageAccess)(
        "login",
        handle,
      );
      if (access.kind === "redirect") {
        return access.to;
      }
    }
    return "/cn";
  }

  return `/${getMarketConfig(appMarket).defaultLocale}`;
}
