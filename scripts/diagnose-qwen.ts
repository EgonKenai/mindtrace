import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = process.cwd();
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      const base = path.join(root, "src", specifier.slice(2));
      const resolved = [base, `${base}.ts`, path.join(base, "index.ts")].find(
        (candidate) => existsSync(candidate),
      );
      if (resolved)
        return { shortCircuit: true, url: pathToFileURL(resolved).href };
    }
    return nextResolve(specifier, context);
  },
});

try {
  const args = process.argv.slice(2);
  if (
    args.some((arg) => arg !== "--live" && arg !== "--offline") ||
    (args.includes("--live") && args.includes("--offline"))
  ) {
    console.log(JSON.stringify({ errorCategory: "invalid_arguments" }));
    process.exitCode = 1;
  } else {
    const modulePath = pathToFileURL(
      path.join(root, "scripts/diagnose-qwen-runner.ts"),
    ).href;
    const runner = (await import(
      modulePath
    )) as typeof import("./diagnose-qwen-runner");
    console.log(
      JSON.stringify({ configurationPresent: runner.configurationPresence() }),
    );
    const report = await runner.runQwenDiagnostics(args.includes("--live"));
    console.log(JSON.stringify(report));
    process.exitCode = report.passed ? 0 : 1;
  }
} catch {
  console.log(JSON.stringify({ errorCategory: "diagnostic_setup_failed" }));
  process.exitCode = 1;
}
