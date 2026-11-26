import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import {
  chinaPageAccess,
  type ChinaPage,
} from "@/server/auth/china/page-access";
import { sessionCookie } from "@/server/auth/china/security";
import { ChinaAuthPanel } from "./panel";
export async function ChinaPageView({ mode }: { mode: ChinaPage }) {
  const result = await chinaPageAccess(
    mode,
    (await cookies()).get(sessionCookie)?.value,
  );
  if (result.kind === "disabled") notFound();
  if (result.kind === "redirect") redirect(result.to);
  return <ChinaAuthPanel mode={mode} />;
}
