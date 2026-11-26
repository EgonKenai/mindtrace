import "server-only";
import { isIP } from "node:net";
import { z } from "zod";

import type { TrustedNetworkResolver } from "@/server/auth/china/http";
import { ChinaAuthError } from "@/server/auth/china/security";

export const TRUSTED_SINGLE_IP_HEADERS = [
  "x-real-ip",
  "cf-connecting-ip",
  "eo-connecting-ip",
  "x-client-ip",
] as const;

export const trustedProxyPolicySchema = z.discriminatedUnion("mode", [
  z
    .object({
      mode: z.literal("single-header"),
      headerName: z.enum(TRUSTED_SINGLE_IP_HEADERS),
    })
    .strict(),
  z
    .object({
      mode: z.literal("forwarded-for"),
      trustedHops: z.number().int().min(1).max(5),
    })
    .strict(),
]);

export type TrustedProxyPolicy = Readonly<
  z.infer<typeof trustedProxyPolicySchema>
>;

const MAX_HEADER_LENGTH = 512;
const MAX_IP_LENGTH = 64;
const MAX_XFF_ENTRIES = 16;

function normalizeValidatedIp(raw: string): string {
  if (
    raw.length === 0 ||
    raw.length > MAX_IP_LENGTH ||
    /[\r\n\t\0]/.test(raw)
  ) {
    throw new ChinaAuthError("INVALID");
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_IP_LENGTH) {
    throw new ChinaAuthError("INVALID");
  }
  const version = isIP(trimmed);
  if (version !== 4 && version !== 6) {
    throw new ChinaAuthError("INVALID");
  }
  return trimmed.toLowerCase();
}

/**
 * Creates a fail-closed network identifier resolver for China auth rate
 * limiting. Never trusts arbitrary client-supplied headers without an explicit
 * deployment proxy policy.
 */
export function createTrustedNetworkResolver(
  policyInput: TrustedProxyPolicy,
): TrustedNetworkResolver {
  const parsed = trustedProxyPolicySchema.safeParse(policyInput);
  if (!parsed.success) {
    throw new ChinaAuthError("CONFIGURATION");
  }
  const policy = parsed.data;

  return async (request: Request): Promise<string> => {
    if (policy.mode === "single-header") {
      const headerValue = request.headers.get(policy.headerName);
      if (!headerValue || headerValue.length > MAX_HEADER_LENGTH) {
        throw new ChinaAuthError("INVALID");
      }
      if (headerValue.includes(",")) {
        throw new ChinaAuthError("INVALID");
      }
      return normalizeValidatedIp(headerValue);
    }

    const xff = request.headers.get("x-forwarded-for");
    if (!xff || xff.length > MAX_HEADER_LENGTH || /[\r\n\0]/.test(xff)) {
      throw new ChinaAuthError("INVALID");
    }

    const parts = xff.split(",").map((item) => item.trim());
    if (
      parts.length < policy.trustedHops ||
      parts.length > MAX_XFF_ENTRIES ||
      parts.some((item) => item.length === 0)
    ) {
      throw new ChinaAuthError("INVALID");
    }

    // Walk from the rightmost trusted proxy hops so attacker-prepended
    // leftmost entries cannot spoof the rate-limit bucket.
    const candidateIndex = parts.length - policy.trustedHops;
    return normalizeValidatedIp(parts[candidateIndex]);
  };
}
