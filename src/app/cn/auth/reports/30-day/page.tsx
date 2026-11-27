import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";

import { ChinaMonthlyReportPanel } from "@/features/china-journal/monthly-report-panel";
import { chinaPageAccess } from "@/server/auth/china/page-access";
import { sessionCookie } from "@/server/auth/china/security";
import { resolveChinaRuntime } from "@/server/china-runtime/web-runtime";

export default async function ChinaMonthlyReportPage() {
  let runtime;
  try {
    runtime = resolveChinaRuntime();
  } catch {
    notFound();
  }
  if (!runtime?.monthlyReports) notFound();
  const access = await chinaPageAccess(
    "overview",
    (await cookies()).get(sessionCookie)?.value,
  );
  if (access.kind === "disabled") notFound();
  if (access.kind === "redirect") redirect(access.to);
  return <ChinaMonthlyReportPanel />;
}
