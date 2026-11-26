import { chinaJournalRoute } from "@/server/journal/china-http";
export const runtime = "nodejs";
export async function POST(request: Request) {
  return chinaJournalRoute(request, "statistics");
}
