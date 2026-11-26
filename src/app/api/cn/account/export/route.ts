import { chinaRuntimeProof } from "@/server/auth/china/local-runtime";
import { chinaAccountExportRoute } from "@/server/export/china-export-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const response = await chinaAccountExportRoute(request);
  const proof = chinaRuntimeProof();
  if (proof) response.headers.set("x-mindtrace-test-runtime", proof);
  return response;
}
