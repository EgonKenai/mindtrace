import { randomBytes, randomUUID } from "node:crypto";
import { vi } from "vitest";
import { createIsolatedChinaAuth } from "@/server/auth/china/factory";
import {
  opaque,
  preloginCookie,
  sessionCookie,
} from "@/server/auth/china/security";
import { SessionStorageError, type AuthSql } from "@/server/auth/storage/model";
import {
  identityKey,
  identityMappingSchema,
} from "@/server/data/contracts/identity";
import type { AccountAccessSnapshot } from "@/server/data/contracts/account";
import type { SessionSnapshot } from "@/server/auth/storage/session-repository";
import type { CloudBaseHttpTransport } from "@/server/auth/providers/cloudbase-http-transport";

export const chinaConfig = {
  provider: "cloudbase",
  dataBackend: "postgres",
  environmentId: "fictional-cn-flow",
  region: "ap-shanghai",
  clientId: "fictional-client",
  issuer: "cloudbase:ap-shanghai:fictional-cn-flow",
} as const;
export const origin = "https://fictional-mindtrace.invalid";
type FakeChallenge = {
  challenge_id: string;
  handle_hash: string;
  prelogin_hash: string;
  address_hmac: string;
  environment_id: string;
  client_id: string;
  purpose: string;
  ciphertext: string;
  nonce: string;
  auth_tag: string;
  key_version: string;
  created_at: string;
  expires_at: string;
  state: string;
  failed_attempts: number;
  operation_id: string | null;
  version: string;
};
// In-memory maps are OFFLINE TEST FAKES ONLY, never production storage/limits.
export function chinaFixture() {
  const challenges = new Map<string, FakeChallenge>(),
    sessions = new Map<string, SessionSnapshot>(),
    snapshots = new Map<string, AccountAccessSnapshot>(),
    identities = new Map<
      string,
      ReturnType<typeof identityMappingSchema.parse>
    >(),
    buckets = new Map<string, number>();
  let sqlFailure: string | undefined,
    denyLimit = false,
    subject = "fictional-subject";
  const hex = (v: unknown) => {
    if (!Buffer.isBuffer(v)) throw new Error("FAKE_BUFFER_REQUIRED");
    return v.toString("hex");
  };
  const bytes = (v: unknown) => `\\x${hex(v)}`;
  const reject = () => {
    throw new SessionStorageError("REJECTED");
  };
  const conflict = () => {
    throw new SessionStorageError("CONFLICT");
  };
  const sql = {
    call: vi.fn<AuthSql["call"]>(async (role, fn, a) => {
      if (sqlFailure === fn) throw new SessionStorageError("UNAVAILABLE");
      if (fn === "consume_limit") {
        const key = hex(a[0]) + String(a[1]);
        const next = (buckets.get(key) ?? 0) + 1;
        buckets.set(key, next);
        return !denyLimit && next <= Number(a[3]);
      }
      if (fn === "create_challenge") {
        const r: FakeChallenge = {
          challenge_id: randomUUID(),
          handle_hash: bytes(a[0]),
          prelogin_hash: bytes(a[1]),
          address_hmac: bytes(a[2]),
          environment_id: String(a[3]),
          client_id: String(a[4]),
          purpose: String(a[5]),
          ciphertext: bytes(a[6]),
          nonce: bytes(a[7]),
          auth_tag: bytes(a[8]),
          key_version: String(a[9]),
          created_at: new Date().toISOString(),
          expires_at: String(a[10]),
          state: "created",
          failed_attempts: 0,
          operation_id: null,
          version: "1",
        };
        challenges.set(hex(a[0]), r);
        return r.challenge_id;
      }
      if (
        ["read_challenge", "advance_challenge", "challenge_payload"].includes(
          fn,
        )
      ) {
        const r = challenges.get(hex(a[0]));
        if (
          !r ||
          r.prelogin_hash !== bytes(a[1]) ||
          Date.parse(r.expires_at) <= Date.now()
        )
          return reject();
        if (fn === "read_challenge") {
          if (["consumed", "failed", "expired", "uncertain"].includes(r.state))
            return reject();
          return structuredClone(r);
        }
        if (r.version !== a[2] || r.failed_attempts >= 5) return conflict();
        if (fn === "advance_challenge") {
          if (
            r.state !== a[3] ||
            (!["created", "sent"].includes(r.state) && r.operation_id !== a[5])
          )
            return conflict();
          if (r.state === "verifying" && a[4] === "sent") r.failed_attempts++;
          r.state = String(a[4]);
          r.operation_id = String(a[5]);
        } else {
          if (
            r.operation_id !== a[3] ||
            !["sending", "verifying", "authenticating"].includes(r.state)
          )
            return conflict();
          r.ciphertext = bytes(a[4]);
          r.nonce = bytes(a[5]);
          r.auth_tag = bytes(a[6]);
          r.key_version = String(a[7]);
        }
        r.version = (BigInt(r.version) + 1n).toString();
        return r.version;
      }
      if (fn === "create_session_envelope") {
        const owner = String(a[1]);
        if (snapshots.get(owner)?.account?.status !== "active") return reject();
        const r: SessionSnapshot = {
          sessionId: randomUUID(),
          identityId: randomUUID(),
          appUserId: owner,
          subject: String(a[2]),
          environmentId: String(a[3]),
          issuer: `cloudbase:${a[4]}:${a[3]}`,
          clientId: String(a[5]),
          authenticatedAt: String(a[6]),
          absoluteExpiresAt: String(a[7]),
          idleExpiresAt: String(a[8]),
          version: "1",
        };
        sessions.set(hex(a[0]), r);
        return structuredClone(r);
      }
      if (
        [
          "read_bound_session",
          "touch_bound_session",
          "revoke_bound_session",
        ].includes(fn)
      ) {
        const r = sessions.get(hex(a[0]));
        if (
          !r ||
          r.environmentId !== a[1] ||
          r.clientId !== a[2] ||
          snapshots.get(r.appUserId)?.account?.status !== "active"
        )
          return reject();
        if (fn === "revoke_bound_session") {
          sessions.delete(hex(a[0]));
          return null;
        }
        if (fn === "touch_bound_session")
          r.version = (BigInt(r.version) + 1n).toString();
        return structuredClone(r);
      }
      throw new Error("UNEXPECTED_FAKE_SQL_FUNCTION");
    }),
  };
  const json = (value: unknown, status = 200) =>
    new Response(JSON.stringify(value), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  const transport = vi.fn<CloudBaseHttpTransport>(async (request) => {
    const path = new URL(request.url).pathname;
    if (path === "/auth/v1/verification")
      return json({
        verification_id: "fictional-verification-id",
        expires_in: 600,
        is_user: true,
      });
    if (path === "/auth/v1/verification/verify")
      return json({
        verification_token: "fictional-verification-token",
        expires_in: 600,
      });
    if (["/auth/v1/signin", "/auth/v1/signup"].includes(path))
      return json({
        token_type: "Bearer",
        access_token: `fictional-access-${opaque()}`,
        refresh_token: `fictional-refresh-${opaque()}`,
        expires_in: 3600,
        sub: subject,
      });
    if (path === "/auth/v1/token/introspect")
      return json({
        token_type: "Bearer",
        client_id: chinaConfig.clientId,
        sub: subject,
        scope: "user",
      });
    if (path === "/auth/v1/user/me")
      return json({
        sub: subject,
        status: "ACTIVE",
        internal_user_type: "generalUser",
      });
    throw new Error("UNEXPECTED_FAKE_HTTP_PATH");
  });
  const provisionChina = vi.fn<
    Parameters<
      typeof createIsolatedChinaAuth
    >[0]["identities"]["provisionChina"]
  >(async (identity, defaults) => {
    const key = identityKey(identity);
    let mapping = identities.get(key);
    if (!mapping) {
      mapping = identityMappingSchema.parse({
        identity,
        appUserId: `cn_${randomUUID()}`,
        createdAt: { seconds: Math.floor(Date.now() / 1000), nanoseconds: 0 },
      });
      identities.set(key, mapping);
      snapshots.set(mapping.appUserId, {
        account: { ...defaults, status: "active" },
        productConsent: null,
        aiConsent: null,
      });
    }
    return mapping;
  });
  const getAccessSnapshot = vi.fn<
    Parameters<
      typeof createIsolatedChinaAuth
    >[0]["accounts"]["getAccessSnapshot"]
  >(
    async (scope) =>
      snapshots.get(scope.appUserId) ?? {
        account: null,
        productConsent: null,
        aiConsent: null,
      },
  );
  const network = vi.fn().mockResolvedValue("trusted-fixture-peer");
  const keys = {
    version: "fictional-v1",
    session: randomBytes(32),
    challenge: randomBytes(32),
    hmac: randomBytes(32),
  };
  const options = {
    config: chinaConfig,
    origin,
    sql,
    transport,
    network,
    keys,
    accounts: { getAccessSnapshot },
    identities: { provisionChina },
  };
  const flow = createIsolatedChinaAuth(options);
  const req = (
    action: string,
    body?: unknown,
    cookieValue?: string,
    csrf?: string,
    extra: Record<string, string> = {},
  ) =>
    new Request(`${origin}/isolated-cn/${action}`, {
      method: "POST",
      headers: {
        origin,
        "content-type": "application/json",
        ...(cookieValue ? { cookie: cookieValue } : {}),
        ...(csrf ? { "x-mindtrace-csrf": csrf } : {}),
        ...extra,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  async function begin() {
    const result = await flow.handlers.begin(req("begin"));
    const body = (await result.json()) as { csrf: string };
    const c = result.headers
      .getSetCookie()
      .find((v) => v.startsWith(preloginCookie + "="))!
      .split(";")[0];
    return { cookie: c, csrf: body.csrf };
  }
  async function send(
    intent: "signup" | "signin" = "signin",
    login?: Awaited<ReturnType<typeof begin>>,
  ) {
    const b = login ?? (await begin());
    const result = await flow.handlers.send(
      req(
        "send",
        {
          email: "fictional@example.invalid",
          intent,
          defaults: { locale: "zh-CN", timeZone: "Asia/Shanghai" },
        },
        b.cookie,
        b.csrf,
      ),
    );
    const data = (await result.json()) as { challenge: string };
    return { ...b, result, challenge: data.challenge };
  }
  async function finish(s: Awaited<ReturnType<typeof send>>) {
    return flow.handlers.verify(
      req(
        "verify",
        { challenge: s.challenge, code: "123456" },
        s.cookie,
        s.csrf,
      ),
    );
  }
  const sessionHeader = (r: Response) =>
    r.headers
      .getSetCookie()
      .find((v) => v.startsWith(sessionCookie + "="))!
      .split(";")[0];
  return {
    ...flow,
    options,
    sql,
    transport,
    network,
    provisionChina,
    getAccessSnapshot,
    challenges,
    sessions,
    snapshots,
    buckets,
    req,
    begin,
    send,
    finish,
    sessionHeader,
    setSqlFailure: (fn?: string) => {
      sqlFailure = fn;
    },
    setDenyLimit: (v: boolean) => {
      denyLimit = v;
    },
    setSubject: (v: string) => {
      subject = v;
    },
  };
}
