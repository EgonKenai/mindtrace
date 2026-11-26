"use client";
import { useEffect, useState } from "react";
import { useMessages } from "@/i18n/use-messages";
import {
  consentKey,
  visitKey,
  connectAnalytics,
  stopAnalytics,
  allowAnalytics,
  type AnalyticsEvent,
} from "./events";
import { AnalyticsDeletion } from "./deletion";
import { startAnalytics } from "./posthog";

export function AnalyticsConsent({
  projectKey,
  contactEmail,
}: {
  projectKey: string;
  contactEmail?: string;
}) {
  const messages = useMessages().analytics;
  const [choice, setChoice] = useState("unknown");
  useEffect(() => {
    let dispose: (() => void) | undefined;
    let generation = 0;
    const apply = () => {
      const current = ++generation;
      dispose?.();
      dispose = undefined;
      connectAnalytics();
      let allowed = false;
      try {
        allowed = localStorage.getItem(consentKey) === "granted";
      } catch {
        /* Default off. */
      }
      setChoice(allowed ? "granted" : "denied");
      if (!allowed) return;
      void startAnalytics(projectKey, () => current === generation)
        .then((client) => {
          if (!client) return;
          if (current !== generation) {
            client.stop();
            return;
          }
          dispose = client.stop;
          connectAnalytics(
            (event: AnalyticsEvent) => client.capture(event),
            client.stop,
          );
          try {
            if (!sessionStorage.getItem(visitKey)) {
              sessionStorage.setItem(visitKey, "1");
              client.capture("website_visited");
            }
          } catch {
            /* No visit event if deduplication storage is unavailable. */
          }
        })
        .catch(() => {});
    };
    apply();
    const onStorage = (event: StorageEvent) => {
      if (event.key === consentKey || event.key === null) apply();
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener("mindtrace-analytics-consent", apply);
    return () => {
      ++generation;
      dispose?.();
      connectAnalytics();
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("mindtrace-analytics-consent", apply);
    };
  }, [projectKey]);
  function decide(value: string) {
    if (value !== "granted") {
      stopAnalytics();
      return;
    }
    try {
      localStorage.setItem(consentKey, value);
    } catch {
      return;
    }
    allowAnalytics();
    window.dispatchEvent(new Event("mindtrace-analytics-consent"));
  }
  return (
    <section
      id="analytics-consent"
      className="page-shell"
      aria-label={messages.title}
    >
      <details>
        <summary>{messages.title}</summary>
        <p>{messages.notice}</p>
        <p role="status">
          {choice === "granted" ? messages.enabled : messages.disabled}
        </p>
        <button
          type="button"
          className="secondary-button"
          onClick={() => decide("granted")}
        >
          {messages.allow}
        </button>{" "}
        <button
          type="button"
          className="secondary-button"
          onClick={() => decide("denied")}
        >
          {messages.deny}
        </button>
        <AnalyticsDeletion contactEmail={contactEmail} />
      </details>
    </section>
  );
}
