import { NextResponse, type NextRequest } from "next/server";

import {
  defaultLocale,
  isSupportedLocale,
  type AppLocale,
} from "@/i18n/config";

export function resolveRequestLocale(pathname: string): AppLocale {
  const routeLocale = pathname.split("/").filter(Boolean)[0] ?? "";
  return isSupportedLocale(routeLocale) ? routeLocale : defaultLocale;
}

export function proxy(request: NextRequest) {
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set(
    "x-mindtrace-public-demo",
    /^\/(zh-CN|en|ja|es|fr)\/demo\/?$/.test(request.nextUrl.pathname)
      ? "true"
      : "false",
  );
  requestHeaders.set(
    "x-mindtrace-locale",
    resolveRequestLocale(request.nextUrl.pathname),
  );

  return NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  });
}

export const config = {
  matcher: [
    "/",
    "/en/:path*",
    "/zh-CN/:path*",
    "/ja/:path*",
    "/es/:path*",
    "/fr/:path*",
  ],
};
