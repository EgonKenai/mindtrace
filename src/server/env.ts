import { z } from "zod";

const serverEnvSchema = z.object({
  FIREBASE_PROJECT_ID: z.string().min(1).default("mindtrace-demo"),
  APP_ORIGIN: z.url().default("http://localhost:3000"),
  AI_PROVIDER: z.enum(["gemini", "qwen"]).default("gemini"),
  GEMINI_API_KEY: z.string().trim().min(1).optional(),
  GEMINI_MODEL: z.string().trim().min(1).optional(),
  GEMINI_PROVIDER_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(1_000)
    .max(60_000)
    .default(30_000),
  QWEN_API_KEY: z.string().trim().min(1).optional(),
  QWEN_BASE_URL: z.url().optional(),
  QWEN_MODEL: z.string().trim().min(1).optional(),
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
});

export function getServerEnv() {
  return serverEnvSchema.parse({
    FIREBASE_PROJECT_ID:
      process.env.FIREBASE_PROJECT_ID ??
      process.env.GCLOUD_PROJECT ??
      "mindtrace-demo",
    APP_ORIGIN: process.env.APP_ORIGIN ?? "http://localhost:3000",
    AI_PROVIDER: process.env.AI_PROVIDER || undefined,
    GEMINI_API_KEY: process.env.GEMINI_API_KEY || undefined,
    GEMINI_MODEL: process.env.GEMINI_MODEL || undefined,
    GEMINI_PROVIDER_TIMEOUT_MS:
      process.env.GEMINI_PROVIDER_TIMEOUT_MS || undefined,
    QWEN_API_KEY: process.env.QWEN_API_KEY || undefined,
    QWEN_BASE_URL: process.env.QWEN_BASE_URL || undefined,
    QWEN_MODEL: process.env.QWEN_MODEL || undefined,
    NODE_ENV: process.env.NODE_ENV ?? "development",
  });
}
