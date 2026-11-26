import "server-only";
import { z } from "zod";
import { readChinaJournalBody } from "./china-http";
import { resolveChinaRuntime } from "@/server/china-runtime/web-runtime";
import { cookie, sessionCookie } from "@/server/auth/china/security";
const query = z.object({ entryId: z.string().min(1).max(128) }).strict();
export async function chinaFeedbackRoute(request: Request, generate: boolean) {
  const json = (data: unknown, status = 200) =>
    Response.json(data, {
      status,
      headers: { "Cache-Control": "private, no-store", Vary: "Cookie" },
    });
  let runtime;
  try {
    runtime = resolveChinaRuntime();
  } catch {
    return json({ error: "FEEDBACK_UNAVAILABLE_OR_ACCESS_DENIED" }, 503);
  }
  if (!runtime?.feedback) return json({ error: "NOT_FOUND" }, 404);
  try {
    const handle = cookie(request, sessionCookie);
    runtime.flow.security.verify(request, handle, "session");
    const { entryId } = query.parse(await readChinaJournalBody(request));
    return json({
      data: await runtime.feedback.run(handle, entryId, generate),
    });
  } catch {
    return json({ error: "FEEDBACK_UNAVAILABLE_OR_ACCESS_DENIED" }, 403);
  }
}
