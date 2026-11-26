import "server-only";

import type { CloudBaseAuthAdapterLoader } from "./cloudbase";
import { validateAuthConfig, type AuthConfig } from "./config";
import {
  AuthProviderError,
  loginProofSchema,
  sanitizeAuthError,
  verifiedAuthIdentitySchema,
  type AuthProvider,
} from "./contracts";
import type { FirebaseAuthAdapterLoader } from "./firebase";

export interface AuthAdapterLoaders {
  readonly firebase?: FirebaseAuthAdapterLoader;
  readonly cloudbase?: CloudBaseAuthAdapterLoader;
}

// Trusted composition supplies lazy import callbacks. No SDK/default adapter is
// loaded, and missing/failed selected adapters never fall back to another provider.
export function createAuthProvider(
  configuration: AuthConfig,
  loaders: AuthAdapterLoaders = {},
  nowSeconds: () => number = () => Math.floor(Date.now() / 1000),
): AuthProvider {
  const config = validateAuthConfig(configuration);
  return Object.freeze({
    name: config.provider,
    async verifyLoginProof(proof, options) {
      const parsed = loginProofSchema.safeParse(proof);
      if (!parsed.success) throw new AuthProviderError("AUTH_INVALID_PROOF");
      if (
        (config.provider === "firebase" &&
          parsed.data.kind !== "firebase_id_token") ||
        (config.provider === "cloudbase" &&
          parsed.data.kind !== "cloudbase_access_token")
      )
        throw new AuthProviderError("AUTH_IDENTITY_MISMATCH");
      if (options?.signal?.aborted) throw new AuthProviderError("AUTH_TIMEOUT");
      try {
        const value = await (async () => {
          if (
            config.provider === "firebase" &&
            parsed.data.kind === "firebase_id_token"
          ) {
            if (!loaders.firebase)
              throw new AuthProviderError("AUTH_ADAPTER_NOT_IMPLEMENTED");
            const adapter = await loaders.firebase(config);
            if (adapter.name !== config.provider)
              throw new AuthProviderError("AUTH_IDENTITY_MISMATCH");
            return adapter.verifyLoginProof(parsed.data, options);
          }
          if (
            config.provider === "cloudbase" &&
            parsed.data.kind === "cloudbase_access_token"
          ) {
            if (!loaders.cloudbase)
              throw new AuthProviderError("AUTH_ADAPTER_NOT_IMPLEMENTED");
            const adapter = await loaders.cloudbase(config);
            if (adapter.name !== config.provider)
              throw new AuthProviderError("AUTH_IDENTITY_MISMATCH");
            return adapter.verifyLoginProof(parsed.data, options);
          }
          throw new AuthProviderError("AUTH_IDENTITY_MISMATCH");
        })();
        if (options?.signal?.aborted)
          throw new AuthProviderError("AUTH_TIMEOUT");
        const result = verifiedAuthIdentitySchema.safeParse(value);
        if (!result.success) throw new AuthProviderError("AUTH_INVALID_PROOF");
        if (
          result.data.identity.provider !== config.provider ||
          result.data.identity.issuer !== config.issuer
        )
          throw new AuthProviderError("AUTH_IDENTITY_MISMATCH");
        const now = nowSeconds();
        if (!Number.isSafeInteger(now) || now < 0)
          throw new AuthProviderError("AUTH_CONFIGURATION_INVALID");
        if (result.data.expiresAt <= now)
          throw new AuthProviderError("AUTH_EXPIRED");
        if (result.data.authenticatedAt > now)
          throw new AuthProviderError("AUTH_INVALID_PROOF");
        // Deeply freeze the identity tuple too; consumers must not mutate scope.
        Object.freeze(result.data.identity);
        return result.data;
      } catch (error) {
        if (options?.signal?.aborted)
          throw new AuthProviderError("AUTH_TIMEOUT");
        throw sanitizeAuthError(error);
      }
    },
  } satisfies AuthProvider);
}
