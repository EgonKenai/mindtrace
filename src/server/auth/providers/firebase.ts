import "server-only";
import type { FirebaseAuthConfig } from "./config";
import type {
  AuthOperationOptions,
  FirebaseLoginProof,
  VerifiedAuthIdentity,
} from "./contracts";

// Adapter contract only: no Firebase imports, SDK initialization or live wiring.
export interface FirebaseAuthAdapter {
  readonly name: "firebase";
  verifyLoginProof(
    proof: FirebaseLoginProof,
    options?: AuthOperationOptions,
  ): Promise<VerifiedAuthIdentity>;
}
export type FirebaseAuthAdapterLoader = (
  config: FirebaseAuthConfig,
) => Promise<FirebaseAuthAdapter>;
