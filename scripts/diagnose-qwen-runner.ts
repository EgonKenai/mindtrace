import { QwenAiFeedbackProvider } from "@/server/ai/qwen-provider";
import { buildAiFeedbackProviderInputFromFields } from "@/server/ai/input";
import { validateProviderOutput } from "@/server/ai/output-validation";
import { routeFeedbackSafety } from "@/server/ai/policy";
import { getServerEnv } from "@/server/env";

const note = "虚构测试：今天完成了学习任务，下午有点累，晚上准备早点休息。";
const keys = [
  "AI_PROVIDER",
  "QWEN_API_KEY",
  "QWEN_MODEL",
  "QWEN_BASE_URL",
] as const;

export function configurationPresence() {
  return Object.fromEntries(
    keys.map((key) => [key, Boolean(process.env[key]?.trim())]),
  );
}

async function diagnose(
  fetcher: typeof fetch,
  config: { apiKey: string; baseUrl: string; model: string },
) {
  const startedAt = performance.now();
  const result = {
    httpStatus: null as number | null,
    errorCategory: null as string | null,
    attempts: 0,
    durationMs: 0,
    requestSucceeded: false,
    schemaPassed: null as boolean | null,
    safetyPassed: null as boolean | null,
    reasonCodes: [] as string[],
  };
  const controller = new AbortController();
  const provider = new QwenAiFeedbackProvider({
    ...config,
    maxAttempts: 1,
    fetcher: async (url, init) => {
      if (result.attempts >= 1) throw new Error("SINGLE_REQUEST_LIMIT");
      result.attempts += 1;
      const response = await fetcher(url, { ...init, redirect: "error" });
      result.httpStatus = response.status;
      return response;
    },
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  try {
    const policy = routeFeedbackSafety(note);
    if (policy.decision !== "allow_generation") {
      result.errorCategory = "input_safety_redirect";
      return result;
    }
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
        {
          signal: controller.signal,
          timingLogger: {
            record(event) {
              if (event.stage === "qwen_request_failure")
                result.errorCategory = event.errorCategory ?? null;
            },
          },
        },
      ),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          controller.abort();
          reject(new Error("TIMEOUT"));
        }, 30000);
      }),
    ]);
    const validation = validateProviderOutput(output, note);
    result.schemaPassed = validation.success || validation.reason !== "invalid";
    result.safetyPassed = result.schemaPassed ? validation.success : null;
    if (!validation.success) {
      result.errorCategory =
        validation.reason === "invalid"
          ? "schema_validation_failed"
          : "output_safety_rejected";
      result.reasonCodes = validation.reasonCodes;
    } else result.requestSucceeded = true;
  } catch {
    result.errorCategory = timedOut
      ? "provider_timeout"
      : (result.errorCategory ?? "provider_unavailable");
  } finally {
    clearTimeout(timer);
    result.durationMs = Math.max(0, Math.round(performance.now() - startedAt));
  }
  return result;
}

export async function runQwenDiagnostics(
  live = false,
  liveFetcher: typeof fetch = fetch,
) {
  if (live) {
    if (process.env.CI)
      return {
        mode: "live",
        errorCategory: "local_only",
        passed: false,
        results: [],
      };
    if (
      process.env.AI_PROVIDER !== "qwen" ||
      keys.some((key) => !process.env[key]?.trim())
    ) {
      return {
        mode: "live",
        errorCategory: "missing_configuration",
        passed: false,
        results: [],
      };
    }
    try {
      const env = getServerEnv();
      const endpoint = new URL(env.QWEN_BASE_URL!);
      if (
        endpoint.protocol !== "https:" ||
        endpoint.username ||
        endpoint.password ||
        endpoint.search ||
        endpoint.hash
      )
        throw new Error();
      const result = await diagnose(liveFetcher, {
        apiKey: env.QWEN_API_KEY!,
        baseUrl: env.QWEN_BASE_URL!,
        model: env.QWEN_MODEL!,
      });
      return {
        mode: "live",
        passed: result.requestSucceeded,
        results: [result],
      };
    } catch {
      return {
        mode: "live",
        errorCategory: "invalid_configuration",
        passed: false,
        results: [],
      };
    }
  }
  const cases = [
    200,
    400,
    401,
    403,
    404,
    429,
    502,
    503,
    "network_error",
    "response_json_parse_error",
  ] as const;
  const results = [];
  for (const scenario of cases) {
    const result = await diagnose(
      async () => {
        if (scenario === "network_error")
          throw new Error("synthetic network failure");
        if (scenario === "response_json_parse_error")
          return new Response("synthetic invalid JSON", { status: 200 });
        return new Response(
          scenario === 200
            ? JSON.stringify({
                choices: [
                  {
                    finish_reason: "stop",
                    message: {
                      content: JSON.stringify({
                        reflection: "这一天可能适合一次温和的回顾。",
                        suggestions: [],
                      }),
                    },
                  },
                ],
              })
            : "synthetic HTTP error",
          { status: scenario },
        );
      },
      {
        apiKey: "fictional-offline-key",
        baseUrl: "https://offline.example.test/compatible-mode/v1",
        model: "fictional-offline-model",
      },
    );
    const expected =
      scenario === 200
        ? null
        : typeof scenario === "number"
          ? "http_error"
          : scenario;
    results.push({
      scenario,
      ...result,
      passed:
        result.attempts === 1 &&
        result.errorCategory === expected &&
        (scenario !== 200 || result.requestSucceeded),
    });
  }
  return {
    mode: "offline",
    passed: results.every((result) => result.passed),
    results,
  };
}
