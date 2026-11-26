import "server-only";
import { z } from "zod";
import { PostgresError } from "./errors";

const configurationSchema = z
  .object({
    role: z.enum(["application", "identity"]),
    host: z
      .string()
      .min(1)
      .max(253)
      .regex(/^[a-zA-Z0-9.:-]+$/),
    port: z.number().int().min(1).max(65535),
    database: z.string().min(1).max(63),
    user: z.string().min(1).max(63),
    password: z.string().min(1),
    tls: z.boolean(),
    max: z.number().int().min(1).max(20).default(4),
    connectionTimeoutMs: z.number().int().min(100).max(30000).default(5000),
    statementTimeoutMs: z.number().int().min(20).max(30000).default(5000),
    transactionTimeoutMs: z.number().int().min(100).max(60000).default(15000),
  })
  .strict()
  .refine((v) => v.tls || v.host === "127.0.0.1" || v.host === "::1", {
    message: "TLS_REQUIRED",
  });

export type PostgresConfig = Readonly<z.infer<typeof configurationSchema>>;
export type PoolRole = PostgresConfig["role"];

export function validatePostgresConfig(value: unknown): PostgresConfig {
  const parsed = configurationSchema.safeParse(value);
  if (!parsed.success) throw new PostgresError("configuration");
  return Object.freeze(parsed.data);
}

// Explicit server configuration only. Nothing is read or connected at module import.
export function readPostgresConfig(
  env: Readonly<Record<string, string | undefined>>,
  role: PoolRole,
): PostgresConfig {
  const prefix =
    role === "application" ? "MINDTRACE_PG_APP" : "MINDTRACE_PG_IDENTITY";
  return validatePostgresConfig({
    role,
    host: env.MINDTRACE_PG_HOST,
    port: Number(env.MINDTRACE_PG_PORT),
    database: env.MINDTRACE_PG_DATABASE,
    user: env[`${prefix}_USER`],
    password: env[`${prefix}_PASSWORD`],
    tls:
      env.MINDTRACE_PG_TLS === "true"
        ? true
        : env.MINDTRACE_PG_TLS === "false"
          ? false
          : undefined,
  });
}
