import "server-only";

export function analyticsConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
) {
  const key = env.POSTHOG_PROJECT_KEY;
  return env.POSTHOG_ENABLED === "true" &&
    Boolean(deletionContactEmail(env)) &&
    env.APP_MARKET === "global" &&
    (env.AUTH_PROVIDER ?? "firebase") === "firebase" &&
    (env.DATA_BACKEND ?? "firestore") === "firestore" &&
    key &&
    /^phc_[A-Za-z0-9]+$/.test(key)
    ? { key }
    : null;
}

export function isGlobalAnalyticsMarket(
  env: Readonly<Record<string, string | undefined>> = process.env,
) {
  return (
    env.APP_MARKET === "global" &&
    (env.AUTH_PROVIDER ?? "firebase") === "firebase" &&
    (env.DATA_BACKEND ?? "firestore") === "firestore"
  );
}

export function deletionContactEmail(
  env: Readonly<Record<string, string | undefined>> = process.env,
) {
  if (!isGlobalAnalyticsMarket(env)) return undefined;
  const email = env.ANALYTICS_DELETION_PRIVACY_EMAIL;
  return email &&
    /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email) &&
    email.length <= 254
    ? email
    : undefined;
}
