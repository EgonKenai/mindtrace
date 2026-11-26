import { readFileSync } from "node:fs";
import { runInThisContext } from "node:vm";
import ts from "typescript";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => vi.unstubAllEnvs());

it("separately compiled Node modules share only an explicitly installed PID-bound registration", () => {
  vi.stubEnv("AUTH_PROVIDER", "cloudbase");
  vi.stubEnv("DATA_BACKEND", "postgres");
  vi.stubEnv("MINDTRACE_CN_LOCAL_TEST", "1");
  const source = readFileSync("src/server/auth/china/local-runtime.ts", "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  type Copy = {
    installChinaLocalRuntime(value: unknown): () => void;
    getChinaLocalRuntime(): unknown;
    chinaRuntimeProof(): string | null;
  };
  const load = (): Copy => {
    const exports = {};
    const wrapper = runInThisContext(
      `(function(exports,require){${compiled}\n})`,
    ) as (exports: object, require: (id: string) => object) => void;
    wrapper(exports, (id) => {
      if (id !== "server-only")
        throw new Error("UNEXPECTED_RUNTIME_DEPENDENCY");
      return {};
    });
    return exports as Copy;
  };
  const launcher = load(),
    routeBundle = load();
  // Shape-only sentinel: no token, key, database, HTTP transport or real provider.
  const sentinel = {
    flow: { service: { config: { provider: "cloudbase" } } },
    origin: "https://127.0.0.1:9443",
    recordConsent: () => Promise.resolve(),
  };
  const remove = launcher.installChinaLocalRuntime(sentinel);
  try {
    expect(launcher.getChinaLocalRuntime()).toBe(sentinel);
    expect(routeBundle.getChinaLocalRuntime()).toBe(sentinel);
    expect(routeBundle.chinaRuntimeProof()).toBe(launcher.chinaRuntimeProof());
    vi.stubEnv("NODE_ENV", "production");
    expect(routeBundle.getChinaLocalRuntime()).toBeNull();
  } finally {
    remove();
  }
});
