"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { cnAuth as t } from "@/i18n/messages/cn-auth";
export function ChinaAuthPanel({
  mode,
}: {
  mode: "login" | "register" | "onboarding" | "overview";
}) {
  const router = useRouter(),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [challenge, setChallenge] = useState(""),
    [csrf, setCsrf] = useState("");
  async function api(action: string, body?: unknown, token?: string) {
    const r = await fetch(`/api/cn/auth/${action}`, {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { "x-mindtrace-csrf": token } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!r.ok) throw new Error(r.status === 429 ? t.limited : t.error);
    return r.json();
  }
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setMessage("");
    try {
      if (mode === "login" || mode === "register") {
        if (!challenge) {
          const initial = await api("begin");
          setCsrf(initial.csrf);
          const sent = await api(
            "send",
            {
              email: data.get("email"),
              intent: mode === "register" ? "signup" : "signin",
              defaults: {
                locale: "zh-CN",
                timeZone:
                  Intl.DateTimeFormat().resolvedOptions().timeZone ||
                  "Asia/Shanghai",
              },
            },
            initial.csrf,
          );
          setChallenge(sent.challenge);
          setMessage(t.sent);
        } else {
          await api("verify", { challenge, code: data.get("code") }, csrf);
          const state = await api("session");
          router.replace(
            state.hasProductAccess
              ? "/cn/auth/overview"
              : "/cn/auth/onboarding",
          );
          router.refresh();
        }
      } else {
        const state = await api("session");
        await api(
          "consent",
          {
            adultConfirmed: data.has("adult"),
            privacyAccepted: data.has("privacy"),
            productBoundaryAccepted: data.has("boundary"),
            aiProcessingAccepted: data.has("ai"),
            locale: "zh-CN",
            timeZone:
              Intl.DateTimeFormat().resolvedOptions().timeZone ||
              "Asia/Shanghai",
          },
          state.csrf,
        );
        router.replace("/cn/auth/overview");
        router.refresh();
      }
    } catch (error) {
      setMessage(
        error instanceof Error && error.message === t.limited
          ? t.limited
          : t.error,
      );
      if (mode === "login" || mode === "register") {
        setChallenge("");
        setCsrf("");
      }
    } finally {
      setBusy(false);
    }
  }
  async function logout() {
    if (busy) return;
    setBusy(true);
    try {
      const state = await api("session");
      await api("logout", undefined, state.csrf);
      router.replace("/cn/auth/login");
      router.refresh();
    } catch {
      setMessage(t.error);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section>
      <h1>{t[mode]}</h1>
      {mode === "overview" ? (
        <>
          <p>{t.ready}</p>
          <p>{t.isolated}</p>
          <button disabled={busy} onClick={logout}>
            {t.logout}
          </button>
        </>
      ) : (
        <form onSubmit={submit}>
          {mode === "login" || mode === "register" ? (
            <>
              {!challenge ? (
                <label>
                  {t.email}
                  <input
                    name="email"
                    type="email"
                    autoComplete="email"
                    maxLength={254}
                    required
                    disabled={busy}
                  />
                </label>
              ) : (
                <label>
                  {t.code}
                  <input
                    name="code"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    pattern="[0-9]{6}"
                    maxLength={6}
                    required
                    disabled={busy}
                  />
                </label>
              )}
            </>
          ) : (
            <>
              <details>
                <summary>{t.policyTitle}</summary>
                <p>{t.privacyNote}</p>
                <p>{t.aiNote}</p>
              </details>
              {(["adult", "privacy", "boundary", "ai"] as const).map((name) => (
                <label key={name}>
                  <input
                    type="checkbox"
                    name={name}
                    required={name !== "ai"}
                    disabled={busy}
                  />
                  {t[name]}
                </label>
              ))}
            </>
          )}
          <button disabled={busy}>
            {busy
              ? t.busy
              : mode === "onboarding"
                ? t.continue
                : challenge
                  ? t.verify
                  : t.send}
          </button>
        </form>
      )}
      <p role="status" aria-live="polite">
        {message}
      </p>
      <p>{t.safety}</p>
    </section>
  );
}
