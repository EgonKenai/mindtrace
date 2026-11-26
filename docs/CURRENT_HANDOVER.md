# MindTrace 实时断点交接（2026-11-26）

## 1. 当前进度

- **已完成阶段**：
  - **P1-C（中国大陆版账户删除）**：本地与云端协议验证已闭环。
  - **P1-D（中国大陆版用户原始数据导出）**：Step 1–6 离线模块与 Step 7 隔离 PG 16 测试套件、`docs/PRIVACY.md` 导出隐私章节已全部完成并静态通过（实库执行因内置终端沙箱限制无法写入 `D:\MindTraceLocal`，已提供本机 PowerShell 命令由用户实跑留证）。
- **下一阶段**：**P1-E（中国大陆版生产运行态与真实服务联调）**。

## 2. 本步改动

- `tests/postgres/export.test.sql`：新增隔离 PG 16 导出 SQL 套件（端口 `55435` / 库 `mindtrace_export_test`），核验 `0006` 的 `FORCE RLS`、`export_feedback_select` 策略、`mindtrace_app` 7 列只读权限、禁读 `operation_id`/`created_at` 与写操作 `42501` 拦截、跨用户与非 `succeeded` 行隔离。
- `tests/postgres/export-e2e.integration.test.ts` & `vitest.postgres-export.config.ts`：新增真实 PG 16 全链路集成测试，覆盖 `PostgresExportRepository` + `ChinaExportService` + `handleChinaAccountExport` 跨用户隔离、元数据白名单净化、`deletion_requested`（403）、缺失账户（404）与过期认证（403）。
- `scripts/test-postgres-export.ps1`：新增一次性临时隔离 PG 16 导出测试运行脚本（`-AuthorizeLocalExportTest`，独立目录与端口 `55435`，顺序应用 `0001–0006`，校验 `0006.down.sql` 门禁，用完自动停机清理并写脱敏 `.tmp/postgres-export-<run>/result.json`）。
- `docs/PRIVACY.md`：同步补充中国大陆版用户原始数据导出（P1-D）数据范围、最小列只读权限、RLS 隔离、禁用字段拦截与 `no-store` 传输说明。
- `docs/CURRENT_HANDOVER.md`：更新断点交接，下一阶段指向 P1-E。

## 3. 验证状态（严格分层）

- **已通过（本步离线静态与单测）**：
  - `scripts/test-postgres-export.ps1` PowerShell AST 语法检查通过；
  - `tsc --noEmit`（0 errors）、`eslint . --max-warnings=0`（0 errors / 0 warnings）、改动文件 `prettier --check` 全绿；
  - 导出与浏览器宿主离线单测 6 文件 / 58/58 全绿；全量 `tests/unit/` 94/95 文件（1390/1392）通过（仅 `postgres-v2-tools.test.ts` 2 项 Windows ACL/命名管道用例受沙箱限制未通过）。
- **未执行 / 待本机实跑**：
  - **P1-D Step 7 隔离 PG 16 实库执行**（受内置沙箱禁止访问 `D:\MindTraceLocal` 阻断，需用户在本机 PowerShell 运行 `scripts\test-postgres-export.ps1 -AuthorizeLocalExportTest`）；
  - 浏览器 `--probe` 复验（验证新增 `/api/cn/account/export` 匿名 401）；
  - 固定 V2 集群（`55433`）应用 `0005`/`0006`、真实 CloudBase 生产登录、真实 Qwen API 联调。

## 4. 证据与阻断

- **最新真实证据（只读保留）**：
  - 浏览器 `--probe` 10/10：`.tmp/china-browser-445db1ad-3c6c-4a98-aa53-3251667782c9.json`
  - 隔离 PG 16 删除集成 7/7：`.tmp/postgres-deletion-9b382a987ab24e25bc9f62e17abfe4a1/result.json`
  - CAM V3 二轮 `--live` 4/4：`.tmp/cloudbase-cam-probe-cfb53201b5c94e4ba528ff4affffcab6/result.json`
- **当前未解决阻断项 / 上线前待决事项**：
  1. 用户侧本机 PowerShell 执行 `scripts\test-postgres-export.ps1 -AuthorizeLocalExportTest` 拿到隔离 PG 16 导出实库全绿证据。
  2. 用户侧确认已在腾讯云 CAM 控制台禁用或删除非生产探针测试密钥（`mindtrace-probe-test`）。
  3. Tombstone/TTL 待产品法务拍板；删除 Worker 运行载体与生产 CAM 凭据注入方式待确认；`0005`/`0006` 尚未应用到固定 V2 集群（`55433`）；PostHog 保持 `POSTHOG_ENABLED=false`。

## 5. 下一步执行指令（自包含）

- **唯一目标**：启动 **P1-E（中国大陆版生产运行态与真实服务联调）** —— 第一步先确认 P1-D Step 7 本机实跑证据，并完成生产运行态配置清单、运行载体装配设计与门禁检查（不含未经授权的真实云端写入或生产发布）。
- **所属区域**：**绿灯区（先完成 P1-E 生产运行态架构与配置契约设计/代码；涉及固定 V2 集群应用 `0005`/`0006`、真实 CloudBase 登录或真实 Qwen API 调用时须切换红灯区并按 `开发规范.md` 第 5.3 节先请求授权）**。
- **涉及路径**：`docs/CURRENT_HANDOVER.md`、`src/server/auth/china/`、`src/server/export/`、`src/server/deletion/`、`.env.example` 及运行态装配入口。
- **禁止事项**：严禁未经授权触碰 `55432`/`55433` 固定集群、DPAPI 凭据、`0001–0006` 原文件、真实 Qwen API / 生产 CloudBase / 国际版路径；严禁启用 PostHog。
- **完成标准**：确认 P1-D 实库证据无误后，完成 P1-E Step 1 生产运行态装配与离线验证，暂停并更新 `docs/CURRENT_HANDOVER.md`。
