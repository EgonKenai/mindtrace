export const consentKey = "mindtrace.analytics.v1";
export const visitKey = "mindtrace.analytics.visit.v1";
export const events = [
  "website_visited",
  "signup_completed",
  "journal_created",
] as const;
export type AnalyticsEvent = (typeof events)[number];

// No payload, account identifier, route, or journal data crosses this boundary.
let version = 0;
let sessionActive = true;
export function analyticsSessionActive() {
  return sessionActive;
}
export function allowAnalytics() {
  ++version;
  sessionActive = true;
}
export function analyticsVersion() {
  return version;
}

let emit: ((event: AnalyticsEvent) => void) | undefined;
let stop: (() => void) | undefined;
export function connectAnalytics(send?: typeof emit, revoke?: typeof stop) {
  emit = send;
  stop = revoke;
}
export function trackAnalytics(event: AnalyticsEvent) {
  try {
    emit?.(event);
  } catch {
    /* Analytics must never affect business operations. */
  }
}
export function stopAnalytics() {
  // Invalidate pending imports even before a client/stop callback exists.
  ++version;
  sessionActive = false;
  const dispose = stop;
  emit = undefined;
  stop = undefined;
  if (typeof window !== "undefined") {
    try {
      localStorage.setItem(consentKey, "denied");
    } catch {
      /* Fail closed in memory. */
    }
    try {
      localStorage.removeItem("mindtrace.analytics.id.v1");
    } catch {}
    try {
      localStorage.removeItem("mindtrace.analytics.receipt.v1");
    } catch {}
    try {
      sessionStorage.removeItem(visitKey);
    } catch {}
  }
  try {
    dispose?.();
  } catch {
    /* Business logout must still proceed. */
  }
  if (typeof window !== "undefined")
    window.dispatchEvent(new Event("mindtrace-analytics-consent"));
}
