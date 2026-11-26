import "server-only";
import { randomUUID } from "node:crypto";
import {
  accountDefaultsSchema,
  type AccountDefaults,
} from "../contracts/account";
import {
  chinaAppUserIdFromUuid,
  cloudBaseIdentitySchema,
  externalIdentitySchema,
  firebaseIdentitySchema,
  identityMappingSchema,
  legacyFirebaseAppUserId,
  type CloudBaseIdentity,
  type ExternalIdentity,
  type FirebaseIdentity,
  type IdentityMapping,
  type IdentityRepository,
} from "../contracts/identity";
import { DataContractError, type AppUserId } from "../contracts/shared";
import { type DatabaseRow, PostgresPool } from "./connection";
import { PostgresError } from "./errors";
import { parseRepositoryData } from "./repository-data";
import { instantFromColumns } from "./time";
import {
  createIdentityTransactions,
  type TransactionQuery,
} from "./transaction";

const columns = `app_user_id, provider, issuer, subject,
 created_at_seconds::text AS created_at_seconds, created_at_nanoseconds::integer AS created_at_nanoseconds`;

async function lookup(
  tx: TransactionQuery,
  identity: ExternalIdentity,
): Promise<IdentityMapping | null> {
  const result = await tx.query(
    `SELECT ${columns} FROM mindtrace.auth_identities WHERE provider=$1 AND issuer=$2 AND subject=$3`,
    [identity.provider, identity.issuer, identity.subject],
  );
  if (result.rows.length === 0) return null;
  if (result.rows.length !== 1) throw new PostgresError("invalid_data");
  return mapIdentity(result.rows[0], identity);
}

function mapIdentity(
  row: DatabaseRow,
  expected: ExternalIdentity,
): IdentityMapping {
  if (
    row.provider !== expected.provider ||
    row.issuer !== expected.issuer ||
    row.subject !== expected.subject
  )
    throw new PostgresError("invalid_data");
  return parseRepositoryData(identityMappingSchema, {
    identity: {
      provider: row.provider,
      issuer: row.issuer,
      subject: row.subject,
    },
    appUserId: row.app_user_id,
    createdAt: instantFromColumns(
      row.created_at_seconds,
      row.created_at_nanoseconds,
    ),
  });
}

// This is NOT an auth verifier. Only trusted server authentication results may enter.
export class PostgresIdentityRepository implements IdentityRepository {
  private readonly transactions;
  constructor(pool: PostgresPool) {
    this.transactions = createIdentityTransactions(pool);
  }

  resolve(identity: ExternalIdentity): Promise<IdentityMapping | null> {
    const parsed = parseRepositoryData(externalIdentitySchema, identity);
    return this.transactions.run((tx) => lookup(tx, parsed));
  }

  registerLegacyFirebase(
    identity: FirebaseIdentity,
    defaults: AccountDefaults,
  ): Promise<IdentityMapping> {
    const parsed = parseRepositoryData(firebaseIdentitySchema, identity);
    return this.provision(parsed, defaults, () =>
      legacyFirebaseAppUserId(parsed),
    );
  }

  provisionChina(
    identity: CloudBaseIdentity,
    defaults: AccountDefaults,
  ): Promise<IdentityMapping> {
    const parsed = parseRepositoryData(cloudBaseIdentitySchema, identity);
    return this.provision(parsed, defaults, () =>
      chinaAppUserIdFromUuid(randomUUID()),
    );
  }

  private async provision(
    identity: ExternalIdentity,
    defaults: AccountDefaults,
    allocate: () => AppUserId,
  ): Promise<IdentityMapping> {
    const initial = parseRepositoryData(accountDefaultsSchema, defaults);
    try {
      return await this.transactions.run(async (tx) => {
        const existing = await lookup(tx, identity);
        if (existing) return existing;
        const id = allocate();
        // Identity role can INSERT accounts but cannot SELECT or RETURNING account rows.
        await tx.query(
          "INSERT INTO mindtrace.accounts(app_user_id,locale,time_zone) VALUES ($1,$2,$3)",
          [id, initial.locale, initial.timeZone],
        );
        const inserted = await tx.query(
          `INSERT INTO mindtrace.auth_identities(app_user_id,provider,issuer,subject) VALUES ($1,$2,$3,$4) RETURNING ${columns}`,
          [id, identity.provider, identity.issuer, identity.subject],
        );
        if (inserted.rows.length !== 1) throw new PostgresError("invalid_data");
        const mapping = mapIdentity(inserted.rows[0], identity);
        if (mapping.appUserId !== id) throw new PostgresError("invalid_data");
        return mapping;
      });
    } catch (error) {
      if (!(error instanceof PostgresError) || error.sqlState !== "23505")
        throw error;
      // The losing transaction is fully rolled back before this fresh read. No write retry.
      const winner = await this.transactions.run((tx) => lookup(tx, identity));
      if (winner) return winner;
      throw new DataContractError("IDENTITY_CONFLICT");
    }
  }
}
