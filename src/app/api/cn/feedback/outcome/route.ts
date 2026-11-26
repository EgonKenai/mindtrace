import { chinaFeedbackOutcomeRoute } from "@/server/journal/china-feedback-http";

export const runtime = "nodejs";

export async function GET(request: Request) {
  return chinaFeedbackOutcomeRoute(request);
}

export async function POST(request: Request) {
  return chinaFeedbackOutcomeRoute(request);
}
