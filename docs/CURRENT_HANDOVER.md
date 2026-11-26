# MindTrace 实时断点交接（2026-11-26）

## 1. 当前进度

- **已完成阶段**：**P1-C（中国大陆版账户删除）** 全部本地与云端协议验证已闭环。
- **当前阶段**：**P1-D（中国大陆版用户原始数据导出）**，已完成 **Step 1（导出契约与 Schema）**、**Step 2（PostgreSQL 只读导出 Repository 与聚合 Service）**、**Step 3（导出 HTTP Handler 与 Next.js API 路由）** 与 **Step 4（导出简体中文文案、前端下载助手与面板 UI 及离线单测，绿灯区纯离线）**。

## 2. 本步改动

- `src/i18n/messages/cn-auth.ts`：新增 `cnAuth.export` 简体中文文案（标题、隐私/近期认证说明、下载按钮状态、成功反馈、重新登录链接）与错误码中文映射（`RECENT_AUTH_REQUIRED`、`ACCOUNT_NOT_ACTIVE`、`EXPORT_LIMIT_EXCEEDED`、`EXPORT_PAYLOAD_TOO_LARGE`、`UNAUTHENTICATED`、`UNAVAILABLE`）。
- `src/features/china-auth/panel.tsx`：新增 `ChinaExportClientError`、`mapExportErrorMessage`、`parseSafeExportFilename`、`requestAccountExport`、`triggerExportBlobDownload` 与 `ChinaAccountExportSection` 并挂载到 `ChinaAuthPanel` 的 `overview` 视图；复用 `fetchSessionCsrf` 先取 CSRF 再 `POST /api/cn/account/export`（`credentials: "same-origin"`、`cache: "no-store"`），校验 JSON 响应与安全文件名后触发 Blob 下载并在 `finally` 中及时 `revokeObjectURL`，零 `@/server/` 或 `firebase` 导入。
- `tests/unit/china-export-ui.test.ts`：新增 7 项离线单测，覆盖 CSRF + 导出请求头/体/凭据、非 JSON 与未登录拒绝、安全文件名解析与路径穿越/超长回退、Blob 下载与异常路径 `revokeObjectURL` 清理、全错误码中文映射、静态渲染文案及模块隔离边界。
- `docs/CURRENT_HANDOVER.md`：更新断点交接。

## 3. 验证状态（严格分层）

- **已通过（本步离线）**：
  - 针对性单测：`china-export-ui.test.ts`（7/7）+ `china-export-http.test.ts`（9/9）+ `china-export-service.test.ts`（14/14）+ `china-export-schema.test.ts`（10/10）+ `china-deletion-http.test.ts`（13/13）：**53/53 全绿**；
  - 全量 `tests/unit` 离线单测：**93/94 文件（1386/1388 用例）通过**；唯一失败的 2 项在 `tests/unit/postgres-v2-tools.test.ts`（沙盒受限令牌下 NTFS ACL / 命名管道测试，与本步无关）；
  - `tsc --noEmit`（0 errors）、`eslint . --max-warnings=0`（0 errors / 0 warnings）、本步 3 个代码/测试文件 `prettier --check` 全绿。
- **已通过（前期 P1-C 真实协议与隔离验证，只读保留）**：
  - 浏览器 `--probe` 10/10、隔离 PG 16 删除集成 7/7、CAM V3 非生产实测 4/4。
- **未执行**：沙盒外重跑 `postgres-v2-tools.test.ts`、本地浏览器测试宿主挂载 `export`、新增只读导出权限迁移（`0006`）及隔离 PG 16 实库导出集成、固定 V2 集群（`55433`）应用 `0005`/`0006`、真实 CloudBase 生产登录与真实 Qwen API。

## 4. 证据与阻断

- **最新真实证据（只读保留）**：
  - 浏览器 `--probe` 10/10：`.tmp/china-browser-445db1ad-3c6c-4a98-aa53-3251667782c9.json`
  - 隔离 PG 16 删除集成 7/7：`.tmp/postgres-deletion-9b382a987ab24e25bc9f62e17abfe4a1/result.json`
  - CAM V3 二轮 `--live` 4/4：`.tmp/cloudbase-cam-probe-cfb53201b5c94e4ba528ff4affffcab6/result.json`
- **当前未解决阻断项 / 上线前待决事项**：
  1. **安全收尾**：用户侧需确认已在腾讯云 CAM 控制台禁用或删除非生产探针测试密钥（`mindtrace-probe-test`）。
  2. **导出实库权限备注**：`0004` 当前未向 `mindtrace_app` 授予 `mindtrace_feedback.entries` 直接 `SELECT` 权限；后续实库导出集成前需通过新增迁移（`0006` 只读 `SECURITY DEFINER` 函数或最小列只读策略）补齐，严禁修改 `0001–0005`。
  3. **上线前门禁**：Tombstone/TTL 待产品法务拍板；删除 Worker 运行载体与生产 CAM 凭据注入方式待确认；`0005` 尚未应用到固定 V2 集群（`55433`）；PostHog 保持禁用。

## 5. 下一步执行指令（自包含）

- **唯一目标**：执行 **P1-D Step 5（将导出运行时接入本地浏览器测试宿主 + 新增只读导出权限迁移 `0006` 离线文件与契约单测）**。
- **所属区域**：**绿灯区（纯离线代码 + 单元测试 + Lint/tsc/prettier）**。
- **精确涉及文件**：先只读检查 `scripts/run-china-browser.cjs` 与 `db/migrations/` 目录命名规范，新增 `0006` 只读导出权限迁移 SQL（或对应迁移目录路径）、更新 `scripts/run-china-browser.cjs`（挂载 `export` 内存/本地运行时，不连实库）、补齐离线单测（如 `tests/unit/china-export-migration.test.ts` 或 `tests/unit/china-browser-tools.test.ts`）、更新 `docs/CURRENT_HANDOVER.md`（单轮修改文件 ≤ 6 个）。
- **禁止事项**：严禁修改 `0001–0005`、不连接或修改 `55433`/`55434` 数据库、不读取/解密凭据、不调用外部云服务、不修改国际版路径。
- **完成标准**：离线单测、`tsc --noEmit`、`eslint . --max-warnings=0`、`prettier --check` 全绿后暂停并更新 `docs/CURRENT_HANDOVER.md`。
