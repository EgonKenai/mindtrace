import { chinaMonthlyReportRoute } from "@/server/reports/china-monthly-report-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return chinaMonthlyReportRoute(request);
}

export async function POST(request: Request) {
  return chinaMonthlyReportRoute(request);
}
