import { z } from "zod";

export const receiptKey = "mindtrace.analytics.receipt.v1";
export const identityKey = "mindtrace.analytics.id.v1";
export const receiptSchema = z
  .object({
    kind: z.literal("mindtrace-posthog-deletion"),
    version: z.literal(1),
    project: z.literal("364088"),
    region: z.literal("eu"),
    secret: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
export type DeletionReceipt = z.infer<typeof receiptSchema>;
export async function deriveDistinctId(input: unknown): Promise<string> {
  const receipt = receiptSchema.parse(input);
  const bytes = new TextEncoder().encode(
    `mindtrace:posthog:eu:364088:deletion:v1:${receipt.secret}`,
  );
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return (
    "mtph1_" +
    Array.from(new Uint8Array(hash), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("")
  );
}
export function createReceipt(): DeletionReceipt {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return {
    kind: "mindtrace-posthog-deletion",
    version: 1,
    project: "364088",
    region: "eu",
    secret: Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(""),
  };
}
export async function loadIdentity(
  allowed: () => boolean,
  generate = createReceipt,
) {
  const acquire = async () => {
    if (!allowed()) return;
    const raw = localStorage.getItem(receiptKey);
    const parsed = raw ? receiptSchema.safeParse(JSON.parse(raw)) : undefined;
    const receipt = parsed?.success ? parsed.data : generate();
    const id = await deriveDistinctId(receipt);
    // Do not persist work cancelled during Web Crypto, logout or component cleanup.
    if (!allowed()) return;
    try {
      localStorage.setItem(receiptKey, JSON.stringify(receipt));
      localStorage.setItem(identityKey, id);
    } catch {
      localStorage.removeItem(receiptKey);
      localStorage.removeItem(identityKey);
      return;
    }
    if (!allowed()) {
      localStorage.removeItem(receiptKey);
      localStorage.removeItem(identityKey);
      return;
    }
    return id;
  };
  // Serialize shared-origin creation. Fail closed on browsers without Web Locks.
  if (typeof navigator !== "undefined" && navigator.locks)
    return navigator.locks.request("mindtrace-analytics-identity", acquire);
  return;
}
export function exportReceipt(): boolean {
  const raw = localStorage.getItem(receiptKey);
  if (!raw) return false;
  const receipt = receiptSchema.parse(JSON.parse(raw));
  const blob = new Blob([JSON.stringify(receipt, null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "mindtrace-deletion-receipt.json";
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}
