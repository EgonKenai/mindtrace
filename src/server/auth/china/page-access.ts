import "server-only";
import { resolveChinaRuntime } from "@/server/china-runtime/web-runtime";
export type ChinaPage = "login" | "register" | "onboarding" | "overview";
export async function chinaPageAccess(page: ChinaPage, handle?: string) {
  let runtime;
  try {
    runtime = resolveChinaRuntime();
  } catch {
    return { kind: "disabled" as const };
  }
  if (!runtime) return { kind: "disabled" as const };
  let access: Awaited<ReturnType<typeof runtime.flow.service.access>> | null =
    null;
  if (handle) {
    try {
      access = await runtime.flow.service.access(handle);
    } catch {
      access = null;
    }
  }
  if (!access)
    return page === "login" || page === "register"
      ? { kind: "allowed" as const, authenticated: false }
      : { kind: "redirect" as const, to: "/cn/auth/login" };
  const target = access.hasProductAccess
    ? "/cn/auth/overview"
    : "/cn/auth/onboarding";
  if (
    (page === "overview" && !access.hasProductAccess) ||
    (page !== "onboarding" && page !== "overview") ||
    (page === "onboarding" && access.hasProductAccess)
  )
    return { kind: "redirect" as const, to: target };
  return { kind: "allowed" as const, authenticated: true };
}
