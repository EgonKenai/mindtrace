# MindTrace 实时断点交接（2026-11-26）

## 1. 当前进度

- **已完成阶段**：**P1-C（中国大陆版账户删除）** 全部本地与云端协议验证已闭环。
- **当前阶段**：**P1-D（中国大陆版用户原始数据导出）**，已完成全部离线绿灯区步骤：**Step 1（导出契约与 Schema）**、**Step 2（PostgreSQL 只读导出 Repository 与聚合 Service）**、**Step 3（导出 HTTP Handler 与 Next.js API 路由）**、**Step 4（导出简体中文文案、前端下载助手与面板 UI）**、**Step 5（`0006` 只读导出权限迁移 SQL 与离线迁移契约单测）** 与 **Step 6（本地浏览器测试宿主挂载 `export` 运行时与离线单测，绿灯区纯离线）**。

## 2. 本步改动

- `scripts/run-china-browser.cjs`：在 `forwardBrowserAuthorizationEnv` 转发 `MINDTRACE_PG_EXPORT_AUTHORIZATION === "LOCAL_EXPORT_ONLY"`；在 `buildChinaBrowserRuntimeConfig` 按 `--probe`（fail-closed 到 `probeForbiddenCall`）与 `backend.export` 挂载 `export`；在 `--probe` 步骤 `compiled_journal_anonymous_and_csrf_fail_closed` 增加 `/api/cn/account/export` 匿名请求返回 `401` 且零数据库调用校验。
- `scripts/china-browser-database.cjs`：新增 `exportMode`（`MINDTRACE_PG_EXPORT_AUTHORIZATION === "LOCAL_EXPORT_ONLY"`，强校验依赖 `deletionMode`），核验 `0006_account_export_readonly.up.sql` 校验和并装配 `PostgresExportRepository` + `ChinaExportService` 返回 `export: { service }`。
- `tests/unit/china-browser-tools.test.ts`：更新类型定义并新增 `runtime.export` 离线单测，覆盖环境变量门禁、`--probe` fail-closed、`backend.export` 透传以及 `run-china-browser.cjs` / `china-browser-database.cjs` 关键源码守卫。
- `docs/CURRENT_HANDOVER.md`：更新断点交接。

## 3. 验证状态（严格分层）

- **已通过（本步离线）**：
  - `node --check scripts/run-china-browser.cjs` 与 `node --check scripts/china-browser-database.cjs` 全绿；
  - 针对性离线单测：`china-browser-tools.test.ts`（15/15）+ `china-export-{migration,schema,service,http,ui}.test.ts`（43/43）：**6 文件 / 58/58 全绿**；
  - `tsc --noEmit`（0 errors）、`eslint . --max-warnings=0`（0 errors / 0 warnings）、本步 3 个文件 `prettier --check` 全绿。
- **已通过（前期 P1-C 真实协议与隔离验证，只读保留）**：
  - 浏览器 `--probe` 10/10、隔离 PG 16 删除集成 7/7、CAM V3 非生产实测 4/4。
- **未执行**：隔离 PG 16 实库执行 `0006` 与导出 RLS/跨用户隔离集成测试、浏览器 `--probe` 复验、固定 V2 集群（`55433`）应用 `0005`/`0006`、真实 CloudBase 生产登录与真实 Qwen API。

## 4. 证据与阻断

- **最新真实证据（只读保留）**：
  - 浏览器 `--probe` 10/10：`.tmp/china-browser-445db1ad-3c6c-4a98-aa53-3251667782c9.json`
  - 隔离 PG 16 删除集成 7/7：`.tmp/postgres-deletion-9b382a987ab24e25bc9f62e17abfe4a1/result.json`
  - CAM V3 二轮 `--live` 4/4：`.tmp/cloudbase-cam-probe-cfb53201b5c94e4ba528ff4affffcab6/result.json`
- **当前未解决阻断项 / 上线前待决事项**：
  1. **安全收尾**：用户侧需确认已在腾讯云 CAM 控制台禁用或删除非生产探针测试密钥（`mindtrace-probe-test`）。
  2. **导出实库验证待授权**：P1-D 全部离线模块已闭环，下一步涉及真实临时隔离 PG 16 实例执行 `0001–0006` 与导出 RLS/跨用户隔离集成验证，属于**红灯区**，须先按规范第 5.3 节请求用户明确授权。
  3. **上线前门禁**：Tombstone/TTL 待产品法务拍板；删除 Worker 运行载体与生产 CAM 凭据注入方式待确认；`0005`/`0006` 尚未应用到固定 V2 集群（`55433`）；PostHog 保持禁用。

## 5. 下一步执行指令（自包含）

- **唯一目标**：执行 **P1-D Step 7（一次性临时隔离 PostgreSQL 16 实库验证 `0006` 与导出 RLS/跨用户隔离集成）**。
- **所属区域**：**红灯区（单步推进，执行前必须先按 `开发规范.md` 第 5.3 节说明操作对象、具体影响、是否修改数据、回滚/中断风险、预计费用，获用户明确授权后再执行）**。
- **核心验证点**：仅在一次性临时隔离 PG 16 实例（独立临时端口与临时目录，结束后清理，**严禁**触碰 `55433` 固定 V2 集群、现有数据目录或 DPAPI 凭据）上依次应用 `0001–0006`，验证 `mindtrace_app` 最小列只读（禁止读取 `operation_id`/`created_at` 与一切写操作）、`mindtrace_feedback.entries` 行级隔离（跨用户不可见、非 `succeeded` 不可见）、`PostgresExportRepository` + `ChinaExportService` 完整导出与 `deletion_requested` 拦截，在 `.tmp/` 留存脱敏 JSON 证据。
- **禁止事项**：未经授权不得启动任何 PG 实例；严禁触碰 `55433`、`D:\MindTraceLocal\postgres16-feedback-v2\data`、`0001–0006` 原文件、DPAPI 凭据、真实 CloudBase/Qwen API 与国际版路径。
- **完成标准**：获授权执行并拿到隔离实库集成全绿证据后，立即暂停并更新 `docs/CURRENT_HANDOVER.md`。
