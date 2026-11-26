# MindTrace 实时断点交接（2026-11-26）

## 1. 当前进度

- **已完成阶段**：**P1-C（中国大陆版账户删除）** 全部本地与云端协议验证已闭环。
- **当前阶段**：**P1-D（中国大陆版用户原始数据导出）**，已完成 **Step 1（导出领域契约、严格 Zod Schema、脱敏字段白名单与导出上限常量，绿灯区纯离线）**。

## 2. 本步改动

- `src/server/export/china-export-schema.ts`：新增中国大陆版用户原始数据导出契约与 Schema（`CHINA_EXPORT_SCHEMA_VERSION=1`、`CHINA_EXPORT_LIMITS`、`chinaExportRequestSchema`、`chinaAccountExportDocumentSchema`），定义账户/基础同意/AI 同意/日记/已验证 AI 反馈严格 `.strict()` 字段白名单、反馈元数据投影 `sanitizeChinaExportFeedbackMetadata`、递归敏感字段防御 `assertNoForbiddenExportKeys`、带 32 MiB 上限的 `serializeChinaExportDocument` 与无 PII 文件名构造 `buildChinaExportFilename`。
- `tests/unit/china-export-schema.test.ts`：新增 10 项离线单元测试，覆盖完整导出序列化、毫秒/纳秒时间精度、非法日期与非 UTC 拒绝、请求体/各域未知字段拒绝、元数据白名单裁剪、38 项敏感键深度防泄漏、负载超限与无 PII 文件名校验。
- `docs/CURRENT_HANDOVER.md`：更新断点交接。

## 3. 验证状态（严格分层）

- **已通过（本步离线）**：
  - `tests/unit/china-export-schema.test.ts`：**10/10 全绿**；
  - `tsc --noEmit`（0 errors）、`eslint . --max-warnings=0`（0 errors / 0 warnings）；
  - 本步改动文件 `prettier --check` 全绿。
- **已通过（前期 P1-C 真实协议与隔离验证，只读保留）**：
  - 浏览器 `--probe` 10/10、隔离 PG 16 删除集成 7/7、CAM V3 非生产实测 4/4。
- **未执行**：全量离线单测重跑、导出 Repository/Service/HTTP/UI 实现、固定 V2 集群（`55433`）应用 `0005` 迁移、实库 `LOCAL_DELETION_ONLY` 浏览器 E2E、真实 CloudBase 生产登录与真实 Qwen API。

## 4. 证据与阻断

- **最新真实证据（只读保留）**：
  - 浏览器 `--probe` 10/10：`.tmp/china-browser-445db1ad-3c6c-4a98-aa53-3251667782c9.json`
  - 隔离 PG 16 删除集成 7/7：`.tmp/postgres-deletion-9b382a987ab24e25bc9f62e17abfe4a1/result.json`
  - CAM V3 二轮 `--live` 4/4：`.tmp/cloudbase-cam-probe-cfb53201b5c94e4ba528ff4affffcab6/result.json`
- **当前未解决阻断项 / 上线前待决事项**：
  1. **安全收尾**：用户侧需确认已在腾讯云 CAM 控制台禁用或删除非生产探针测试密钥（`mindtrace-probe-test`）。
  2. **上线前门禁**：Tombstone/TTL 待产品法务拍板；删除 Worker 运行载体与生产 CAM 凭据注入方式待确认；`0005` 尚未应用到固定 V2 集群（`55433`）；PostHog 保持禁用。

## 5. 下一步执行指令（自包含）

- **唯一目标**：执行 **P1-D Step 2（PostgreSQL 只读导出 Repository 与聚合 Service）**。
- **所属区域**：**绿灯区（纯离线代码 + 单元测试 + Lint/tsc/prettier）**。
- **精确涉及文件**：新增 `src/server/export/postgres-export-repository.ts`、`src/server/export/china-export-service.ts`、`tests/unit/china-export-service.test.ts`，更新 `docs/CURRENT_HANDOVER.md`（单轮修改文件 ≤ 6 个）。
- **核心要求**：Repository 强制 `BEGIN READ ONLY` + `UserScope` 作用域，在同一只读事务中读取账户、全部版本化产品/AI 同意、全部日记与已验证（`state='succeeded'`）AI 反馈，执行 `limit + 1` 超限 fail-closed；Service 校验账户 `active` 与近期认证窗口（默认 300s），**不要求 AI 同意**即可导出基础数据，输出经 Step 1 Schema 与防泄漏守卫校验。
- **禁止事项**：不触碰 `55433` / `55434` 数据库、不修改 `0001–0005`、不读取/解密凭据、不调用外部云服务、不修改国际版路径。
- **完成标准**：离线单测（含跨用户拒绝、近期认证过期、未同意 AI 仍可导出、超限 fail-closed）、`tsc --noEmit`、`eslint . --max-warnings=0`、`prettier --check` 全绿后暂停并更新 `docs/CURRENT_HANDOVER.md`。
