import "server-only";
import { Pool, types } from "pg";
import { validatePostgresConfig, type PostgresConfig } from "./config";
import {
  classifyDatabaseError,
  PostgresError,
  reportDatabaseFailure,
  type DatabaseLogger,
} from "./errors";

export type DatabaseRow = Record<string, unknown>;
export type DatabaseResult = { rows: DatabaseRow[]; rowCount: number | null };
export interface DriverClient {
  query(sql: string, parameters?: unknown[]): Promise<DatabaseResult>;
  release(destroy?: boolean): void;
}
export interface DriverPool {
  connect(): Promise<DriverClient>;
  end(): Promise<void>;
}

// These types must not pass through pg's default Date/number parsers.
export function postgresTypeParser(
  oid: number,
  format: "text" | "binary" = "text",
) {
  if (format === "text" && [20, 1082, 1114, 1184, 1700].includes(oid))
    return (value: string) => value;
  return types.getTypeParser(oid, format);
}

export class PostgresPool {
  readonly config: Readonly<
    Pick<PostgresConfig, "role" | "transactionTimeoutMs">
  >;
  private closing?: Promise<void>;
  constructor(
    config: PostgresConfig,
    private readonly driver: DriverPool,
    readonly logger: DatabaseLogger = () => {},
  ) {
    const validated = validatePostgresConfig(config);
    this.config = Object.freeze({
      role: validated.role,
      transactionTimeoutMs: validated.transactionTimeoutMs,
    });
  }
  async acquire(): Promise<DriverClient> {
    if (this.closing) throw new PostgresError("closed");
    return this.driver.connect();
  }
  close(): Promise<void> {
    if (!this.closing) {
      this.closing = Promise.resolve()
        .then(() => this.driver.end())
        .catch((error) => {
          const safe = classifyDatabaseError(error);
          reportDatabaseFailure(this.logger, "close", safe);
          throw safe;
        });
    }
    return this.closing;
  }
}

export function createPostgresPool(
  input: PostgresConfig,
  logger: DatabaseLogger = (record) =>
    console.info("[MindTrace PostgreSQL]", JSON.stringify(record)),
): PostgresPool {
  const config = validatePostgresConfig(input);
  const native = new Pool({
    host: config.host,
    port: config.port,
    database: config.database,
    user: config.user,
    password: config.password,
    ssl: config.tls ? { rejectUnauthorized: true } : false,
    max: config.max,
    connectionTimeoutMillis: config.connectionTimeoutMs,
    idleTimeoutMillis: 10000,
    statement_timeout: config.statementTimeoutMs,
    query_timeout: config.statementTimeoutMs + 1000,
    lock_timeout: config.statementTimeoutMs,
    idle_in_transaction_session_timeout: config.transactionTimeoutMs,
    options: "-c timezone=UTC -c search_path=pg_catalog",
    client_encoding: "UTF8",
    application_name: `mindtrace_${config.role}`,
    types: { getTypeParser: postgresTypeParser },
  });
  native.on("error", (error) =>
    reportDatabaseFailure(logger, "idle", classifyDatabaseError(error)),
  );
  return new PostgresPool(
    config,
    {
      async connect() {
        const client = await native.connect();
        let connectionError: unknown;
        const onError = (error: unknown) => {
          connectionError = error;
        };
        client.on("error", onError);
        return {
          async query(sql, parameters = []) {
            if (connectionError) throw connectionError;
            // Extended protocol rejects multiple SQL commands in one request.
            const command = {
              text: sql,
              values: parameters,
              queryMode: "extended",
            };
            const result = await client.query<DatabaseRow>(command);
            return {
              rows: result.rows as DatabaseRow[],
              rowCount: result.rowCount,
            };
          },
          release(destroy) {
            client.release(destroy);
            client.removeListener("error", onError);
          },
        };
      },
      end: () => native.end(),
    },
    logger,
  );
}
