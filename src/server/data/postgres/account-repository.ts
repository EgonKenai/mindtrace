import "server-only";
import {
  aiProcessingConsentSchema,
  consentSubmissionSchema,
  type AiProcessingConsentSubmission,
  type ConsentSubmission,
} from "@/lib/validation/consent";
import {
  CONSENT_VERSIONS,
  CURRENT_AI_PROCESSING_CONSENT_ID,
  CURRENT_PRODUCT_CONSENT_ID,
} from "@/server/consent/constants";
import {
  accountDataSchema,
  accountDefaultsSchema,
  aiProcessingConsentDataSchema,
  productConsentDataSchema,
  type AccountData,
  type AccountDefaults,
  type AccountRepository,
  type AccountAccessSnapshot,
} from "../contracts/account";
import {
  DataContractError,
  userScopeSchema,
  type UserScope,
} from "../contracts/shared";
import { type DatabaseRow, PostgresPool } from "./connection";
import { PostgresError } from "./errors";
import { parseRepositoryData } from "./repository-data";
import { instantFromColumns } from "./time";
import { createUserTransactions, type TransactionQuery } from "./transaction";

const accountColumns = `app_user_id,locale,time_zone,status,display_name,safety_region,
 adult_confirmed_at_seconds::text AS adult_confirmed_at_seconds,adult_confirmed_at_nanoseconds::integer AS adult_confirmed_at_nanoseconds,
 created_at_seconds::text AS created_at_seconds,created_at_nanoseconds::integer AS created_at_nanoseconds,
 updated_at_seconds::text AS updated_at_seconds,updated_at_nanoseconds::integer AS updated_at_nanoseconds`;
const productColumns = `app_user_id,consent_id,privacy_accepted,privacy_version,product_boundary_accepted,product_boundary_version,locale,
 accepted_at_seconds::text AS accepted_at_seconds,accepted_at_nanoseconds::integer AS accepted_at_nanoseconds`;
const aiColumns = `app_user_id,consent_id,accepted,ai_processing_version,locale,decided_at_seconds::text AS decided_at_seconds,decided_at_nanoseconds::integer AS decided_at_nanoseconds`;

function mapAccount(row: DatabaseRow, scope: UserScope): AccountData | null {
  if (row.app_user_id !== scope.appUserId) return null;
  const adultAbsent =
    row.adult_confirmed_at_seconds === null &&
    row.adult_confirmed_at_nanoseconds === null;
  return parseRepositoryData(accountDataSchema, {
    locale: row.locale,
    timeZone: row.time_zone,
    status: row.status,
    displayName: row.display_name,
    safetyRegion: row.safety_region,
    ...(adultAbsent
      ? {}
      : {
          adultConfirmedAt: instantFromColumns(
            row.adult_confirmed_at_seconds,
            row.adult_confirmed_at_nanoseconds,
          ),
        }),
    createdAt: instantFromColumns(
      row.created_at_seconds,
      row.created_at_nanoseconds,
    ),
    updatedAt: instantFromColumns(
      row.updated_at_seconds,
      row.updated_at_nanoseconds,
    ),
  });
}

async function readAccount(
  tx: TransactionQuery,
  scope: UserScope,
): Promise<AccountData | null> {
  const result = await tx.query(
    `SELECT ${accountColumns} FROM mindtrace.accounts WHERE app_user_id=$1`,
    [scope.appUserId],
  );
  if (result.rows.length > 1) throw new PostgresError("invalid_data");
  return result.rows.length ? mapAccount(result.rows[0], scope) : null;
}

async function saveAiConsent(
  tx: TransactionQuery,
  scope: UserScope,
  input: AiProcessingConsentSubmission,
): Promise<void> {
  await tx.query(
    `INSERT INTO mindtrace.ai_processing_consents(app_user_id,consent_id,accepted,ai_processing_version,locale) VALUES ($1,$2,$3,$4,$5)
    ON CONFLICT(app_user_id,consent_id) DO UPDATE SET accepted=EXCLUDED.accepted,ai_processing_version=EXCLUDED.ai_processing_version,locale=EXCLUDED.locale`,
    [
      scope.appUserId,
      CURRENT_AI_PROCESSING_CONSENT_ID,
      input.accepted,
      CONSENT_VERSIONS.aiProcessing,
      input.locale,
    ],
  );
}

export class PostgresAccountRepository implements AccountRepository {
  private readonly transactions;
  constructor(pool: PostgresPool) {
    this.transactions = createUserTransactions(pool);
  }

  get(scope: UserScope): Promise<AccountData | null> {
    const owner = parseRepositoryData(userScopeSchema, scope);
    return this.transactions.run(owner, (tx) => readAccount(tx, owner));
  }

  async ensure(
    scope: UserScope,
    defaults: AccountDefaults,
  ): Promise<AccountData> {
    const owner = parseRepositoryData(userScopeSchema, scope);
    const initial = parseRepositoryData(accountDefaultsSchema, defaults);
    const account = await this.transactions.run(owner, async (tx) => {
      const existing = await readAccount(tx, owner);
      if (existing) return existing;
      await tx.query(
        "INSERT INTO mindtrace.accounts(app_user_id,locale,time_zone) VALUES ($1,$2,$3) ON CONFLICT(app_user_id) DO NOTHING",
        [owner.appUserId, initial.locale, initial.timeZone],
      );
      return readAccount(tx, owner);
    });
    if (!account) throw new DataContractError("NOT_FOUND");
    return account;
  }

  getAccessSnapshot(scope: UserScope): Promise<AccountAccessSnapshot> {
    const owner = parseRepositoryData(userScopeSchema, scope);
    return this.transactions.run(owner, async (tx) => {
      // One SQL statement gives account and both decisions the same MVCC snapshot.
      // JSONB is a whitelisted transport projection, not document storage.
      const result = await tx.query(
        `SELECT ${accountColumns},
        (SELECT to_jsonb(p) FROM (SELECT ${productColumns} FROM mindtrace.product_consents WHERE app_user_id=$1 AND consent_id=$2) p) AS product_consent,
        (SELECT to_jsonb(a) FROM (SELECT ${aiColumns} FROM mindtrace.ai_processing_consents WHERE app_user_id=$1 AND consent_id=$3) a) AS ai_consent
        FROM mindtrace.accounts WHERE app_user_id=$1`,
        [
          owner.appUserId,
          CURRENT_PRODUCT_CONSENT_ID,
          CURRENT_AI_PROCESSING_CONSENT_ID,
        ],
      );
      if (result.rows.length > 1) throw new PostgresError("invalid_data");
      const row = result.rows[0];
      const account = row ? mapAccount(row, owner) : null;
      if (!account)
        return { account: null, productConsent: null, aiConsent: null };
      const p = row.product_consent as DatabaseRow | null;
      const a = row.ai_consent as DatabaseRow | null;
      const productConsent =
        p &&
        p.app_user_id === owner.appUserId &&
        p.consent_id === CURRENT_PRODUCT_CONSENT_ID
          ? parseRepositoryData(productConsentDataSchema, {
              consentId: p.consent_id,
              privacyAccepted: p.privacy_accepted,
              privacyVersion: p.privacy_version,
              productBoundaryAccepted: p.product_boundary_accepted,
              productBoundaryVersion: p.product_boundary_version,
              locale: p.locale,
              acceptedAt: instantFromColumns(
                p.accepted_at_seconds,
                p.accepted_at_nanoseconds,
              ),
            })
          : null;
      const aiConsent =
        a &&
        a.app_user_id === owner.appUserId &&
        a.consent_id === CURRENT_AI_PROCESSING_CONSENT_ID
          ? parseRepositoryData(aiProcessingConsentDataSchema, {
              consentId: a.consent_id,
              accepted: a.accepted,
              aiProcessingVersion: a.ai_processing_version,
              locale: a.locale,
              decidedAt: instantFromColumns(
                a.decided_at_seconds,
                a.decided_at_nanoseconds,
              ),
            })
          : null;
      return { account, productConsent, aiConsent };
    });
  }

  async recordConsent(
    scope: UserScope,
    input: ConsentSubmission,
  ): Promise<void> {
    const owner = parseRepositoryData(userScopeSchema, scope);
    const parsed = parseRepositoryData(consentSubmissionSchema.strict(), input);
    const saved = await this.transactions.run(owner, async (tx) => {
      // Existing BEFORE UPDATE trigger replaces this marker with server time.
      // Conditional UPDATE holds the account lock through both consent writes.
      const updated = await tx.query(
        `UPDATE mindtrace.accounts SET locale=$2,time_zone=$3,adult_confirmed_at_seconds=0,adult_confirmed_at_nanoseconds=0
        WHERE app_user_id=$1 AND status='active' RETURNING app_user_id`,
        [owner.appUserId, parsed.locale, parsed.timeZone],
      );
      if (
        updated.rows.length !== 1 ||
        updated.rows[0].app_user_id !== owner.appUserId
      )
        return false;
      await tx.query(
        `INSERT INTO mindtrace.product_consents(app_user_id,consent_id,privacy_accepted,privacy_version,product_boundary_accepted,product_boundary_version,locale) VALUES ($1,$2,$3,$4,$5,$6,$7)
        ON CONFLICT(app_user_id,consent_id) DO UPDATE SET privacy_accepted=EXCLUDED.privacy_accepted,privacy_version=EXCLUDED.privacy_version,product_boundary_accepted=EXCLUDED.product_boundary_accepted,product_boundary_version=EXCLUDED.product_boundary_version,locale=EXCLUDED.locale`,
        [
          owner.appUserId,
          CURRENT_PRODUCT_CONSENT_ID,
          parsed.privacyAccepted,
          CONSENT_VERSIONS.privacy,
          parsed.productBoundaryAccepted,
          CONSENT_VERSIONS.productBoundary,
          parsed.locale,
        ],
      );
      await saveAiConsent(tx, owner, {
        accepted: parsed.aiProcessingAccepted,
        locale: parsed.locale,
      });
      return true;
    });
    if (!saved) throw new DataContractError("NOT_FOUND");
  }

  async recordAiProcessingConsent(
    scope: UserScope,
    input: AiProcessingConsentSubmission,
  ): Promise<void> {
    const owner = parseRepositoryData(userScopeSchema, scope);
    const parsed = parseRepositoryData(aiProcessingConsentSchema, input);
    const saved = await this.transactions.run(owner, async (tx) => {
      const account = await tx.query(
        "SELECT app_user_id FROM mindtrace.accounts WHERE app_user_id=$1 AND status='active' FOR UPDATE",
        [owner.appUserId],
      );
      if (
        account.rows.length !== 1 ||
        account.rows[0].app_user_id !== owner.appUserId
      )
        return false;
      await saveAiConsent(tx, owner, parsed);
      return true;
    });
    if (!saved) throw new DataContractError("NOT_FOUND");
  }
}
