"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState, type FormEvent } from "react";

import type { AppLocale } from "@/i18n/config";
import { localeLabels, supportedLocales } from "@/i18n/config";
import {
  formatTimeZoneLabel,
  getOnboardingTimeZones,
  resolveInitialTimeZone,
} from "@/i18n/time-zones";
import { useCurrentLocale, useMessages } from "@/i18n/use-messages";

export function ConsentForm({
  fallbackTimeZone,
}: {
  fallbackTimeZone: string;
}) {
  const router = useRouter();
  const locale = useCurrentLocale();
  const zhCN = useMessages();
  const [selectedLocale, setSelectedLocale] = useState<AppLocale>(locale);
  const defaultTimeZone = useMemo(
    () =>
      resolveInitialTimeZone(
        Intl.DateTimeFormat().resolvedOptions().timeZone,
        fallbackTimeZone,
      ),
    [fallbackTimeZone],
  );
  const timeZoneOptions = useMemo(
    () => getOnboardingTimeZones(defaultTimeZone),
    [defaultTimeZone],
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage(null);
    setSubmitting(true);

    const formData = new FormData(event.currentTarget);
    const payload = {
      adultConfirmed: formData.get("adultConfirmed") === "on",
      productBoundaryAccepted: formData.get("productBoundaryAccepted") === "on",
      privacyAccepted: formData.get("privacyAccepted") === "on",
      aiProcessingAccepted: formData.get("aiProcessingAccepted") === "on",
      locale: selectedLocale,
      timeZone: String(formData.get("timeZone") ?? ""),
    };

    if (
      !payload.adultConfirmed ||
      !payload.productBoundaryAccepted ||
      !payload.privacyAccepted
    ) {
      setErrorMessage(zhCN.consent.errors.incomplete);
      setSubmitting(false);
      return;
    }

    try {
      const response = await fetch("/api/v1/account/consents", {
        method: "POST",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        setErrorMessage(
          response.status === 400
            ? zhCN.consent.errors.invalidTimeZone
            : zhCN.consent.errors.saveFailed,
        );
        return;
      }

      router.replace(`/${selectedLocale}/today`);
      router.refresh();
    } catch {
      setErrorMessage(zhCN.consent.errors.saveFailed);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form className="consent-form" onSubmit={handleSubmit}>
      <section className="consent-section">
        <h2>{zhCN.consent.basicTitle}</h2>
        <p>{zhCN.consent.basicBody}</p>
        <label className="checkbox-field">
          <input name="adultConfirmed" required type="checkbox" />
          <span>{zhCN.consent.adultCheckbox}</span>
        </label>
        <label className="checkbox-field">
          <input name="productBoundaryAccepted" required type="checkbox" />
          <span>{zhCN.consent.boundaryCheckbox}</span>
        </label>
        <label className="checkbox-field">
          <input name="privacyAccepted" required type="checkbox" />
          <span>{zhCN.consent.privacyCheckbox}</span>
        </label>
      </section>

      <section className="consent-section">
        <h2>{zhCN.consent.languageTitle}</h2>
        <p>{zhCN.consent.languageBody}</p>
        <label className="field">
          <span>{zhCN.consent.languageLabel}</span>
          <select
            name="locale"
            onChange={(event) =>
              setSelectedLocale(event.currentTarget.value as AppLocale)
            }
            value={selectedLocale}
          >
            {supportedLocales.map((supportedLocale) => (
              <option key={supportedLocale} value={supportedLocale}>
                {localeLabels[supportedLocale]}
              </option>
            ))}
          </select>
          <small className="field-hint">{zhCN.consent.languageHint}</small>
        </label>
      </section>

      <section className="consent-section">
        <h2>{zhCN.consent.timeZoneTitle}</h2>
        <p>{zhCN.consent.timeZoneBody}</p>
        <label className="field">
          <span>{zhCN.consent.timeZoneLabel}</span>
          <select defaultValue={defaultTimeZone} name="timeZone" required>
            {timeZoneOptions.map((timeZone) => (
              <option key={timeZone} value={timeZone}>
                {formatTimeZoneLabel(timeZone, locale)}
              </option>
            ))}
          </select>
          <small className="field-hint">{zhCN.consent.timeZoneHint}</small>
        </label>
      </section>

      <section className="consent-section">
        <h2>{zhCN.consent.aiTitle}</h2>
        <p>{zhCN.consent.aiBody}</p>
        <label className="checkbox-field">
          <input name="aiProcessingAccepted" type="checkbox" />
          <span>{zhCN.consent.aiCheckbox}</span>
        </label>
        <small className="field-hint">{zhCN.consent.aiOptionalHint}</small>
      </section>

      {errorMessage && (
        <p className="form-error" role="alert">
          {errorMessage}
        </p>
      )}

      <button className="primary-button" disabled={submitting} type="submit">
        {submitting ? zhCN.common.loading : zhCN.consent.submit}
      </button>
    </form>
  );
}
