import { notFound } from "next/navigation";
import { chinaRuntimeProof } from "@/server/auth/china/local-runtime";
import { resolveChinaRuntime } from "@/server/china-runtime/web-runtime";
import { ChinaNavLink, ChinaNavStateSync } from "@/features/china-public/nav";
import { ChinaThemeSync } from "@/features/china-public/theme";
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
  let target: "/cn/auth/overview" | "/cn/auth/onboarding" | null = null;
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
  const navState = target
    ? {
        target,
        hasJournal: Boolean(runtime.journal),
        hasLongTerm: Boolean(runtime.longTerm),
        hasMonthlyReports: Boolean(runtime.monthlyReports),
      }
    : null;
  return (
    <main lang="zh-CN" className="page-shell auth-shell">
      <meta name="mindtrace-test-runtime" content={chinaRuntimeProof() ?? ""} />
      <ChinaThemeSync />
      <ChinaNavStateSync state={navState} />
      <header>
        <strong>{t.brand}</strong>
        <nav aria-label={t.brand}>
          {target ? (
            <>
              {target === "/cn/auth/overview" && runtime.journal && (
                <>
                  <ChinaNavLink href="/cn/auth/today">{j.today}</ChinaNavLink>
                  <ChinaNavLink
                    href="/cn/auth/history"
                    matchPrefix="/cn/auth/entries/"
                  >
                    {j.history}
                  </ChinaNavLink>
                  <ChinaNavLink href="/cn/auth/trends">{j.trends}</ChinaNavLink>
                  {runtime.longTerm && (
                    <ChinaNavLink href="/cn/auth/plans">
                      {p.navTitle}
                    </ChinaNavLink>
                  )}
                  {runtime.monthlyReports && (
                    <ChinaNavLink href="/cn/auth/reports/30-day">
                      {r.navTitle}
                    </ChinaNavLink>
                  )}
                </>
              )}
              <ChinaNavLink href={target}>{t.personal}</ChinaNavLink>
            </>
          ) : (
            <>
              <ChinaNavLink href="/cn/auth/login">{t.login}</ChinaNavLink>
              <ChinaNavLink href="/cn/auth/register">{t.register}</ChinaNavLink>
            </>
          )}
        </nav>
      </header>
      {children}
      <footer className="cn-auth-footer" role="contentinfo">
        <nav aria-label={pub.footerNavAriaLabel}>
          <ChinaNavLink href="/cn/safety">{pub.nav.safety}</ChinaNavLink>
          <span className="cn-auth-footer-sep" aria-hidden="true">
            ·
          </span>
          <ChinaNavLink href="/cn/privacy">{pub.nav.privacy}</ChinaNavLink>
        </nav>
      </footer>
    </main>
  );
}
