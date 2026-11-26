import {
  authorizeReadOnly,
  HISTORICAL_DIAGNOSTIC_IDS,
  probeReadOnly,
  type ReadOnlyProbe,
  type ReadOnlyRecord,
} from "./firestore-readonly-runner";

type Environment = Record<string, string | undefined>;
export interface ProbeResources {
  probe: ReadOnlyProbe;
  close(): Promise<void>;
}
interface Dependencies {
  env: Environment;
  open(): Promise<ProbeResources>;
  log(record: ReadOnlyRecord): void;
  stepMs?: number;
}

function authorize(event: unknown, env: Environment): "offline" | "live" {
  if (
    event === undefined ||
    (typeof event === "object" &&
      event !== null &&
      !Array.isArray(event) &&
      Object.keys(event).length === 0)
  )
    return "offline";
  if (typeof event !== "object" || event === null || Array.isArray(event))
    throw new Error("INVALID_EVENT");
  const input = event as Record<string, unknown>;
  if (Object.keys(input).length === 1 && input.mode === "offline")
    return "offline";
  if (
    Object.keys(input).sort().join(",") !==
      "authorizeRead,confirmProject,mode" ||
    input.mode !== "live-readonly" ||
    input.authorizeRead !== true ||
    input.confirmProject !== "mindtrace-prod" ||
    env.MINDTRACE_FIRESTORE_DIAGNOSTIC_ENABLED !== "true" ||
    env.MINDTRACE_DIAGNOSTIC_REGION !== "ap-shanghai" ||
    [env.TENCENTCLOUD_REGION, env.SCF_REGION].some(
      (region) => region !== undefined && region !== "ap-shanghai",
    ) ||
    !env.FIREBASE_CLIENT_EMAIL ||
    !env.FIREBASE_PRIVATE_KEY
  )
    throw new Error("INVALID_AUTHORIZATION");
  return authorizeReadOnly(
    [
      "--live-readonly",
      "--authorize-firestore-read",
      "--confirm-project=mindtrace-prod",
    ],
    env,
  );
}

async function bounded<T>(operation: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject({ code: 4 }), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function createCloudFunction(deps: Dependencies) {
  return async (event?: unknown) => {
    const started = performance.now();
    const records: ReadOnlyRecord[] = [];
    function emit(record: ReadOnlyRecord) {
      const safe = {
        elapsedMs: record.elapsedMs,
        errorCategory: record.errorCategory,
        statusCode: record.statusCode,
        documentExists: record.documentExists,
      };
      records.push(safe);
      try {
        deps.log(safe);
      } catch {
        /* Never expose logger errors. */
      }
    }
    let resources: ProbeResources | undefined;
    let success = false;
    let mode: "offline" | "live" = "offline";
    try {
      mode = authorize(event, deps.env);
      if (mode === "live") resources = await deps.open();
      const probe = resources?.probe ?? {
        async getAccessToken() {},
        async readExists() {
          return false;
        },
      };
      success = await probeReadOnly(
        probe,
        HISTORICAL_DIAGNOSTIC_IDS,
        emit,
        deps.stepMs ?? 10000,
      );
    } catch {
      emit({
        elapsedMs: Math.round(performance.now() - started),
        errorCategory: "preflight_failed",
        statusCode: null,
        documentExists: null,
      });
    } finally {
      if (resources) {
        try {
          await bounded(resources.close(), 3000);
        } catch {
          success = false;
          emit({
            elapsedMs: Math.round(performance.now() - started),
            errorCategory: "transport_cleanup_unconfirmed",
            statusCode: null,
            documentExists: null,
          });
        }
      }
    }
    // Diagnostic failure is a result, not a thrown invocation error that invites retries.
    return { mode, success, records };
  };
}

export async function openAdminProbe(
  env: Environment,
): Promise<ProbeResources> {
  const { cert, deleteApp, initializeApp } = await import("firebase-admin/app");
  const { getFirestore } = await import("firebase-admin/firestore");
  const credential = cert({
    projectId: env.FIREBASE_PROJECT_ID,
    clientEmail: env.FIREBASE_CLIENT_EMAIL,
    privateKey: env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, "\n"),
  });
  const app = initializeApp(
    { projectId: "mindtrace-prod", credential },
    "mindtrace-readonly-diagnostic",
  );
  try {
    const db = getFirestore(app);
    return {
      probe: {
        async getAccessToken() {
          await credential.getAccessToken();
        },
        async readExists(documentPath) {
          if (
            !HISTORICAL_DIAGNOSTIC_IDS.some(
              (id) => documentPath === `_mindtraceDiagnostics/${id}`,
            )
          )
            throw { code: 7 };
          return (await db.doc(documentPath).get()).exists;
        },
      },
      async close() {
        try {
          await db.terminate();
        } finally {
          await deleteApp(app);
        }
      },
    };
  } catch (error) {
    await deleteApp(app);
    throw error;
  }
}

// No HTTP server, CloudBase client SDK or business application imports.
export const main = createCloudFunction({
  env: process.env,
  open: () => openAdminProbe(process.env),
  log: (record) =>
    console.info("[MindTrace Firestore Readonly]", JSON.stringify(record)),
});
