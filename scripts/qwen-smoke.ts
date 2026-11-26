import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const rootDir = process.cwd();
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      const base = path.join(rootDir, "src", specifier.slice(2));
      const resolved = [base, `${base}.ts`, path.join(base, "index.ts")].find(
        (candidate) => existsSync(candidate),
      );
      if (resolved) {
        return { shortCircuit: true, url: pathToFileURL(resolved).href };
      }
    }
    return nextResolve(specifier, context);
  },
});

const report = {
  providerCalled: false,
  requestSucceeded: false,
  schemaPassed: false,
  safetyPassed: false,
  fallbackUsed: true,
  failureKind: null as string | null,
  policyDecision: "safe_fallback",
  reasonCodes: [] as string[],
};

async function run(): Promise<void> {
  if (process.env.CI) {
    report.failureKind = "local_only";
    report.reasonCodes = ["local_only"];
    return;
  }
  if (
    process.env.AI_PROVIDER !== "qwen" ||
    ["QWEN_API_KEY", "QWEN_MODEL", "QWEN_BASE_URL"].some(
      (name) => !process.env[name]?.trim(),
    )
  ) {
    report.failureKind = "provider_not_configured";
    report.reasonCodes = ["provider_not_configured"];
    return;
  }

  async function load<T>(modulePath: string): Promise<T> {
    return (await import(
      pathToFileURL(path.join(rootDir, modulePath)).href
    )) as T;
  }
  const { QwenAiFeedbackProvider } = await load<
    typeof import("../src/server/ai/qwen-provider")
  >("src/server/ai/qwen-provider.ts");
  const { buildAiFeedbackProviderInputFromFields } = await load<
    typeof import("../src/server/ai/input")
  >("src/server/ai/input.ts");
  const { routeFeedbackSafety } = await load<
    typeof import("../src/server/ai/policy")
  >("src/server/ai/policy.ts");
  const { validateProviderOutput } = await load<
    typeof import("../src/server/ai/output-validation")
  >("src/server/ai/output-validation.ts");
  const { getServerEnv } =
    await load<typeof import("../src/server/env")>("src/server/env.ts");
  const env = getServerEnv();
  const note = "虚构测试：今天完成了学习任务，下午有点累，晚上准备早点休息。";
  const policy = routeFeedbackSafety(note);
  if (policy.decision !== "allow_generation") {
    report.failureKind = "input_safety_redirect";
    report.reasonCodes = [...policy.reasonCodes];
    return;
  }

  const controller = new AbortController();
  let timedOut = false;
  const provider = new QwenAiFeedbackProvider({
    apiKey: env.QWEN_API_KEY!,
    baseUrl: env.QWEN_BASE_URL!,
    model: env.QWEN_MODEL!,
    fetcher: async (input, init) => {
      // The adapter may retry in production; this smoke sends only one request.
      if (report.providerCalled) throw new Error("SMOKE_SINGLE_ATTEMPT");
      report.providerCalled = true;
      return fetch(input, init);
    },
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const output = await Promise.race([
      provider.generateFeedback(
        buildAiFeedbackProviderInputFromFields(
          {
            mood: 6,
            stress: 5,
            energy: 4,
            sleepHours: 6.5,
            sleepQuality: 5,
            eventTags: ["study", "sleep"],
            note,
          },
          "zh-CN",
        ),
        { signal: controller.signal },
      ),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          controller.abort();
          reject(new Error("SMOKE_TIMEOUT"));
        }, env.GEMINI_PROVIDER_TIMEOUT_MS);
      }),
    ]);
    const validation = validateProviderOutput(output, note);
    report.schemaPassed = validation.success || validation.reason !== "invalid";
    if (!validation.success) {
      report.failureKind =
        validation.reason === "invalid"
          ? "schema_validation_failed"
          : "output_safety_rejected";
      report.reasonCodes = validation.reasonCodes;
      return;
    }
    report.safetyPassed = true;
    report.requestSucceeded = true;
    report.fallbackUsed = false;
    report.policyDecision = "allow_generation";
    report.reasonCodes = [...policy.reasonCodes];
  } catch {
    report.failureKind = timedOut ? "provider_timeout" : "provider_unavailable";
    report.reasonCodes = [report.failureKind];
  } finally {
    clearTimeout(timer);
  }
}

try {
  await run();
} catch {
  report.failureKind = "provider_unavailable";
  report.reasonCodes = ["provider_unavailable"];
}
console.log(JSON.stringify(report));
process.exitCode = report.requestSucceeded ? 0 : 1;
