import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";

import {
  canTransitionPlanSuggestionStatus,
  CHINA_LONG_TERM_SCHEMA_VERSION,
  CHINA_P2B_EXPORT_LIMITS,
  chinaActionPlanRecordSchema,
  chinaAiDraftMetadataSchema,
  chinaPlanActionRecordSchema,
  chinaPlanSuggestionRecordSchema,
  createPlanActionInputSchema,
  createPlanInputSchema,
  providerPlanSuggestionOutputSchema,
  updatePlanActionInputSchema,
  updatePlanInputSchema,
  type ChinaActionPlanRecord,
  type ChinaAiDraftMetadata,
  type ChinaAiDraftSafetyLabel,
  type ChinaPlanActionRecord,
  type ChinaPlanSuggestionRecord,
} from "@/lib/validation/china-long-term-plans";
import type { LongTermSummaryWindow } from "@/features/long-term/model";
import {
  localDateSchema,
  userScopeSchema,
  type UserScope,
} from "../contracts/shared";
import { PostgresPool, type DatabaseRow } from "./connection";
import { PostgresError } from "./errors";
import { parseRepositoryData } from "./repository-data";
import { createUserTransactions, type TransactionQuery } from "./transaction";

const resourceIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/);

const listLimitSchema = z
  .number()
  .int()
  .min(1)
  .max(CHINA_P2B_EXPORT_LIMITS.maxActionPlans);

const createPlanSuggestionDraftInputSchema = providerPlanSuggestionOutputSchema
  .extend({
    summaryWindow: z.union([z.literal(7), z.literal(14), z.literal(30)]),
    startDate: localDateSchema,
    endDate: localDateSchema,
    safetyLabel: z.enum(["low_risk", "safe_fallback"]),
    metadata: chinaAiDraftMetadataSchema.default({}),
  })
  .strict()
  .refine((value) => value.endDate >= value.startDate);

export type CreatePlanSuggestionDraftInput = {
  readonly summaryWindow: LongTermSummaryWindow;
  readonly startDate: string;
  readonly endDate: string;
  readonly safetyLabel: ChinaAiDraftSafetyLabel;
  readonly title: string;
  readonly description: string;
  readonly rationale: string;
  readonly linkedTags: readonly string[];
  readonly suggestedActions: readonly {
    readonly title: string;
    readonly description: string;
    readonly linkedTags: readonly string[];
    readonly suggestedDueInDays: number;
  }[];
  readonly metadata?: ChinaAiDraftMetadata;
};

const acceptSuggestionOptionsSchema = z
  .object({
    startDate: localDateSchema,
  })
  .strict();

const planColumns =
  "app_user_id,plan_id,title,description,status,source_type,source_suggestion_id,start_date,target_date,check_in_frequency,linked_tags,schema_version,created_at,updated_at";
const actionColumns =
  "app_user_id,plan_id,action_id,title,description,status,due_date,completed_at,schema_version,created_at,updated_at";
const suggestionColumns =
  "app_user_id,suggestion_id,summary_window,start_date,end_date,status,safety_label,title,description,rationale,linked_tags,suggested_actions,accepted_plan_id,metadata,schema_version,generated_at,updated_at";

function formatPgDate(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    return value.length >= 10 ? value.slice(0, 10) : value;
  }
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString().slice(0, 10);
  }
  throw new PostgresError("invalid_data");
}

function formatPgTimestamp(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString();
  }
  throw new PostgresError("invalid_data");
}

function addLocalDays(localDate: string, days: number): string {
  const [year, month, day] = localDate.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  const y = String(date.getUTCFullYear()).padStart(4, "0");
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function assertRowOwner(row: DatabaseRow, scope: UserScope): void {
  if (row.app_user_id !== scope.appUserId) {
    throw new PostgresError("permission");
  }
}

function mapActionRow(
  row: DatabaseRow,
  scope: UserScope,
): ChinaPlanActionRecord {
  assertRowOwner(row, scope);
  return parseRepositoryData(chinaPlanActionRecordSchema, {
    id: row.action_id,
    planId: row.plan_id,
    title: row.title,
    description: row.description,
    status: row.status,
    dueDate: formatPgDate(row.due_date),
    completedAt: formatPgTimestamp(row.completed_at),
    schemaVersion: Number(row.schema_version),
    createdAt: formatPgTimestamp(row.created_at),
    updatedAt: formatPgTimestamp(row.updated_at),
  });
}

function mapPlanRow(
  row: DatabaseRow,
  scope: UserScope,
  actions: ChinaPlanActionRecord[],
): ChinaActionPlanRecord {
  assertRowOwner(row, scope);
  return parseRepositoryData(chinaActionPlanRecordSchema, {
    id: row.plan_id,
    title: row.title,
    description: row.description,
    status: row.status,
    sourceType: row.source_type,
    sourceSuggestionId: row.source_suggestion_id ?? null,
    startDate: formatPgDate(row.start_date),
    targetDate: formatPgDate(row.target_date),
    checkInFrequency: row.check_in_frequency,
    linkedTags: row.linked_tags,
    actions,
    schemaVersion: Number(row.schema_version),
    createdAt: formatPgTimestamp(row.created_at),
    updatedAt: formatPgTimestamp(row.updated_at),
  });
}

function mapSuggestionRow(
  row: DatabaseRow,
  scope: UserScope,
): ChinaPlanSuggestionRecord {
  assertRowOwner(row, scope);
  return parseRepositoryData(chinaPlanSuggestionRecordSchema, {
    id: row.suggestion_id,
    summaryWindow: Number(row.summary_window),
    startDate: formatPgDate(row.start_date),
    endDate: formatPgDate(row.end_date),
    status: row.status,
    safetyLabel: row.safety_label,
    title: row.title,
    description: row.description,
    rationale: row.rationale,
    linkedTags: row.linked_tags,
    suggestedActions: row.suggested_actions,
    acceptedPlanId: row.accepted_plan_id ?? null,
    metadata: row.metadata ?? {},
    schemaVersion: Number(row.schema_version),
    generatedAt: formatPgTimestamp(row.generated_at),
    updatedAt: formatPgTimestamp(row.updated_at),
  });
}

async function fetchActionsForPlans(
  tx: TransactionQuery,
  owner: UserScope,
  planIds: readonly string[],
): Promise<Map<string, ChinaPlanActionRecord[]>> {
  const grouped = new Map<string, ChinaPlanActionRecord[]>();
  if (planIds.length === 0) return grouped;

  const result = await tx.query(
    `SELECT ${actionColumns}
     FROM mindtrace.plan_actions
     WHERE app_user_id = $1 AND plan_id = ANY($2::text[])
     ORDER BY created_at ASC, action_id COLLATE "C" ASC`,
    [owner.appUserId, planIds],
  );

  for (const row of result.rows) {
    const action = mapActionRow(row, owner);
    const list = grouped.get(action.planId);
    if (list) {
      list.push(action);
    } else {
      grouped.set(action.planId, [action]);
    }
  }
  return grouped;
}

export class PostgresPlansRepository {
  private readonly transactions;

  constructor(pool: PostgresPool) {
    this.transactions = createUserTransactions(pool);
  }

  async listPlans(
    scope: UserScope,
    limit = 100,
  ): Promise<ChinaActionPlanRecord[]> {
    const owner = parseRepositoryData(userScopeSchema, scope);
    const safeLimit = parseRepositoryData(listLimitSchema, limit);

    return this.transactions.run(owner, async (tx) => {
      const plansResult = await tx.query(
        `SELECT ${planColumns}
         FROM mindtrace.action_plans
         WHERE app_user_id = $1
         ORDER BY updated_at DESC, plan_id COLLATE "C" DESC
         LIMIT $2`,
        [owner.appUserId, safeLimit],
      );

      if (plansResult.rows.length === 0) return [];

      const planIds = plansResult.rows.map((row) => {
        assertRowOwner(row, owner);
        return parseRepositoryData(resourceIdSchema, row.plan_id);
      });
      const actionsByPlan = await fetchActionsForPlans(tx, owner, planIds);

      return plansResult.rows.map((row) => {
        const planId = String(row.plan_id);
        return mapPlanRow(row, owner, actionsByPlan.get(planId) ?? []);
      });
    });
  }

  async getPlan(
    scope: UserScope,
    planId: string,
  ): Promise<ChinaActionPlanRecord | null> {
    const owner = parseRepositoryData(userScopeSchema, scope);
    const id = parseRepositoryData(resourceIdSchema, planId);

    return this.transactions.run(owner, async (tx) => {
      const planResult = await tx.query(
        `SELECT ${planColumns}
         FROM mindtrace.action_plans
         WHERE app_user_id = $1 AND plan_id = $2`,
        [owner.appUserId, id],
      );

      if (planResult.rows.length === 0) return null;
      if (planResult.rows.length !== 1) {
        throw new PostgresError("invalid_data");
      }

      const actionsByPlan = await fetchActionsForPlans(tx, owner, [id]);
      return mapPlanRow(planResult.rows[0], owner, actionsByPlan.get(id) ?? []);
    });
  }

  async createManualPlan(
    scope: UserScope,
    input: unknown,
  ): Promise<ChinaActionPlanRecord> {
    const owner = parseRepositoryData(userScopeSchema, scope);
    const parsed = parseRepositoryData(createPlanInputSchema, input);
    const planId = randomUUID();

    return this.transactions.runActive(owner, async (tx) => {
      const result = await tx.query(
        `INSERT INTO mindtrace.action_plans(
          app_user_id,plan_id,title,description,status,source_type,source_suggestion_id,
          start_date,target_date,check_in_frequency,linked_tags
        )
        VALUES ($1,$2,$3,$4,'active','manual',NULL,$5,$6,$7,$8)
        RETURNING ${planColumns}`,
        [
          owner.appUserId,
          planId,
          parsed.title,
          parsed.description,
          parsed.startDate,
          parsed.targetDate,
          parsed.checkInFrequency,
          parsed.linkedTags,
        ],
      );
      if (result.rows.length !== 1) {
        throw new PostgresError("invalid_data");
      }
      return mapPlanRow(result.rows[0], owner, []);
    });
  }

  async updatePlan(
    scope: UserScope,
    planId: string,
    input: unknown,
  ): Promise<ChinaActionPlanRecord | null> {
    const owner = parseRepositoryData(userScopeSchema, scope);
    const id = parseRepositoryData(resourceIdSchema, planId);
    const parsed = parseRepositoryData(updatePlanInputSchema, input);

    const assignments: string[] = [];
    const params: unknown[] = [owner.appUserId, id];
    const columnMap = [
      ["title", "title"],
      ["description", "description"],
      ["status", "status"],
      ["startDate", "start_date"],
      ["targetDate", "target_date"],
      ["checkInFrequency", "check_in_frequency"],
      ["linkedTags", "linked_tags"],
    ] as const;

    for (const [field, column] of columnMap) {
      if (parsed[field] !== undefined) {
        params.push(parsed[field]);
        assignments.push(`${column} = $${params.length}`);
      }
    }

    if (assignments.length === 0) {
      throw new PostgresError("invalid_data");
    }

    return this.transactions.runActive(owner, async (tx) => {
      const result = await tx.query(
        `UPDATE mindtrace.action_plans
         SET ${assignments.join(", ")}
         WHERE app_user_id = $1 AND plan_id = $2
         RETURNING ${planColumns}`,
        params,
      );
      if (result.rows.length === 0) return null;
      if (result.rows.length !== 1) {
        throw new PostgresError("invalid_data");
      }
      const actionsByPlan = await fetchActionsForPlans(tx, owner, [id]);
      return mapPlanRow(result.rows[0], owner, actionsByPlan.get(id) ?? []);
    });
  }

  async deletePlan(scope: UserScope, planId: string): Promise<boolean> {
    const owner = parseRepositoryData(userScopeSchema, scope);
    const id = parseRepositoryData(resourceIdSchema, planId);

    return this.transactions.runActive(owner, async (tx) => {
      const result = await tx.query(
        `DELETE FROM mindtrace.action_plans
         WHERE app_user_id = $1 AND plan_id = $2`,
        [owner.appUserId, id],
      );
      return (result.rowCount ?? 0) === 1;
    });
  }

  async createAction(
    scope: UserScope,
    planId: string,
    input: unknown,
  ): Promise<ChinaPlanActionRecord | null> {
    const owner = parseRepositoryData(userScopeSchema, scope);
    const id = parseRepositoryData(resourceIdSchema, planId);
    const parsed = parseRepositoryData(createPlanActionInputSchema, input);
    const actionId = randomUUID();

    return this.transactions.runActive(owner, async (tx) => {
      const planCheck = await tx.query(
        `SELECT plan_id FROM mindtrace.action_plans
         WHERE app_user_id = $1 AND plan_id = $2
         FOR SHARE`,
        [owner.appUserId, id],
      );
      if (planCheck.rows.length === 0) return null;

      const result = await tx.query(
        `INSERT INTO mindtrace.plan_actions(
          app_user_id,plan_id,action_id,title,description,status,due_date
        )
        VALUES ($1,$2,$3,$4,$5,'todo',$6)
        RETURNING ${actionColumns}`,
        [
          owner.appUserId,
          id,
          actionId,
          parsed.title,
          parsed.description,
          parsed.dueDate,
        ],
      );
      if (result.rows.length !== 1) {
        throw new PostgresError("invalid_data");
      }
      return mapActionRow(result.rows[0], owner);
    });
  }

  async updateAction(
    scope: UserScope,
    planId: string,
    actionId: string,
    input: unknown,
  ): Promise<ChinaPlanActionRecord | null> {
    const owner = parseRepositoryData(userScopeSchema, scope);
    const pId = parseRepositoryData(resourceIdSchema, planId);
    const aId = parseRepositoryData(resourceIdSchema, actionId);
    const parsed = parseRepositoryData(updatePlanActionInputSchema, input);

    const assignments: string[] = [];
    const params: unknown[] = [owner.appUserId, pId, aId];
    const columnMap = [
      ["title", "title"],
      ["description", "description"],
      ["status", "status"],
      ["dueDate", "due_date"],
    ] as const;

    for (const [field, column] of columnMap) {
      if (parsed[field] !== undefined) {
        params.push(parsed[field]);
        assignments.push(`${column} = $${params.length}`);
      }
    }

    if (assignments.length === 0) {
      throw new PostgresError("invalid_data");
    }

    return this.transactions.runActive(owner, async (tx) => {
      const result = await tx.query(
        `UPDATE mindtrace.plan_actions
         SET ${assignments.join(", ")}
         WHERE app_user_id = $1 AND plan_id = $2 AND action_id = $3
         RETURNING ${actionColumns}`,
        params,
      );
      if (result.rows.length === 0) return null;
      if (result.rows.length !== 1) {
        throw new PostgresError("invalid_data");
      }
      return mapActionRow(result.rows[0], owner);
    });
  }

  async deleteAction(
    scope: UserScope,
    planId: string,
    actionId: string,
  ): Promise<boolean> {
    const owner = parseRepositoryData(userScopeSchema, scope);
    const pId = parseRepositoryData(resourceIdSchema, planId);
    const aId = parseRepositoryData(resourceIdSchema, actionId);

    return this.transactions.runActive(owner, async (tx) => {
      const result = await tx.query(
        `DELETE FROM mindtrace.plan_actions
         WHERE app_user_id = $1 AND plan_id = $2 AND action_id = $3`,
        [owner.appUserId, pId, aId],
      );
      return (result.rowCount ?? 0) === 1;
    });
  }

  async listSuggestions(
    scope: UserScope,
    limit = 50,
  ): Promise<ChinaPlanSuggestionRecord[]> {
    const owner = parseRepositoryData(userScopeSchema, scope);
    const safeLimit = parseRepositoryData(listLimitSchema, limit);

    return this.transactions.run(owner, async (tx) => {
      const result = await tx.query(
        `SELECT ${suggestionColumns}
         FROM mindtrace.plan_suggestions
         WHERE app_user_id = $1
         ORDER BY generated_at DESC, suggestion_id COLLATE "C" DESC
         LIMIT $2`,
        [owner.appUserId, safeLimit],
      );
      return result.rows.map((row) => mapSuggestionRow(row, owner));
    });
  }

  async getSuggestion(
    scope: UserScope,
    suggestionId: string,
  ): Promise<ChinaPlanSuggestionRecord | null> {
    const owner = parseRepositoryData(userScopeSchema, scope);
    const id = parseRepositoryData(resourceIdSchema, suggestionId);

    return this.transactions.run(owner, async (tx) => {
      const result = await tx.query(
        `SELECT ${suggestionColumns}
         FROM mindtrace.plan_suggestions
         WHERE app_user_id = $1 AND suggestion_id = $2`,
        [owner.appUserId, id],
      );
      if (result.rows.length === 0) return null;
      if (result.rows.length !== 1) {
        throw new PostgresError("invalid_data");
      }
      return mapSuggestionRow(result.rows[0], owner);
    });
  }

  async createSuggestionDraft(
    scope: UserScope,
    input: CreatePlanSuggestionDraftInput,
  ): Promise<ChinaPlanSuggestionRecord> {
    const owner = parseRepositoryData(userScopeSchema, scope);
    const parsed = parseRepositoryData(
      createPlanSuggestionDraftInputSchema,
      input,
    );
    const suggestionId = randomUUID();

    return this.transactions.runActive(owner, async (tx) => {
      const result = await tx.query(
        `INSERT INTO mindtrace.plan_suggestions(
          app_user_id,suggestion_id,summary_window,start_date,end_date,status,
          safety_label,title,description,rationale,linked_tags,suggested_actions,metadata
        )
        VALUES ($1,$2,$3,$4,$5,'draft',$6,$7,$8,$9,$10,$11::jsonb,$12::jsonb)
        RETURNING ${suggestionColumns}`,
        [
          owner.appUserId,
          suggestionId,
          parsed.summaryWindow,
          parsed.startDate,
          parsed.endDate,
          parsed.safetyLabel,
          parsed.title,
          parsed.description,
          parsed.rationale,
          parsed.linkedTags,
          JSON.stringify(parsed.suggestedActions),
          JSON.stringify(parsed.metadata),
        ],
      );
      if (result.rows.length !== 1) {
        throw new PostgresError("invalid_data");
      }
      return mapSuggestionRow(result.rows[0], owner);
    });
  }

  async acceptSuggestion(
    scope: UserScope,
    suggestionId: string,
    options: { readonly startDate: string },
  ): Promise<{
    readonly plan: ChinaActionPlanRecord;
    readonly suggestion: ChinaPlanSuggestionRecord;
  } | null> {
    const owner = parseRepositoryData(userScopeSchema, scope);
    const id = parseRepositoryData(resourceIdSchema, suggestionId);
    const parsedOptions = parseRepositoryData(
      acceptSuggestionOptionsSchema,
      options,
    );

    return this.transactions.runActive(owner, async (tx) => {
      const locked = await tx.query(
        `SELECT ${suggestionColumns}
         FROM mindtrace.plan_suggestions
         WHERE app_user_id = $1 AND suggestion_id = $2
         FOR UPDATE`,
        [owner.appUserId, id],
      );
      if (locked.rows.length === 0) return null;
      if (locked.rows.length !== 1) {
        throw new PostgresError("invalid_data");
      }

      const current = mapSuggestionRow(locked.rows[0], owner);
      if (!canTransitionPlanSuggestionStatus(current.status, "accepted")) {
        throw new PostgresError("conflict");
      }

      const planId = randomUUID();
      const maxDueDays = Math.max(
        0,
        ...current.suggestedActions.map((item) => item.suggestedDueInDays),
      );
      const targetDate =
        maxDueDays > 0
          ? addLocalDays(parsedOptions.startDate, maxDueDays)
          : null;

      const planInsert = await tx.query(
        `INSERT INTO mindtrace.action_plans(
          app_user_id,plan_id,title,description,status,source_type,source_suggestion_id,
          start_date,target_date,check_in_frequency,linked_tags
        )
        VALUES ($1,$2,$3,$4,'active','ai_suggested',$5,$6,$7,'none',$8)
        RETURNING ${planColumns}`,
        [
          owner.appUserId,
          planId,
          current.title,
          current.description,
          id,
          parsedOptions.startDate,
          targetDate,
          current.linkedTags,
        ],
      );
      if (planInsert.rows.length !== 1) {
        throw new PostgresError("invalid_data");
      }

      const createdActions: ChinaPlanActionRecord[] = [];
      for (const item of current.suggestedActions) {
        const actionId = randomUUID();
        const dueDate = addLocalDays(
          parsedOptions.startDate,
          item.suggestedDueInDays,
        );
        const actionInsert = await tx.query(
          `INSERT INTO mindtrace.plan_actions(
            app_user_id,plan_id,action_id,title,description,status,due_date
          )
          VALUES ($1,$2,$3,$4,$5,'todo',$6)
          RETURNING ${actionColumns}`,
          [
            owner.appUserId,
            planId,
            actionId,
            item.title,
            item.description,
            dueDate,
          ],
        );
        if (actionInsert.rows.length !== 1) {
          throw new PostgresError("invalid_data");
        }
        createdActions.push(mapActionRow(actionInsert.rows[0], owner));
      }

      const updatedSuggestion = await tx.query(
        `UPDATE mindtrace.plan_suggestions
         SET status = 'accepted', accepted_plan_id = $3
         WHERE app_user_id = $1 AND suggestion_id = $2
         RETURNING ${suggestionColumns}`,
        [owner.appUserId, id, planId],
      );
      if (updatedSuggestion.rows.length !== 1) {
        throw new PostgresError("invalid_data");
      }

      return {
        plan: mapPlanRow(planInsert.rows[0], owner, createdActions),
        suggestion: mapSuggestionRow(updatedSuggestion.rows[0], owner),
      };
    });
  }

  async dismissSuggestion(
    scope: UserScope,
    suggestionId: string,
  ): Promise<ChinaPlanSuggestionRecord | null> {
    const owner = parseRepositoryData(userScopeSchema, scope);
    const id = parseRepositoryData(resourceIdSchema, suggestionId);

    return this.transactions.runActive(owner, async (tx) => {
      const locked = await tx.query(
        `SELECT ${suggestionColumns}
         FROM mindtrace.plan_suggestions
         WHERE app_user_id = $1 AND suggestion_id = $2
         FOR UPDATE`,
        [owner.appUserId, id],
      );
      if (locked.rows.length === 0) return null;
      if (locked.rows.length !== 1) {
        throw new PostgresError("invalid_data");
      }

      const current = mapSuggestionRow(locked.rows[0], owner);
      if (!canTransitionPlanSuggestionStatus(current.status, "dismissed")) {
        throw new PostgresError("conflict");
      }

      const updated = await tx.query(
        `UPDATE mindtrace.plan_suggestions
         SET status = 'dismissed', accepted_plan_id = NULL
         WHERE app_user_id = $1 AND suggestion_id = $2
         RETURNING ${suggestionColumns}`,
        [owner.appUserId, id],
      );
      if (updated.rows.length !== 1) {
        throw new PostgresError("invalid_data");
      }
      return mapSuggestionRow(updated.rows[0], owner);
    });
  }

  async deleteSuggestion(
    scope: UserScope,
    suggestionId: string,
  ): Promise<boolean> {
    const owner = parseRepositoryData(userScopeSchema, scope);
    const id = parseRepositoryData(resourceIdSchema, suggestionId);

    return this.transactions.runActive(owner, async (tx) => {
      const result = await tx.query(
        `DELETE FROM mindtrace.plan_suggestions
         WHERE app_user_id = $1 AND suggestion_id = $2`,
        [owner.appUserId, id],
      );
      return (result.rowCount ?? 0) === 1;
    });
  }
}

export { CHINA_LONG_TERM_SCHEMA_VERSION };
