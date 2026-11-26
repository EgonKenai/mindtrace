import { chinaJournalRoute } from "@/server/journal/china-http";
export const runtime = "nodejs";
export async function POST(
  request: Request,
  context: { params: Promise<{ action: string }> },
) {
  return chinaJournalRoute(request, (await context.params).action);
}
