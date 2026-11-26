import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      const base = path.join(process.cwd(), "src", specifier.slice(2));
      const resolved = [base, `${base}.ts`, path.join(base, "index.ts")].find(
        (candidate) => existsSync(candidate),
      );
      if (resolved)
        return { shortCircuit: true, url: pathToFileURL(resolved).href };
    }
    return nextResolve(specifier, context);
  },
});
const started = performance.now();
let currentId: string | null = null;
function log(event: {
  stage: string;
  testId: string | null;
  elapsedMs: number;
  errorCategory: string | null;
  statusCode: number | null;
}) {
  currentId = event.testId;
  console.info(`[MindTrace Firestore Diagnostic] ${JSON.stringify(event)}`);
}
const watchdog = setTimeout(() => {
  log({
    stage: "cleanup_unconfirmed",
    testId: currentId,
    elapsedMs: Math.round(performance.now() - started),
    errorCategory: "execution_deadline",
    statusCode: 4,
  });
  process.exit(1);
}, 60000);
try {
  const args = process.argv.slice(2);
  const live = args.includes("--live");
  const project = args
    .find((arg) => arg.startsWith("--confirm-project="))
    ?.slice("--confirm-project=".length);
  const invalid = args.some(
    (arg) =>
      !["--live", "--offline", "--authorize-firestore-crud"].includes(arg) &&
      !arg.startsWith("--confirm-project="),
  );
  if (
    invalid ||
    (live && args.includes("--offline")) ||
    (!live && args.some((arg) => arg !== "--offline"))
  )
    throw new Error();
  if (
    live &&
    (process.env.CI ||
      !args.includes("--authorize-firestore-crud") ||
      !project ||
      project !== process.env.FIREBASE_PROJECT_ID ||
      project.startsWith("demo-") ||
      project === "mindtrace-demo" ||
      process.env.FIRESTORE_EMULATOR_HOST ||
      process.env.FIREBASE_AUTH_EMULATOR_HOST ||
      process.env.FIRESTORE_HOST ||
      process.env.GOOGLE_CLOUD_FIRESTORE_EMULATOR_ADDRESS)
  )
    throw new Error();
  const runnerPath = pathToFileURL(
    path.join(process.cwd(), "scripts/firestore-diagnostic-runner.ts"),
  ).href;
  const runner = (await import(
    runnerPath
  )) as typeof import("./firestore-diagnostic-runner");
  let client: import("./firestore-diagnostic-runner").DiagnosticClient;
  if (live) {
    const adminPath = pathToFileURL(
      path.join(process.cwd(), "src/server/firebase/admin.ts"),
    ).href;
    const { getAdminFirestore } = (await import(
      adminPath
    )) as typeof import("../src/server/firebase/admin");
    // This import/initialization is unreachable in the default offline mode.
    const db = getAdminFirestore();
    client = {
      doc(documentPath) {
        const ref = db.doc(documentPath);
        return {
          create: (data) => ref.create(data),
          get: () => ref.get(),
          update: (data) => ref.update(data),
          delete: () => ref.delete(),
        };
      },
    };
  } else client = runner.createOfflineDiagnosticClient();
  const result = await runner.runFirestoreDiagnostic(client, log);
  process.exitCode = result.passed ? 0 : 1;
} catch {
  log({
    stage: "preflight_failed",
    testId: currentId,
    elapsedMs: Math.round(performance.now() - started),
    errorCategory: "configuration_or_arguments_invalid",
    statusCode: null,
  });
  process.exitCode = 1;
} finally {
  clearTimeout(watchdog);
}
// End this one-off process even if an SDK transport still has open handles.
process.exit(process.exitCode ?? 1);
