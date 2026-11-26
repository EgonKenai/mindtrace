import "server-only";
import { z } from "zod";

import { AuthProviderError } from "./contracts";

const projectIdSchema = z.string().regex(/^[a-z][a-z0-9-]{0,127}$/);
const environmentIdSchema = z
  .string()
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/);
const regionSchema = z
  .string()
  .regex(/^ap-[a-z]+(?:-[a-z]+)*$/)
  .max(40);
const clientIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-zA-Z0-9_-]+$/);

const firebaseConfigSchema = z
  .object({
    provider: z.literal("firebase"),
    dataBackend: z.literal("firestore"),
    projectId: projectIdSchema,
    issuer: z.string().max(256),
  })
  .strict()
  .refine(
    (value) =>
      value.issuer === `https://securetoken.google.com/${value.projectId}`,
  )
  .readonly();
const cloudBaseConfigSchema = z
  .object({
    provider: z.literal("cloudbase"),
    dataBackend: z.literal("postgres"),
    environmentId: environmentIdSchema,
    region: regionSchema,
    clientId: clientIdSchema,
    issuer: z.string().max(256),
  })
  .strict()
  .refine(
    (value) =>
      value.issuer === `cloudbase:${value.region}:${value.environmentId}`,
  )
  .readonly();
const authConfigSchema = z.discriminatedUnion("provider", [
  firebaseConfigSchema,
  cloudBaseConfigSchema,
]);
export type AuthConfig = z.infer<typeof authConfigSchema>;
export type FirebaseAuthConfig = Extract<AuthConfig, { provider: "firebase" }>;
export type CloudBaseAuthConfig = Extract<
  AuthConfig,
  { provider: "cloudbase" }
>;

export function validateAuthConfig(value: unknown): AuthConfig {
  const result = authConfigSchema.safeParse(value);
  if (!result.success)
    throw new AuthProviderError("AUTH_CONFIGURATION_INVALID");
  return result.data;
}

// Not imported by the live auth path. Read deployment settings only on invocation;
// never accept request parameters, locale, token claims or APP_MARKET as selectors.
export function readAuthConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): AuthConfig {
  const provider = env.AUTH_PROVIDER ?? "firebase";
  const dataBackend = env.DATA_BACKEND ?? "firestore";
  if (provider === "firebase") {
    const projectId =
      env.FIREBASE_PROJECT_ID ?? env.GCLOUD_PROJECT ?? "mindtrace-demo";
    return validateAuthConfig({
      provider,
      dataBackend,
      projectId,
      issuer: `https://securetoken.google.com/${projectId}`,
    });
  }
  if (provider === "cloudbase") {
    const environmentId = env.CLOUDBASE_AUTH_ENV_ID;
    const region = env.CLOUDBASE_AUTH_REGION;
    return validateAuthConfig({
      provider,
      dataBackend,
      environmentId,
      region,
      clientId: env.CLOUDBASE_AUTH_CLIENT_ID,
      issuer: `cloudbase:${region}:${environmentId}`,
    });
  }
  throw new AuthProviderError("AUTH_CONFIGURATION_INVALID");
}
