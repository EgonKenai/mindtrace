"use client";
import { useState } from "react";
import { useMessages } from "@/i18n/use-messages";
import { stopAnalytics } from "./events";
import { exportReceipt } from "./receipt";
export function AnalyticsDeletion({
  contactEmail,
  showWithdraw = false,
}: {
  contactEmail?: string;
  showWithdraw?: boolean;
}) {
  const messages = useMessages().analytics;
  const [status, setStatus] = useState("");
  return (
    <div id="analytics-deletion">
      {showWithdraw && (
        <button
          type="button"
          className="secondary-button"
          onClick={stopAnalytics}
        >
          {messages.deny}
        </button>
      )}
      <h3>{messages.deletionTitle}</h3>
      <p>{messages.deletionNotice}</p>
      <button
        type="button"
        className="secondary-button"
        onClick={() => {
          try {
            setStatus(
              exportReceipt() ? messages.exported : messages.unavailable,
            );
          } catch {
            setStatus(messages.unavailable);
          }
        }}
      >
        {messages.exportAction}
      </button>
      <p role="status">{status}</p>
      {contactEmail ? (
        <p>
          <a href={`mailto:${contactEmail}`}>{messages.contactAction}</a>
        </p>
      ) : (
        <p>{messages.contactPending}</p>
      )}
    </div>
  );
}
