# MindTrace 实时断点交接（2026-11-26）

## 1. 当前进度

- **已完成阶段**：**P1-C（中国大陆版账户删除）** 全部本地与云端协议验证已闭环。
- **当前阶段**：**P1-D（中国大陆版用户原始数据导出）**，已完成 **Step 1（导出契约与 Schema）**、**Step 2（PostgreSQL 只读导出 Repository 与聚合 Service）** 与 **Step 3（导出 HTTP Handler、Next.js API 路由挂载与离线单测，绿灯区纯离线）**。

## 2. 本步改动

- `src/server/export/china-export-http.ts`：新增 `handleChinaAccountExport`、`chinaAccountExportRoute`、`ChinaExportHttpError`、`AccountExportServicePort` 与 `ChinaExportRuntimeConfig`；强制仅允许 `POST`（非 POST 返回 `405` + `Allow: POST`）、校验 Origin/Sec-Fetch-Site/Session Cookie/CSRF、有界 JSON 读取（≤2048B / 5s 超时）与严格请求 Schema；成功返回 `200` + `Content-Type: application/json; charset=utf-8` + `Content-Disposition: attachment; filename="..."`（文件名防头注入校验）+ `Cache-Control: private, no-store` + `Vary: Cookie` + `X-Content-Type-Options: nosniff`；错误按状态码安全映射并掩码内部数据异常（`503 UNAVAILABLE`），不记录敏感内容。
- `src/app/api/cn/account/export/route.ts`：新增中国大陆版导出 API 路由（`runtime = "nodejs"`、`dynamic = "force-dynamic"`），仅暴露 `POST` 并附加本地测试运行时 proof 头。
- `src/server/auth/china/local-runtime.ts`：在 `ChinaLocalRuntime` 中新增可选 `export?: ChinaExportRuntimeConfig` 挂载点。
- `tests/unit/china-export-http.test.ts`：新增 9 项离线单测，覆盖成功下载头与 JSON 内容、默认空体、方法/Origin/Sec-Fetch-Site/未登录 Cookie/CSRF/严格体/超长体/读取超时、近期认证过期与未来时间、服务与 Schema 错误码安全映射与文件名注入拦截、`server-only`/隔离边界，以及 `/api/cn/account/export` 路由挂载与未安装 `404`。
- `docs/CURRENT_HANDOVER.md`：更新断点交接。

## 3. 验证状态（严格分层）

- **已通过（本步离线）**：
  - `tests/unit/china-export-schema.test.ts`（10/10）+ `tests/unit/china-export-service.test.ts`（14/14）+ `tests/unit/china-export-http.test.ts`（9/9）+ `tests/unit/china-deletion-http.test.ts`（13/13）：**46/46 全绿**；
  - `tsc --noEmit`（0 errors）、`eslint . --max-warnings=0`（0 errors / 0 warnings）；
  - 本步新增/修改的 4 个代码与测试文件 `prettier --check` 全绿。
- **已通过（前期 P1-C 真实协议与隔离验证，只读保留）**：
  - 浏览器 `--probe` 10/10、隔离 PG 16 删除集成 7/7、CAM V3 非生产实测 4/4。
- **未执行**：全量离线单测重跑、导出前端 UI/客户端助手实现、固定 V2 集群（`55433`）应用 `0005` 迁移、实库导出权限迁移与实库导出集成、实库 `LOCAL_DELETION_ONLY` 浏览器 E2E、真实 CloudBase 生产登录与真实 Qwen API。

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

- **唯一目标**：执行 **P1-D Step 4（中国大陆版数据导出简体中文文案、前端客户端下载助手与面板 UI 组件及离线单测）**。
- **所属区域**：**绿灯区（纯离线代码 + 单元测试 + Lint/tsc/prettier）**。
- **精确涉及文件**：更新 `src/i18n/messages/cn-auth.ts`、`src/features/china-auth/panel.tsx`，新增 `tests/unit/china-export-ui.test.ts`，更新 `docs/CURRENT_HANDOVER.md`（单轮修改文件 ≤ 6 个）。
- **核心要求**：参照 `src/features/china-auth/panel.tsx` 中 `ChinaAccountDeletionSection` 模式，在 `cn-auth.ts` 补齐导出简体中文文案与错误码映射（`RECENT_AUTH_REQUIRED`、`ACCOUNT_NOT_ACTIVE`、`EXPORT_LIMIT_EXCEEDED`、`EXPORT_PAYLOAD_TOO_LARGE`、`UNAUTHENTICATED`、`UNAVAILABLE`）；在 `panel.tsx` 新增 `requestAccountExport`、`mapExportErrorMessage` 与 `ChinaAccountExportSection`（先读 `/api/cn/auth/session` 获取 CSRF，再 `POST /api/cn/account/export` 以 `credentials: "same-origin"` 与 `cache: "no-store"` 获取 JSON Blob 并解析安全文件名触发下载，及时 `revokeObjectURL`，不导入 `@/server/` 或 `firebase`）。
- **禁止事项**：不触碰 `55433` / `55434` 数据库、不修改 `0001–0005`、不读取/解密凭据、不调用外部云服务、不修改国际版路径。
- **完成标准**：离线单测（客户端下载助手/CSRF/错误码中文映射/静态渲染/隔离边界）、`tsc --noEmit`、`eslint . --max-warnings=0`、`prettier --check` 全绿后暂停并更新 `docs/CURRENT_HANDOVER.md`。
