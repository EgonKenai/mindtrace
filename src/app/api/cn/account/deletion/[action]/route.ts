import { chinaRuntimeProof } from "@/server/auth/china/local-runtime";
import { chinaAccountDeletionRoute } from "@/server/deletion/china-deletion-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ action: string }> },
) {
  const response = await chinaAccountDeletionRoute(
    request,
    (await context.params).action,
  );
  const proof = chinaRuntimeProof();
  if (proof) response.headers.set("x-mindtrace-test-runtime", proof);
  return response;
}
