import "server-only";
import type { ChinaFeedbackService } from "@/server/journal/china-feedback";
import type { ChinaDeletionRuntimeConfig } from "@/server/deletion/china-deletion-http";
import type { ChinaExportRuntimeConfig } from "@/server/export/china-export-http";
import type { ChinaLongTermRuntimeConfig } from "@/server/long-term/china-http";
import type { ChinaMonthlyReportRuntimeConfig } from "@/server/reports/china-monthly-report-http";
import type { createIsolatedChinaAuth } from "./factory";
import type { AccountRepository } from "@/server/data/contracts/account";
import type { JournalRepository } from "@/server/data/contracts/journal";
export type ChinaLocalRuntime = {
  feedback?: ChinaFeedbackService;
  flow: ReturnType<typeof createIsolatedChinaAuth>;
  origin: string;
  recordConsent: AccountRepository["recordConsent"];
  journal?: {
    repository: JournalRepository;
    accounts: Pick<AccountRepository, "get">;
  };
  longTerm?: ChinaLongTermRuntimeConfig;
  monthlyReports?: ChinaMonthlyReportRuntimeConfig;
  deletion?: ChinaDeletionRuntimeConfig;
  export?: ChinaExportRuntimeConfig;
};
const slot = Symbol.for("mindtrace.cn.closed-runtime.v2");
type Registration = {
  pid: number;
  runtime: ChinaLocalRuntime;
  identity: string;
};
type TestProcess = NodeJS.Process & { [slot]?: Registration };
const registry = () => process as TestProcess;
function allowed(env: NodeJS.ProcessEnv) {
  return (
    env.NODE_ENV === "test" &&
    env.AUTH_PROVIDER === "cloudbase" &&
    env.DATA_BACKEND === "postgres" &&
    env.MINDTRACE_CN_LOCAL_TEST === "1"
  );
}
// Not an HTTP installer. Only the closed, same-process test harness may call it.
export function installChinaLocalRuntime(value: ChinaLocalRuntime): () => void {
  const url = new URL(value.origin);
  if (
    !allowed(process.env) ||
    url.protocol !== "https:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    url.origin !== value.origin ||
    value.flow.service.config.provider !== "cloudbase"
  )
    throw new Error("CN_LOCAL_RUNTIME_REJECTED");
  if (registry()[slot]) throw new Error("CN_LOCAL_RUNTIME_ALREADY_INSTALLED");
  const registration = Object.freeze({
    pid: process.pid,
    runtime: value,
    identity: globalThis.crypto.randomUUID(),
  });
  Object.defineProperty(registry(), slot, {
    value: registration,
    configurable: true,
  });
  return () => {
    if (registry()[slot] === registration) delete registry()[slot];
  };
}
export function getChinaLocalRuntime(): ChinaLocalRuntime | null {
  const registration = registry()[slot];
  return allowed(process.env) && registration?.pid === process.pid
    ? registration.runtime
    : null;
}
// Non-authentication diagnostics, never accepted as credentials or selectors.
export function chinaRuntimeProof(): string | null {
  return getChinaLocalRuntime()
    ? `${process.pid}:${registry()[slot]!.identity}`
    : null;
}
