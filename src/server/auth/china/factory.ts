import "server-only";
import { createHash } from "node:crypto";
import type { AccountRepository } from "@/server/data/contracts/account";
import type { IdentityRepository } from "@/server/data/contracts/identity";
import { CredentialCipher } from "../crypto/credentials";
import { validateAuthConfig, type AuthConfig } from "../providers/config";
import { CloudBaseHttpAuthAdapter } from "../providers/cloudbase-http";
import type { CloudBaseHttpTransport } from "../providers/cloudbase-http-transport";
import type { AuthSql } from "../storage/model";
import { PostgresSessionRepository } from "../storage/session-repository";
import { ChallengeCipher } from "./challenge-cipher";
import { PostgresChallengeRepository } from "./challenge-repository";
import { createChinaAuthHandlers, type TrustedNetworkResolver } from "./http";
import { PostgresEmailRateLimiter } from "./rate-limiter";
import { ChinaAuthError, ChinaRequestSecurity } from "./security";
import { ChinaEmailAuthService } from "./service";

// Explicit isolated composition only. No environment lookup, default transport,
// Firebase import, public route registration or authentication fallback.
export function createIsolatedChinaAuth(options: {
  config: AuthConfig;
  origin: string;
  sql: AuthSql;
  accounts: Pick<AccountRepository, "getAccessSnapshot">;
  identities: Pick<IdentityRepository, "provisionChina">;
  transport: CloudBaseHttpTransport;
  network: TrustedNetworkResolver;
  keys: {
    version: string;
    session: Uint8Array;
    challenge: Uint8Array;
    hmac: Uint8Array;
  };
}) {
  const config = validateAuthConfig(options.config);
  if (
    config.provider !== "cloudbase" ||
    typeof options.transport !== "function" ||
    typeof options.network !== "function"
  )
    throw new ChinaAuthError("CONFIGURATION");
  const keys = [
    options.keys.session,
    options.keys.challenge,
    options.keys.hmac,
  ];
  if (
    keys.some((k) => k.length !== 32) ||
    new Set(keys.map((k) => createHash("sha256").update(k).digest("hex")))
      .size !== 3
  )
    throw new ChinaAuthError("CONFIGURATION");
  const security = new ChinaRequestSecurity(
    options.origin,
    JSON.stringify([config.issuer, config.clientId]),
    options.keys.hmac,
  );
  const sessions = new PostgresSessionRepository(
    options.sql,
    config,
    new CredentialCipher(options.keys.version, {
      [options.keys.version]: options.keys.session,
    }),
  );
  const challenges = new PostgresChallengeRepository(
    options.sql,
    config,
    new ChallengeCipher(options.keys.version, options.keys.challenge),
  );
  const limiter = new PostgresEmailRateLimiter(options.sql, config, security);
  const provider = new CloudBaseHttpAuthAdapter(config, options.transport, {
    rateLimiter: limiter,
  });
  const service = new ChinaEmailAuthService(config, {
    sessions,
    challenges,
    provider,
    accounts: options.accounts,
    identities: options.identities,
    context: (email, network) => limiter.context(email, network),
    admit: (context, signal) => limiter.admitChallenge(context, signal),
  });
  return Object.freeze({
    security,
    service,
    handlers: createChinaAuthHandlers(service, security, options.network),
    sessions,
    challenges,
    limiter,
  });
}
