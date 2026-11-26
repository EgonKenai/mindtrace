import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { chinaPageAccess } from "@/server/auth/china/page-access";
import { getChinaLocalRuntime } from "@/server/auth/china/local-runtime";
import { sessionCookie } from "@/server/auth/china/security";
import { ChinaStatisticsPanel } from "@/features/china-journal/statistics-panel";
export default async function TrendsPage() {
  if (!getChinaLocalRuntime()?.journal) notFound();
  const access = await chinaPageAccess(
    "overview",
    (await cookies()).get(sessionCookie)?.value,
  );
  if (access.kind === "disabled") notFound();
  if (access.kind === "redirect") redirect(access.to);
  return <ChinaStatisticsPanel />;
}
