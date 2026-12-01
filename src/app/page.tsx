import { redirect } from "next/navigation";

import { resolveRootRedirectPath } from "@/server/root-redirect";

export const dynamic = "force-dynamic";

export default async function RootPage() {
  redirect(await resolveRootRedirectPath());
}
