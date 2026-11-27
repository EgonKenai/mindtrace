import { chinaPlansRoute } from "@/server/long-term/china-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ action: string }> },
) {
  return chinaPlansRoute(request, (await context.params).action);
}
