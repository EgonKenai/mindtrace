# MindTrace 实时断点交接（2026-11-26）

## 1. 当前进度

- **已完成阶段**：**P1-C（中国大陆版账户删除）** 全部本地与云端协议验证已闭环。
- **当前阶段**：**P1-D（中国大陆版用户原始数据导出）**，已完成 **Step 1（导出契约与 Schema）** 与 **Step 2（PostgreSQL 只读导出 Repository 与聚合 Service，绿灯区纯离线）**。

## 2. 本步改动

- `src/server/export/postgres-export-repository.ts`：新增 `PostgresExportRepository`（实现 `ChinaExportRepository`），强制 `application` 角色校验、`BEGIN READ ONLY, ISOLATION LEVEL REPEATABLE READ` 单事务、`mindtrace.set_local_user($1)` 作用域与逐行 `app_user_id` 防御校验；同事务读取账户、全部版本化产品/AI 同意、全部日记与 `state='succeeded'` AI 反馈（不选 `operation_id`），执行 `limit + 1` 超限 fail-closed（`EXPORT_LIMIT_EXCEEDED`）与反馈元数据白名单裁剪。
- `src/server/export/china-export-service.ts`：新增 `ChinaExportService` 与 `ChinaExportServiceError`，校验请求体与服务端 principal、强制近期认证窗口（默认 300s，超期/未来时间直接拒绝且不查库）、校验账户 `active`（不要求 AI 同意即可导出基础数据），经 Step 1 `serializeChinaExportDocument` 与无 PII 文件名守卫输出，并将底层 DB/权限错误统一掩码为安全错误码。
- `tests/unit/china-export-service.test.ts`：新增 14 项离线单元测试，覆盖单事务只读查询、跨用户行拒绝与回滚、非 `succeeded` 反馈拒绝、四类集合 `limit + 1` 超限 fail-closed、近期认证过期/未来时间、未同意/撤回 AI 仍可导出、非 `active` 账户拒绝、负载字节超限与元数据敏感字段防泄漏。
- `docs/CURRENT_HANDOVER.md`：更新断点交接。

## 3. 验证状态（严格分层）

- **已通过（本步离线）**：
  - `tests/unit/china-export-schema.test.ts`（10/10）+ `tests/unit/china-export-service.test.ts`（14/14）：**24/24 全绿**；
  - `tsc --noEmit`（0 errors）、`eslint . --max-warnings=0`（0 errors / 0 warnings）；
  - 本步新增 3 个文件 `prettier --check` 全绿。
- **已通过（前期 P1-C 真实协议与隔离验证，只读保留）**：
  - 浏览器 `--probe` 10/10、隔离 PG 16 删除集成 7/7、CAM V3 非生产实测 4/4。
- **未执行**：全量离线单测重跑、导出 HTTP Handler/路由/UI 实现、固定 V2 集群（`55433`）应用 `0005` 迁移、实库 `LOCAL_DELETION_ONLY` 浏览器 E2E、真实 CloudBase 生产登录与真实 Qwen API。

## 4. 证据与阻断

- **最新真实证据（只读保留）**：
  - 浏览器 `--probe` 10/10：`.tmp/china-browser-445db1ad-3c6c-4a98-aa53-3251667782c9.json`
  - 隔离 PG 16 删除集成 7/7：`.tmp/postgres-deletion-9b382a987ab24e25bc9f62e17abfe4a1/result.json`
  - CAM V3 二轮 `--live` 4/4：`.tmp/cloudbase-cam-probe-cfb53201b5c94e4ba528ff4affffcab6/result.json`
- **当前未解决阻断项 / 上线前待决事项**：
  1. **安全收尾**：用户侧需确认已在腾讯云 CAM 控制台禁用或删除非生产探针测试密钥（`mindtrace-probe-test`）。
  2. **导出实库权限备注**：`0004` 当前未向 `mindtrace_app` 授予 `mindtrace_feedback.entries` 直接 `SELECT` 权限；后续实库导出集成前需通过新增迁移（只读 `SECURITY DEFINER` 函数或最小列只读策略）补齐，严禁修改 `0001–0005`。
  3. **上线前门禁**：Tombstone/TTL 待产品法务拍板；删除 Worker 运行载体与生产 CAM 凭据注入方式待确认；`0005` 尚未应用到固定 V2 集群（`55433`）；PostHog 保持禁用。

## 5. 下一步执行指令（自包含）

- **唯一目标**：执行 **P1-D Step 3（中国大陆版数据导出 HTTP Handler、API 路由挂载与离线单测）**。
- **所属区域**：**绿灯区（纯离线代码 + 单元测试 + Lint/tsc/prettier）**。
- **精确涉及文件**：新增 `src/server/export/china-export-http.ts`、`src/app/api/cn/account/export/route.ts`、`tests/unit/china-export-http.test.ts`，按需扩展 `src/server/auth/china/local-runtime.ts`，更新 `docs/CURRENT_HANDOVER.md`（单轮修改文件 ≤ 6 个）。
- **核心要求**：参照 `src/server/deletion/china-deletion-http.ts` 模式，仅允许 `POST`，校验 Origin/CSRF 与 Session Cookie、有界 JSON 读取（≤2048B / 5s 超时）、调用 `ChinaExportService`，成功返回 `200` + `Content-Type: application/json; charset=utf-8` + `Content-Disposition: attachment; filename="..."` + `Cache-Control: private, no-store` + `Vary: Cookie` + `X-Content-Type-Options: nosniff`，错误按状态码安全映射且不记录敏感内容。
- **禁止事项**：不触碰 `55433` / `55434` 数据库、不修改 `0001–0005`、不读取/解密凭据、不调用外部云服务、不修改国际版路径。
- **完成标准**：离线单测（方法/CSRF/未登录/近期认证过期/成功下载头与内容/超限与错误码映射）、`tsc --noEmit`、`eslint . --max-warnings=0`、`prettier --check` 全绿后暂停并更新 `docs/CURRENT_HANDOVER.md`。
