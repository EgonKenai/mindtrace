import { chinaFeedbackRoute } from "@/server/journal/china-feedback-http";
export const runtime = "nodejs";
export async function POST(request: Request) {
  return chinaFeedbackRoute(request, false);
}
