import "server-only";
import { userScopeSchema, type UserScope } from "../contracts/shared";
import {
  type DatabaseRow,
  type DriverClient,
  PostgresPool,
} from "./connection";
import {
  classifyDatabaseError,
  PostgresError,
  reportDatabaseFailure,
} from "./errors";

export interface TransactionQuery {
  query<Row extends DatabaseRow = DatabaseRow>(
    sql: string,
    parameters?: readonly unknown[],
  ): Promise<{ rows: Row[]; rowCount: number | null }>;
}

// The runtime login must inherit exactly one reviewed group, never own business tables.
const roleCheckSql = `SELECT current_user = session_user
 AND NOT (r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication)
 AND pg_has_role(current_user, $1, 'USAGE')
 AND NOT pg_has_role(current_user, 'mindtrace_owner', 'MEMBER')
 AND NOT pg_has_role(current_user, $2, 'MEMBER')
 AND NOT EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='mindtrace' AND c.relowner=r.oid) AS allowed
 FROM pg_roles r WHERE r.rolname=current_user`;

const activeAccountLockSql =
  "SELECT app_user_id FROM mindtrace.accounts WHERE app_user_id=$1 AND status='active' FOR UPDATE";

async function runTransaction<T>(
  pool: PostgresPool,
  scope: UserScope | undefined,
  operation: (transaction: TransactionQuery) => Promise<T>,
  signal?: AbortSignal,
  requireActiveAccount = false,
): Promise<T> {
  if (signal?.aborted) throw new PostgresError("cancelled");
  let client: DriverClient | undefined;
  let released = false;
  let releaseFailed = false;
  let active = true;
  let begun = false;
  let committing = false;
  let pending = false;
  let queryFailure: PostgresError | undefined;
  let rejectStop!: (reason: PostgresError) => void;
  const stopped = new Promise<never>((_, reject) => {
    rejectStop = reject;
  });
  const release = (destroy: boolean) => {
    if (client && !released) {
      released = true;
      try {
        client.release(destroy);
      } catch {
        releaseFailed = true;
      }
    }
  };
  const stop = (category: "timeout" | "cancelled") => {
    active = false;
    // Closing the socket prevents reuse; it is NOT proof the server cancelled a write.
    release(true);
    rejectStop(new PostgresError(committing ? "outcome_unknown" : category));
  };
  const onAbort = () => stop("cancelled");
  signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(
    () => stop("timeout"),
    pool.config.transactionTimeoutMs,
  );
  const guarded = <R>(promise: Promise<R>) => Promise.race([promise, stopped]);
  try {
    const acquisition = pool.acquire().then((acquired) => {
      if (!active) {
        acquired.release(true);
        throw new PostgresError("cancelled");
      }
      client = acquired;
      return acquired;
    });
    const connection = await guarded(acquisition);
    await guarded(connection.query("BEGIN"));
    begun = true;
    const group =
      pool.config.role === "application"
        ? "mindtrace_app"
        : "mindtrace_identity";
    const other =
      pool.config.role === "application"
        ? "mindtrace_identity"
        : "mindtrace_app";
    const check = await guarded(connection.query(roleCheckSql, [group, other]));
    if (check.rows.length !== 1 || check.rows[0].allowed !== true)
      throw new PostgresError("permission");
    if (scope) {
      await guarded(
        connection.query("SELECT mindtrace.set_local_user($1)", [
          scope.appUserId,
        ]),
      );
      if (requireActiveAccount) {
        const locked = await guarded(
          connection.query(activeAccountLockSql, [scope.appUserId]),
        );
        if (
          locked.rows.length !== 1 ||
          locked.rows[0].app_user_id !== scope.appUserId
        )
          throw new PostgresError("permission");
      }
    }
    const transaction: TransactionQuery = {
      query<Row extends DatabaseRow>(
        sql: string,
        parameters: readonly unknown[] = [],
      ) {
        const task = (async () => {
          if (!active || pending || queryFailure)
            throw new PostgresError("transaction");
          // SQL is trusted repository code, never browser input. Disallow lifecycle commands.
          if (
            /^\s*(BEGIN|START|COMMIT|END|ROLLBACK|ABORT|SET|RESET|DISCARD)\b/i.test(
              sql,
            )
          )
            throw new PostgresError("transaction");
          pending = true;
          try {
            const result = await guarded(
              connection.query(sql, [...parameters]),
            );
            return { rows: result.rows as Row[], rowCount: result.rowCount };
          } catch (error) {
            queryFailure = classifyDatabaseError(error);
            if (
              ["timeout", "connection", "transaction", "cancelled"].includes(
                queryFailure.category,
              )
            )
              release(true);
            throw queryFailure;
          } finally {
            pending = false;
          }
        })();
        // A mistaken fire-and-forget caller must not cause an unhandled rejection.
        void task.catch(() => {});
        return task;
      },
    };
    const result = await guarded(
      Promise.resolve().then(() => operation(transaction)),
    );
    if (pending || queryFailure)
      throw queryFailure ?? new PostgresError("transaction");
    active = false;
    committing = true;
    await guarded(connection.query("COMMIT"));
    committing = false;
    begun = false;
    return result;
  } catch (error) {
    const safe = committing
      ? new PostgresError("outcome_unknown")
      : classifyDatabaseError(error);
    active = false;
    if (client && !released) {
      if (begun && !pending && !committing) {
        try {
          await guarded(client.query("ROLLBACK"));
        } catch {
          release(true);
        }
      } else {
        release(true);
      }
      if (
        [
          "timeout",
          "connection",
          "transaction",
          "cancelled",
          "outcome_unknown",
        ].includes(safe.category)
      )
        release(true);
    }
    reportDatabaseFailure(pool.logger, "transaction", safe);
    throw safe;
  } finally {
    active = false;
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    release(false);
    if (releaseFailed) {
      const safe = new PostgresError("connection");
      reportDatabaseFailure(pool.logger, "transaction", safe);
      throw safe;
    }
  }
}

export function createUserTransactions(pool: PostgresPool) {
  if (pool.config.role !== "application") throw new PostgresError("permission");
  return {
    run<T>(
      scope: UserScope,
      operation: (transaction: TransactionQuery) => Promise<T>,
      signal?: AbortSignal,
    ): Promise<T> {
      const parsed = userScopeSchema.safeParse(scope);
      if (!parsed.success)
        return Promise.reject(new PostgresError("invalid_data"));
      return runTransaction(pool, parsed.data, operation, signal, false);
    },
    runActive<T>(
      scope: UserScope,
      operation: (transaction: TransactionQuery) => Promise<T>,
      signal?: AbortSignal,
    ): Promise<T> {
      const parsed = userScopeSchema.safeParse(scope);
      if (!parsed.success)
        return Promise.reject(new PostgresError("invalid_data"));
      return runTransaction(pool, parsed.data, operation, signal, true);
    },
  };
}

// Not a user-facing API: caller must verify the complete external identity first.
export function createIdentityTransactions(pool: PostgresPool) {
  if (pool.config.role !== "identity") throw new PostgresError("permission");
  return {
    run<T>(
      operation: (transaction: TransactionQuery) => Promise<T>,
      signal?: AbortSignal,
    ) {
      return runTransaction(pool, undefined, operation, signal);
    },
  };
}
