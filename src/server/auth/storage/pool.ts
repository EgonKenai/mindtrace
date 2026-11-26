import "server-only";
import { Pool } from "pg";
import { z } from "zod";
import { postgresTypeParser } from "@/server/data/postgres/connection";
import {
  checked,
  SessionStorageError,
  type AuthFunction,
  type AuthRole,
  type AuthSql,
} from "./model";

const configSchema = z
  .object({
    host: z.string().regex(/^[A-Za-z0-9.:-]+$/),
    port: z.number().int().min(1).max(65535),
    database: z.string().min(1).max(63),
    user: z.string().min(1).max(63),
    password: z.string().min(1),
    tls: z.boolean(),
  })
  .strict()
  .refine((v) => v.tls || v.host === "127.0.0.1" || v.host === "::1");
export type AuthPoolConfig = z.infer<typeof configSchema>;
const counts: Record<AuthFunction, number> = {
  read_bound_session: 3,
  read_envelope: 3,
  create_session_envelope: 15,
  touch_bound_session: 3,
  revoke_bound_session: 3,
  revoke_sibling_sessions: 3,
  claim_bound_refresh: 4,
  complete_bound_refresh: 12,
  rotate_envelope: 9,
  create_challenge: 11,
  read_challenge: 2,
  advance_challenge: 6,
  challenge_payload: 8,
  consume_limit: 4,
};
const grants: Record<AuthRole, readonly AuthFunction[]> = {
  gateway: [
    "read_bound_session",
    "touch_bound_session",
    "revoke_bound_session",
    "revoke_sibling_sessions",
    "create_challenge",
    "advance_challenge",
    "consume_limit",
  ],
  worker: [
    "read_envelope",
    "create_session_envelope",
    "revoke_bound_session",
    "claim_bound_refresh",
    "complete_bound_refresh",
    "rotate_envelope",
    "read_challenge",
    "challenge_payload",
  ],
};
export class AuthConnectionPool implements AuthSql {
  private readonly pools: Record<AuthRole, Pool>;
  constructor(configs: Record<AuthRole, AuthPoolConfig>) {
    this.pools = Object.fromEntries(
      (["gateway", "worker"] as const).map((role) => {
        const config = checked(configSchema, configs[role]);
        const p = new Pool({
          host: config.host,
          port: config.port,
          database: config.database,
          user: config.user,
          password: config.password,
          ssl: config.tls ? { rejectUnauthorized: true } : false,
          max: 2,
          connectionTimeoutMillis: 3000,
          idleTimeoutMillis: 10000,
          statement_timeout: 5000,
          query_timeout: 6000,
          lock_timeout: 4000,
          idle_in_transaction_session_timeout: 10000,
          options: "-c timezone=UTC -c search_path=pg_catalog",
          types: { getTypeParser: postgresTypeParser },
        });
        p.on("error", () => {});
        return [role, p];
      }),
    ) as Record<AuthRole, Pool>;
  }
  async call(
    role: AuthRole,
    fn: AuthFunction,
    values: readonly unknown[],
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (!grants[role]?.includes(fn) || counts[fn] !== values.length)
      throw new SessionStorageError("REJECTED");
    if (signal?.aborted) throw new SessionStorageError("TIMEOUT");
    const client = await this.pools[role].connect().catch(() => {
      throw new SessionStorageError("UNAVAILABLE");
    });
    let destroy = false,
      committing = false;
    const onError = () => {
      destroy = true;
    };
    client.on("error", onError);
    const abort = () => {
      destroy = true;
      void client.end().catch(() => {});
    };
    signal?.addEventListener("abort", abort, { once: true });
    try {
      if (signal?.aborted) throw new SessionStorageError("TIMEOUT");
      await client.query("BEGIN");
      const check = await client.query(
        "SELECT current_user=session_user AND NOT (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication) AND pg_has_role(current_user,$1,'USAGE') AND NOT pg_has_role(current_user,$2,'MEMBER') AND NOT pg_has_role(current_user,'mindtrace_auth_executor','MEMBER') AND NOT pg_has_role(current_user,'mindtrace_owner','MEMBER') AND NOT pg_has_role(current_user,'mindtrace_app','MEMBER') AND NOT pg_has_role(current_user,'mindtrace_identity','MEMBER') AS ok FROM pg_roles WHERE rolname=current_user",
        [
          `mindtrace_auth_${role}`,
          role === "gateway"
            ? "mindtrace_auth_worker"
            : "mindtrace_auth_gateway",
        ],
      );
      if (check.rows[0]?.ok !== true) throw new SessionStorageError("REJECTED");
      const parameters = values.map((_, i) => `$${i + 1}`).join(",");
      // Composite-returning challenge reads need JSON plus an exact int8 version.
      const text =
        fn === "read_challenge"
          ? `SELECT pg_catalog.to_jsonb(c) || pg_catalog.jsonb_build_object('version',c.version::text) AS value FROM mindtrace_auth.read_challenge(${parameters}) c`
          : `SELECT mindtrace_auth.${fn}(${parameters}) AS value`;
      const result = await client.query({
        text,
        values: [...values],
      });
      committing = true;
      await client.query("COMMIT");
      committing = false;
      return result.rows[0]?.value;
    } catch (error) {
      if (committing) {
        destroy = true;
        throw new SessionStorageError("OUTCOME_UNKNOWN");
      }
      try {
        await client.query("ROLLBACK");
      } catch {
        destroy = true;
      }
      if (error instanceof SessionStorageError) throw error;
      const code =
        typeof error === "object" && error !== null && "code" in error
          ? error.code
          : undefined;
      if (code === "28000" || code === "42501")
        throw new SessionStorageError("REJECTED");
      if (code === "40001" || code === "23505")
        throw new SessionStorageError("CONFLICT");
      destroy = true;
      throw new SessionStorageError(
        signal?.aborted || code === "57014" || code === "55P03"
          ? "TIMEOUT"
          : "UNAVAILABLE",
      );
    } finally {
      signal?.removeEventListener("abort", abort);
      client.removeListener("error", onError);
      client.release(destroy);
    }
  }
  async close(): Promise<void> {
    await Promise.all(
      Object.values(this.pools).map((p) =>
        p.end().catch(() => {
          throw new SessionStorageError("UNAVAILABLE");
        }),
      ),
    );
  }
}
