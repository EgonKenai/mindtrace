import { classifyFirestoreError } from "./firestore-diagnostic-runner";

// User-confirmed historical diagnostic documents; never accept runtime path overrides.
export const HISTORICAL_DIAGNOSTIC_IDS: readonly string[] = Object.freeze([
  "c878d924-3006-4d17-aa9a-60edd1722acc",
  "81c8307f-0c8c-4704-9ac5-5f06199b9293",
]);
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const OFFLINE_READ_IDS = [
  "11111111-1111-4111-8111-111111111111",
  "22222222-2222-4222-8222-222222222222",
] as const;

export function authorizeReadOnly(
  args: string[],
  env: Record<string, string | undefined>,
): "offline" | "live" {
  if (args.length === 0 || (args.length === 1 && args[0] === "--offline"))
    return "offline";
  if (
    args.length !== 3 ||
    !args.includes("--live-readonly") ||
    !args.includes("--authorize-firestore-read") ||
    !args.includes("--confirm-project=mindtrace-prod")
  )
    throw new Error("INVALID_ARGUMENTS");
  if (
    env.FIREBASE_PROJECT_ID !== "mindtrace-prod" ||
    env.CI ||
    [
      "FIRESTORE_EMULATOR_HOST",
      "FIREBASE_AUTH_EMULATOR_HOST",
      "FIRESTORE_HOST",
      "GOOGLE_CLOUD_FIRESTORE_EMULATOR_ADDRESS",
    ].some((key) => env[key])
  )
    throw new Error("INVALID_CONFIGURATION");
  if (
    HISTORICAL_DIAGNOSTIC_IDS.length !== 2 ||
    new Set(HISTORICAL_DIAGNOSTIC_IDS).size !== 2 ||
    HISTORICAL_DIAGNOSTIC_IDS.some((id) => !uuid.test(id))
  )
    throw new Error("FIXED_IDS_REQUIRED");
  return "live";
}

export interface ReadOnlyProbe {
  getAccessToken(): Promise<unknown>;
  readExists(path: string): Promise<boolean>;
}
export interface ReadOnlyRecord {
  elapsedMs: number;
  errorCategory: string;
  statusCode: number | null;
  documentExists: boolean | null;
}
export async function probeReadOnly(
  probe: ReadOnlyProbe,
  ids: readonly string[],
  log: (record: ReadOnlyRecord) => void,
  timeoutMs = 10000,
) {
  if (
    ids.length !== 2 ||
    new Set(ids).size !== 2 ||
    ids.some((id) => !uuid.test(id))
  )
    throw new Error("INVALID_FIXED_IDS");
  let passed = true;
  async function step(action: () => Promise<unknown>, oauth: boolean) {
    const started = performance.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const value = await Promise.race([
        action(),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject({ code: 4 }), timeoutMs);
        }),
      ]);
      log({
        elapsedMs: Math.round(performance.now() - started),
        errorCategory: oauth ? "oauth_success" : "read_success",
        statusCode: null,
        documentExists: oauth ? null : value === true,
      });
      return true;
    } catch (error) {
      const safe = classifyFirestoreError(error);
      log({
        elapsedMs: Math.round(performance.now() - started),
        errorCategory: `${oauth ? "oauth" : "grpc_read"}_${safe.errorCategory}`,
        statusCode: safe.statusCode,
        documentExists: null,
      });
      passed = false;
      return false;
    } finally {
      clearTimeout(timer);
    }
  }
  if (!(await step(() => probe.getAccessToken(), true))) return false;
  for (const id of ids) {
    if (
      !(await step(
        () => probe.readExists(`_mindtraceDiagnostics/${id}`),
        false,
      ))
    )
      break;
  }
  return passed;
}
