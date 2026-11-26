import { chinaRoute } from "@/server/auth/china/route-adapter";
import { chinaRuntimeProof } from "@/server/auth/china/local-runtime";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(
  request: Request,
  { params }: { params: Promise<{ action: string }> },
) {
  const response = await chinaRoute(request, (await params).action);
  const proof = chinaRuntimeProof();
  if (proof) response.headers.set("x-mindtrace-test-runtime", proof);
  return response;
}
