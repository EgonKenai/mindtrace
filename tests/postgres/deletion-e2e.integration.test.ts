import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  ChinaRequestSecurity,
  opaque,
  sessionCookie,
} from "@/server/auth/china/security";
import { appUserIdSchema } from "@/server/data/contracts/shared";
import { handleChinaAccountDeletion } from "@/server/deletion/china-deletion-http";
import {
  CloudBaseCamDeletionAdapter,
  type CloudBaseCamHttpTransport,
} from "@/server/deletion/cloudbase-cam-v3";
import { AccountDeletionWorkerService } from "@/server/deletion/deletion-worker-service";
import {
  PostgresAccountDeletionGatewayRepository,
  PostgresDeletionWorkerRepository,
} from "@/server/deletion/postgres-deletion-repository";

function requireTestEnv(): {
  port: number;
  database: string;
  adminPassword: string;
  gatewayPassword: string;
  workerPassword: string;
} {
  if (process.env.MINDTRACE_DEL_TEST_AUTHORIZED !== "1") {
    throw new Error("LOCAL_DELETION_TS_INTEGRATION_NOT_AUTHORIZED");
  }
  const port = Number(process.env.MINDTRACE_DEL_TEST_PG_PORT);
  const database = process.env.MINDTRACE_DEL_TEST_PG_DB ?? "";
  const adminPassword = process.env.MINDTRACE_DEL_TEST_ADMIN_PW ?? "";
  const gatewayPassword = process.env.MINDTRACE_DEL_TEST_GW_PW ?? "";
  const workerPassword = process.env.MINDTRACE_DEL_TEST_WORKER_PW ?? "";
  if (
    port !== 55434 ||
    database !== "mindtrace_deletion_test" ||
    !adminPassword ||
    !gatewayPassword ||
    !workerPassword
  ) {
    throw new Error("LOCAL_DELETION_TS_INTEGRATION_TARGET_INVALID");
  }
  return { port, database, adminPassword, gatewayPassword, workerPassword };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

const ORIGIN = "https://cn.mindtrace.example";
const SYNTHETIC_CAM_CONFIG = {
  environmentId: "fictional-cn-deletion-env",
  region: "ap-shanghai",
  secretId: "SYNTHETIC_E2E_SECRET_ID",
  secretKey: "SYNTHETIC_E2E_SECRET_KEY",
} as const;

describe("P1-C Account Deletion TypeScript E2E against isolated PostgreSQL 16 (55434)", () => {
  let adminPool: Pool;
  let gatewayPool: Pool;
  let workerPool: Pool;
  let gatewayRepo: PostgresAccountDeletionGatewayRepository;
  let workerRepo: PostgresDeletionWorkerRepository;

  beforeAll(async () => {
    const env = requireTestEnv();
    const base = {
      host: "127.0.0.1",
      port: env.port,
      database: env.database,
      max: 2,
      connectionTimeoutMillis: 5000,
    };
    adminPool = new Pool({
      ...base,
      user: "postgres",
      password: env.adminPassword,
    });
    gatewayPool = new Pool({
      ...base,
      user: "mindtrace_del_gateway_test",
      password: env.gatewayPassword,
    });
    workerPool = new Pool({
      ...base,
      user: "mindtrace_del_worker_test",
      password: env.workerPassword,
    });
    gatewayRepo = new PostgresAccountDeletionGatewayRepository(gatewayPool);
    workerRepo = new PostgresDeletionWorkerRepository(workerPool);
  });

  afterAll(async () => {
    await Promise.all([
      adminPool?.end(),
      gatewayPool?.end(),
      workerPool?.end(),
    ]);
  });

  async function seedUser(userId: string, subject: string): Promise<void> {
    await adminPool.query(
      "INSERT INTO mindtrace.accounts(app_user_id, locale, time_zone) VALUES ($1, 'zh-CN', 'Asia/Shanghai')",
      [userId],
    );
    await adminPool.query(
      "INSERT INTO mindtrace.auth_identities(app_user_id, provider, issuer, subject) VALUES ($1, 'cloudbase', 'cloudbase:ap-shanghai:fictional-del', $2)",
      [userId, subject],
    );
    await adminPool.query(
      `INSERT INTO mindtrace.journal_entries(
        app_user_id, entry_id, mood, stress, energy, sleep_hours, sleep_quality,
        event_tags, note, occurred_at_seconds, occurred_at_nanoseconds,
        local_date, time_zone
      ) VALUES ($1, 'entry-e2e-1', 6, 4, 5, 7.0, 6, ARRAY['study'], 'fictional note', 1782259200, 1, '2026-06-24', 'Asia/Shanghai')`,
      [userId],
    );
  }

  async function makeTaskDue(deletionId: string): Promise<void> {
    await adminPool.query(
      `UPDATE mindtrace_deletion.tasks
       SET requested_at = now() - interval '31 days',
           scheduled_at = now() - interval '1 day',
           retry_deadline = now() + interval '13 days',
           next_attempt_at = now() - interval '1 day'
       WHERE deletion_id = $1::uuid`,
      [deletionId],
    );
  }

  it("runs HTTP request -> cancel -> re-request -> signed Mock CAM V3 worker -> physical 8-table cascade with zero collateral damage", async () => {
    const userA = `fictional-ts-a-${randomUUID().slice(0, 8)}`;
    const userB = `fictional-ts-b-${randomUUID().slice(0, 8)}`;
    const subA = `fictional-sub-a-${randomUUID().slice(0, 8)}`;
    const subB = `fictional-sub-b-${randomUUID().slice(0, 8)}`;
    await seedUser(userA, subA);
    await seedUser(userB, subB);

    const nowSec = Math.floor(Date.now() / 1000);
    const security = new ChinaRequestSecurity(
      ORIGIN,
      "cn-e2e-test",
      new Uint8Array(32).fill(9),
      () => nowSec,
    );
    const handle = opaque();
    const csrf = security.csrf(handle, "session");
    const scopeA = { appUserId: appUserIdSchema.parse(userA) };

    const callHttp = (action: string, body: unknown) =>
      handleChinaAccountDeletion(
        new Request(`${ORIGIN}/api/cn/account/deletion/${action}`, {
          method: "POST",
          headers: {
            origin: ORIGIN,
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
            cookie: `${sessionCookie}=${handle}`,
            "x-mindtrace-csrf": csrf,
          },
          body: JSON.stringify(body),
        }),
        action,
        {
          gateway: gatewayRepo,
          security,
          nowSeconds: () => nowSec,
          resolvePrincipal: async () => ({
            scope: scopeA,
            authenticatedAtSeconds: nowSec - 30,
          }),
        },
      );

    // 1. Initial status -> no active request
    const st0 = await callHttp("status", {});
    expect(st0.status).toBe(200);
    expect(await st0.json()).toEqual({ data: { hasActiveRequest: false } });

    // 2. Request deletion -> 201 + cookie cleared
    const req1 = await callHttp("request", { confirmPermanentDeletion: true });
    expect(req1.status).toBe(201);
    expect(req1.headers.get("set-cookie")).toContain("Max-Age=0");
    const req1Json = (await req1.json()) as { data: { deletionId: string } };
    const deletionId1 = req1Json.data.deletionId;

    // 3. Cancel during cooling-off -> 200 + account reactivated
    const cancel1 = await callHttp("cancel", { deletionId: deletionId1 });
    expect(cancel1.status).toBe(200);
    expect((await cancel1.json()) as unknown).toMatchObject({
      data: { deletionId: deletionId1, state: "cancelled" },
    });

    // 4. Re-request -> fresh deletionId2
    const req2 = await callHttp("request", { confirmPermanentDeletion: true });
    expect(req2.status).toBe(201);
    const req2Json = (await req2.json()) as { data: { deletionId: string } };
    const deletionId2 = req2Json.data.deletionId;
    expect(deletionId2).not.toBe(deletionId1);

    // 5. Make due and run Worker with real CAM V3 signer + pure in-memory mock transport
    await makeTaskDue(deletionId2);
    const mockTransport = vi.fn<CloudBaseCamHttpTransport>(async (request) => {
      const action = request.headers["X-TC-Action"];
      expect(request.headers.Authorization).toMatch(
        /^TC3-HMAC-SHA256 Credential=/,
      );
      if (action === "DeleteUsers") {
        expect(JSON.parse(request.body)).toEqual({
          EnvId: SYNTHETIC_CAM_CONFIG.environmentId,
          Uids: [subA],
        });
        return jsonResponse({
          Response: {
            RequestId: "req-e2e-del-a",
            Data: { SuccessCount: 1, FailedCount: 0 },
          },
        });
      }
      if (action === "DescribeUserList") {
        expect(JSON.parse(request.body)).toEqual({
          EnvId: SYNTHETIC_CAM_CONFIG.environmentId,
          UidList: [subA],
          PageNo: 1,
          PageSize: 20,
        });
        return jsonResponse({
          Response: {
            RequestId: "req-e2e-desc-a",
            Data: { Total: 0, UserList: [] },
          },
        });
      }
      throw new Error(`unexpected action ${String(action)}`);
    });

    const camAdapter = new CloudBaseCamDeletionAdapter(
      SYNTHETIC_CAM_CONFIG,
      mockTransport,
      { nowSeconds: () => nowSec },
    );
    const worker = new AccountDeletionWorkerService(workerRepo, camAdapter);
    const batch = await worker.runOnce();

    expect(batch.results).toContainEqual(
      expect.objectContaining({
        deletionId: deletionId2,
        outcome: "completed",
      }),
    );
    expect(mockTransport).toHaveBeenCalledTimes(2);
    expect(mockTransport.mock.calls[0][0].headers["X-TC-Action"]).toBe(
      "DeleteUsers",
    );
    expect(mockTransport.mock.calls[1][0].headers["X-TC-Action"]).toBe(
      "DescribeUserList",
    );

    // 6. Verify real PG 16 physical cascade for user A, minimal audit retained, user B intact
    const accA = await adminPool.query(
      "SELECT count(*)::int AS c FROM mindtrace.accounts WHERE app_user_id = $1",
      [userA],
    );
    const idA = await adminPool.query(
      "SELECT count(*)::int AS c FROM mindtrace.auth_identities WHERE app_user_id = $1",
      [userA],
    );
    const jA = await adminPool.query(
      "SELECT count(*)::int AS c FROM mindtrace.journal_entries WHERE app_user_id = $1",
      [userA],
    );
    const taskAudit = await adminPool.query(
      "SELECT state, upstream_status, app_user_id FROM mindtrace_deletion.tasks WHERE deletion_id = $1::uuid",
      [deletionId2],
    );
    const accB = await adminPool.query(
      "SELECT status FROM mindtrace.accounts WHERE app_user_id = $1",
      [userB],
    );

    expect(accA.rows[0].c).toBe(0);
    expect(idA.rows[0].c).toBe(0);
    expect(jA.rows[0].c).toBe(0);
    expect(taskAudit.rows[0]).toEqual({
      state: "completed",
      upstream_status: "verified_deleted",
      app_user_id: null,
    });
    expect(accB.rows[0].status).toBe("active");
  });

  it("enforces reconciliation_required on DeleteUsers 5xx and never re-sends DeleteUsers on reclaimed delete_dispatched", async () => {
    const userC = `fictional-ts-c-${randomUUID().slice(0, 8)}`;
    const subC = `fictional-sub-c-${randomUUID().slice(0, 8)}`;
    await seedUser(userC, subC);
    const reqC = await gatewayRepo.requestDeletion({
      appUserId: appUserIdSchema.parse(userC),
    });
    await makeTaskDue(reqC.deletionId);

    const fiveXxTransport = vi.fn<CloudBaseCamHttpTransport>(async () =>
      jsonResponse({ Response: { RequestId: "req-502" } }, 502),
    );
    const workerC = new AccountDeletionWorkerService(
      workerRepo,
      new CloudBaseCamDeletionAdapter(SYNTHETIC_CAM_CONFIG, fiveXxTransport),
    );
    const outcomeC = await workerC.processTask(reqC.deletionId);
    expect(outcomeC).toMatchObject({
      deletionId: reqC.deletionId,
      outcome: "reconciliation_required",
      errorCategory: "upstream_server_error",
    });

    const rowC = await adminPool.query(
      "SELECT state, upstream_status, last_error_category FROM mindtrace_deletion.tasks WHERE deletion_id = $1::uuid",
      [reqC.deletionId],
    );
    const accC = await adminPool.query(
      "SELECT status FROM mindtrace.accounts WHERE app_user_id = $1",
      [userC],
    );
    expect(rowC.rows[0]).toEqual({
      state: "reconciliation_required",
      upstream_status: "reconciliation_required",
      last_error_category: "upstream_server_error",
    });
    expect(accC.rows[0].status).toBe("deletion_requested");

    // Reclaimed delete_dispatched must ONLY call DescribeUserList, never DeleteUsers
    const userD = `fictional-ts-d-${randomUUID().slice(0, 8)}`;
    const subD = `fictional-sub-d-${randomUUID().slice(0, 8)}`;
    await seedUser(userD, subD);
    const reqD = await gatewayRepo.requestDeletion({
      appUserId: appUserIdSchema.parse(userD),
    });
    await makeTaskDue(reqD.deletionId);

    const crashedClaim = await workerRepo.claimTask({
      deletionId: reqD.deletionId,
      operationId: randomUUID(),
      leaseSeconds: 60,
    });
    await workerRepo.markUpstreamDispatched({
      deletionId: reqD.deletionId,
      expectedVersion: crashedClaim.taskVersion,
      expectedLeaseEpoch: crashedClaim.leaseEpoch,
      operationId: (
        await adminPool.query(
          "SELECT active_operation_id FROM mindtrace_deletion.tasks WHERE deletion_id = $1::uuid",
          [reqD.deletionId],
        )
      ).rows[0].active_operation_id as string,
    });
    await adminPool.query(
      "UPDATE mindtrace_deletion.tasks SET lease_until = clock_timestamp() - interval '1 second' WHERE deletion_id = $1::uuid",
      [reqD.deletionId],
    );

    const reclaimTransport = vi.fn<CloudBaseCamHttpTransport>(async (req) => {
      expect(req.headers["X-TC-Action"]).toBe("DescribeUserList");
      return jsonResponse({
        Response: {
          RequestId: "req-reclaim-desc",
          Data: { Total: 0, UserList: [] },
        },
      });
    });
    const workerD = new AccountDeletionWorkerService(
      workerRepo,
      new CloudBaseCamDeletionAdapter(SYNTHETIC_CAM_CONFIG, reclaimTransport),
    );
    const outcomeD = await workerD.processTask(reqD.deletionId);
    expect(outcomeD.outcome).toBe("completed");
    expect(reclaimTransport).toHaveBeenCalledTimes(1);
    const accD = await adminPool.query(
      "SELECT count(*)::int AS c FROM mindtrace.accounts WHERE app_user_id = $1",
      [userD],
    );
    expect(accD.rows[0].c).toBe(0);
  });
});
