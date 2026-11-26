import { loadIdentity, identityKey, receiptKey } from "./receipt";
import type { PostHogConfig } from "posthog-js";
import {
  analyticsVersion,
  analyticsSessionActive,
  consentKey,
  visitKey,
  events,
  type AnalyticsEvent,
} from "./events";

export const lockedConfig = {
  api_host: "https://eu.i.posthog.com",
  person_profiles: "never",
  autocapture: false,
  capture_pageview: false,
  capture_pageleave: false,
  disable_session_recording: true,
  capture_heatmaps: false,
  capture_dead_clicks: false,
  capture_exceptions: false,
  capture_performance: false,
  disable_surveys: true,
  disable_conversations: true,
  disable_product_tours: true,
  disable_web_experiments: true,
  enable_recording_console_log: false,
  disable_external_dependency_loading: true,
  advanced_disable_flags: true,
  advanced_disable_feature_flags: true,
  advanced_disable_toolbar_metrics: true,
  disable_persistence: true,
  persistence: "memory",
  opt_out_capturing_by_default: true,
  request_batching: false,
  save_referrer: false,
  save_campaign_params: false,
  ip: false,
  debug: false,
} satisfies Partial<PostHogConfig>;

type SdkLoader = () => Promise<Pick<typeof import("posthog-js"), "PostHog">>;
export async function startAnalytics(
  key: string,
  current: () => boolean,
  loadSdk: SdkLoader = () => import("posthog-js"),
) {
  const version = analyticsVersion();
  const allowed = () =>
    version === analyticsVersion() &&
    analyticsSessionActive() &&
    /^phc_[A-Za-z0-9]+$/.test(key) &&
    current() &&
    localStorage.getItem(consentKey) === "granted";
  if (!allowed()) return;
  const { PostHog } = await loadSdk();
  if (!allowed()) return;
  let active = true;
  const pending = new Set<AbortController>();
  const id = await loadIdentity(allowed);
  if (!id || !allowed()) return;
  const client = new PostHog();
  client.init(key, {
    ...lockedConfig,
    before_send: (event) => {
      // Discard every SDK-generated field and event. The SDK never owns a network queue.
      if (
        active &&
        allowed() &&
        event &&
        events.includes(event.event as AnalyticsEvent)
      ) {
        const controller = new AbortController();
        pending.add(controller);
        void fetch("https://eu.i.posthog.com/i/v0/e/", {
          method: "POST",
          credentials: "omit",
          referrerPolicy: "no-referrer",
          headers: { "Content-Type": "text/plain" },
          body: JSON.stringify({
            api_key: key,
            event: event.event,
            properties: {
              distinct_id: id,
              $process_person_profile: false,
              $geoip_disable: true,
            },
          }),
          signal: controller.signal,
        })
          .catch(() => {})
          .finally(() => pending.delete(controller));
      }
      return null;
    },
  });
  if (!allowed()) {
    client.opt_out_capturing();
    client.clear_opt_in_out_capturing();
    return;
  }
  client.opt_in_capturing({ captureEventName: false });
  return {
    capture(event: AnalyticsEvent) {
      if (active && allowed()) client.capture(event);
    },
    stop() {
      active = false;
      pending.forEach((request) => request.abort());
      pending.clear();
      client.opt_out_capturing();
      client.clear_opt_in_out_capturing();
      if (localStorage.getItem(consentKey) !== "granted") {
        localStorage.removeItem(identityKey);
        localStorage.removeItem(receiptKey);
        sessionStorage.removeItem(visitKey);
      }
    },
  };
}
