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
    // Node's direct TypeScript execution needs explicit extensions for runner imports.
    if (specifier === "./firestore-diagnostic-runner")
      return nextResolve("./firestore-diagnostic-runner.ts", context);
    return nextResolve(specifier, context);
  },
});
function log(record: {
  elapsedMs: number;
  errorCategory: string;
  statusCode: number | null;
  documentExists: boolean | null;
}) {
  console.info(JSON.stringify(record));
}
const started = performance.now();
const watchdog = setTimeout(() => {
  log({
    elapsedMs: Math.round(performance.now() - started),
    errorCategory: "execution_deadline",
    statusCode: 4,
    documentExists: null,
  });
  process.exit(1);
}, 35000);
try {
  const runnerPath = pathToFileURL(
    path.join(process.cwd(), "scripts/firestore-readonly-runner.ts"),
  ).href;
  const runner = (await import(
    runnerPath
  )) as typeof import("./firestore-readonly-runner");
  const mode = runner.authorizeReadOnly(process.argv.slice(2), process.env);
  let probe: import("./firestore-readonly-runner").ReadOnlyProbe;
  if (mode === "live") {
    const adminPath = pathToFileURL(
      path.join(process.cwd(), "src/server/firebase/admin.ts"),
    ).href;
    const admin = (await import(
      adminPath
    )) as typeof import("../src/server/firebase/admin");
    const { getApp } = await import("firebase-admin/app");
    const db = admin.getAdminFirestore();
    probe = {
      async getAccessToken() {
        const credential = getApp().options.credential;
        if (!credential) throw { code: 16 };
        await credential.getAccessToken();
      },
      async readExists(documentPath) {
        if (
          !runner.HISTORICAL_DIAGNOSTIC_IDS.some(
            (id) => documentPath === `_mindtraceDiagnostics/${id}`,
          )
        )
          throw { code: 7 };
        return (await db.doc(documentPath).get()).exists;
      },
    };
  } else
    probe = {
      async getAccessToken() {},
      async readExists() {
        return false;
      },
    };
  const passed = await runner.probeReadOnly(
    probe,
    mode === "live"
      ? runner.HISTORICAL_DIAGNOSTIC_IDS
      : runner.OFFLINE_READ_IDS,
    log,
  );
  process.exitCode = passed ? 0 : 1;
} catch {
  log({
    elapsedMs: Math.round(performance.now() - started),
    errorCategory: "preflight_failed_fixed_ids_or_configuration_required",
    statusCode: null,
    documentExists: null,
  });
  process.exitCode = 1;
} finally {
  clearTimeout(watchdog);
}
process.exit(process.exitCode ?? 1);
