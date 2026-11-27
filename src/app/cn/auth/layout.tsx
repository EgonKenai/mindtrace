import Link from "next/link";
import { notFound } from "next/navigation";
import { chinaRuntimeProof } from "@/server/auth/china/local-runtime";
import { resolveChinaRuntime } from "@/server/china-runtime/web-runtime";
import { cnAuth as t } from "@/i18n/messages/cn-auth";
import { cnJournal as j } from "@/i18n/messages/cn-journal";
import { cnLongTermPlans as p } from "@/i18n/messages/cn-long-term-plans";
import { cnMonthlyReport as r } from "@/i18n/messages/cn-monthly-report";
import { cnPublicPages as pub } from "@/i18n/messages/cn-public-pages";
import { cookies } from "next/headers";
import { sessionCookie } from "@/server/auth/china/security";
export const dynamic = "force-dynamic";
export default async function ChinaLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  let runtime;
  try {
    runtime = resolveChinaRuntime();
  } catch {
    notFound();
  }
  if (!runtime) notFound();
  let target: string | null = null;
  const handle = (await cookies()).get(sessionCookie)?.value;
  if (handle) {
    try {
      const access = await runtime.flow.service.access(handle);
      target = access.hasProductAccess
        ? "/cn/auth/overview"
        : "/cn/auth/onboarding";
    } catch {
      target = null;
    }
  }
  return (
    <main lang="zh-CN" className="page-shell auth-shell">
      <meta name="mindtrace-test-runtime" content={chinaRuntimeProof() ?? ""} />
      <header>
        <strong>{t.brand}</strong>
        <nav aria-label={t.brand}>
          {target ? (
            <>
              <Link href={target}>{t.continue}</Link>
              {target === "/cn/auth/overview" && runtime.journal && (
                <>
                  {" · "}
                  <Link href="/cn/auth/today">{j.today}</Link>
                  {" · "}
                  <Link href="/cn/auth/history">{j.history}</Link>
                  {" · "}
                  <Link href="/cn/auth/trends">{j.trends}</Link>
                  {runtime.longTerm && (
                    <>
                      {" · "}
                      <Link href="/cn/auth/plans">{p.navTitle}</Link>
                    </>
                  )}
                  {runtime.monthlyReports && (
                    <>
                      {" · "}
                      <Link href="/cn/auth/reports/30-day">{r.navTitle}</Link>
                    </>
                  )}
                </>
              )}
            </>
          ) : (
            <>
              <Link href="/cn/auth/login">{t.login}</Link>
              {" · "}
              <Link href="/cn/auth/register">{t.register}</Link>
            </>
          )}
          {" · "}
          <Link href="/cn/safety">{pub.nav.safety}</Link>
          {" · "}
          <Link href="/cn/privacy">{pub.nav.privacy}</Link>
        </nav>
      </header>
      {children}
    </main>
  );
}
