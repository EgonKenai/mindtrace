# MindTrace 实时断点交接（2026-11-26）

## 1. 当前进度

- **已完成阶段**：**P1-C（中国大陆版账户删除）** 全部本地与云端协议验证已闭环。
- **当前阶段**：**P1-D（中国大陆版用户原始数据导出）**，已完成 **Step 1（导出契约与 Schema）**、**Step 2（PostgreSQL 只读导出 Repository 与聚合 Service）**、**Step 3（导出 HTTP Handler 与 Next.js API 路由）**、**Step 4（导出简体中文文案、前端下载助手与面板 UI）** 与 **Step 5（新增 `0006` 只读导出权限迁移 SQL 与离线迁移契约单测，绿灯区纯离线）**。

## 2. 本步改动

- `db/postgres/migrations/0006_account_export_readonly.up.sql`：新增只读导出权限迁移（严禁改动 `0001–0005`）；校验 PG 16 / UTF8 / superuser / 事务咨询锁 / `0001–0005` 精确 SHA-256 校验和与策略幂等；以 `mindtrace_feedback_owner` 仅向 `mindtrace_app` 授予 `mindtrace_feedback.entries` 最小列只读权限（`app_user_id, entry_id, revision, state, result, metadata, updated_at`，刻意排除 `operation_id`、`created_at` 与一切写权限），并创建行级隔离策略 `export_feedback_select`（`app_user_id = mindtrace.current_app_user_id() AND state = 'succeeded'`）；登记 `version = 6`。
- `db/postgres/migrations/0006_account_export_readonly.down.sql`：新增受限开发回滚脚本（仅限 `mindtrace_schema_test`、`127.0.0.1:55432`、显式开关与校验和、空库），移除 `export_feedback_select` 策略、收回 `SELECT` 权限并删除 `version = 6` 登记。
- `tests/unit/postgres-migrations.test.ts`：在配对迁移文件清单中登记 `0006_account_export_readonly.{up,down}.sql`。
- `tests/unit/china-export-migration.test.ts`：新增 3 项离线静态守卫单测，验证 `0006` 前置守卫与 `0001–0005` 真实 SHA-256 校验和、最小列只读与 RLS 策略、与 `PostgresExportRepository` 查询列对齐、禁用写权限/`SECURITY DEFINER`/`BYPASSRLS` 以及 `down` 回滚守卫。
- `docs/CURRENT_HANDOVER.md`：更新断点交接。

## 3. 验证状态（严格分层）

- **已通过（本步离线）**：
  - 针对性单测：`china-export-migration.test.ts`（3/3）+ `postgres-migrations.test.ts`（22/22）+ `deletion-migration.test.ts`（9/9）+ `china-export-{schema,service,http,ui}.test.ts`（40/40）：**7 文件 / 74/74 全绿**；
  - `tsc --noEmit`（0 errors）、`eslint . --max-warnings=0`（0 errors / 0 warnings）、`prettier --check`（本步修改的 2 个 TS 测试文件全绿）。
- **已通过（前期 P1-C 真实协议与隔离验证，只读保留）**：
  - 浏览器 `--probe` 10/10、隔离 PG 16 删除集成 7/7、CAM V3 非生产实测 4/4。
- **未执行**：全量离线单测重跑、本地浏览器测试宿主挂载 `export`、隔离 PG 16 实库执行 `0006` 与导出 RLS/跨用户隔离集成测试、固定 V2 集群（`55433`）应用 `0005`/`0006`、真实 CloudBase 生产登录与真实 Qwen API。

## 4. 证据与阻断

- **最新真实证据（只读保留）**：
  - 浏览器 `--probe` 10/10：`.tmp/china-browser-445db1ad-3c6c-4a98-aa53-3251667782c9.json`
  - 隔离 PG 16 删除集成 7/7：`.tmp/postgres-deletion-9b382a987ab24e25bc9f62e17abfe4a1/result.json`
  - CAM V3 二轮 `--live` 4/4：`.tmp/cloudbase-cam-probe-cfb53201b5c94e4ba528ff4affffcab6/result.json`
- **当前未解决阻断项 / 上线前待决事项**：
  1. **安全收尾**：用户侧需确认已在腾讯云 CAM 控制台禁用或删除非生产探针测试密钥（`mindtrace-probe-test`）。
  2. **导出实库验证待执行**：`0006_account_export_readonly.up.sql` 已完成离线编写与静态守卫单测，尚未在隔离 PG 16 实例执行实库验证（属于后续红灯区步骤，须先获授权）。
  3. **上线前门禁**：Tombstone/TTL 待产品法务拍板；删除 Worker 运行载体与生产 CAM 凭据注入方式待确认；`0005`/`0006` 尚未应用到固定 V2 集群（`55433`）；PostHog 保持禁用。

## 5. 下一步执行指令（自包含）

- **唯一目标**：执行 **P1-D Step 6（将导出运行时接入本地浏览器测试宿主并补齐离线单测）**。
- **所属区域**：**绿灯区（纯离线代码 + 单元测试 + Lint/tsc/prettier）**。
- **精确涉及文件**：更新 `scripts/run-china-browser.cjs`、`scripts/china-browser-database.cjs`、`tests/unit/china-browser-tools.test.ts`、`docs/CURRENT_HANDOVER.md`（共 4 个文件，≤ 6 个）。
- **核心要求**：参照 `deletion` 挂载模式，在 `run-china-browser.cjs` 转发 `MINDTRACE_PG_EXPORT_AUTHORIZATION === "LOCAL_EXPORT_ONLY"`，在 `buildChinaBrowserRuntimeConfig` 中按 `--probe`（fail-closed 到 `probeForbiddenCall`）与 `backend.export` 挂载 `export`，并在 `--probe` 校验 `/api/cn/account/export` 匿名请求返回 `401` 且零数据库调用；在 `china-browser-database.cjs` 校验 `exportMode` 依赖 `deletionMode`、核验 `0006` 迁移哈希并装配 `PostgresExportRepository` + `ChinaExportService`；在 `china-browser-tools.test.ts` 补齐离线回归单测。
- **禁止事项**：严禁修改 `0001–0006`、不连接或修改 `55433`/`55434` 数据库、不读取/解密凭据、不调用外部云服务、不修改国际版路径。
- **完成标准**：离线单测、`node --check` 语法检查、`tsc --noEmit`、`eslint . --max-warnings=0`、`prettier --check` 全绿后暂停并更新 `docs/CURRENT_HANDOVER.md`。
