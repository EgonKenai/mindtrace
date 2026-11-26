# MindTrace 实时断点交接（2026-11-26）

## 1. 当前进度

- **已完成阶段**：
  - **P1-C（账户删除）**、**P1-D（用户原始数据导出）**：均已关闭并留存真实 PG 16 实跑证据。
  - **P1-E 绿灯区（Step 1–4）、本地闭环 `--probe` 复验（Step 5）及 V2 迁移前全部绿灯区改造（阶段 B + 启动器开关）**：**全部完成**（不修改 `0001–0006` 原迁移 SQL，`postgres-v2-bootstrap.cjs` / `postgres-v2-inspect.cjs` / `run-postgres-feedback-v2.ps1` / `run-china-browser.cjs` 均已就绪并过离线单测与 PowerShell AST 校验）。
- **下一阶段**：**P1-E 红灯区真实联调（三项依次单步推进，每步执行前须按 `开发规范.md` 第 5.3 节获明确授权）**：
  1. 固定 V2 集群（`55433`）单步升级 `0005`/`0006`（`-AuthorizeLocalFeedbackV2 -UpgradeTo0006`）→ 再单步运行完整浏览器 E2E（`-AuthorizeLocalFeedbackV2 -Reuse -IncludeDeletion -IncludeExport`）；
  2. 真实 CloudBase 登录与会话校验（`diagnose:cloudbase:auth -- --live`）；
  3. 真实 Qwen API 单条受控冒烟（`diagnose:qwen -- --live` / `smoke:qwen`）。

## 2. 本步改动（本轮 4 个文件，未触碰 `0001–0006` SQL）

- `scripts/postgres-v2-security.ps1`：新增纯离线门禁函数 `Resolve-V2SchemaOptions`，强制单模式互斥与开关合法性（`-UpgradeTo0006` 禁配浏览器开关、`-IncludeExport` 依赖 `-IncludeDeletion`、二者仅允许与 `-Reuse` 组合）。
- `scripts/run-postgres-feedback-v2.ps1`：新增 `-UpgradeTo0006`、`-IncludeDeletion`、`-IncludeExport` 显式开关；透传 `targetVersion`/`applyPending`/`includeDeletion`/`includeExport` 到 `postgres-v2-bootstrap.cjs`；`-UpgradeTo0006` 独立执行 `NodePhase 'upgrade' $false` 并要求交互确认 `UPGRADE FEEDBACK V2 TO 0006`，不触发浏览器阶段。
- `tests/unit/china-v2-account-e2e.test.ts`：补充 PowerShell 5.1 AST 语法解析校验与 `Resolve-V2SchemaOptions` 全组合离线单测（现 8/8 通过）。
- `docs/CURRENT_HANDOVER.md`：更新断点至红灯区单步联调。

## 3. 验证状态（严格分层）

- **已通过（纯离线静态检查、PowerShell AST 与定向单测）**：
  - PowerShell 5.1 AST：`scripts/run-postgres-feedback-v2.ps1`、`scripts/postgres-v2-security.ps1` 均 `AST_OK`；
  - `tsc --noEmit`（0 errors）、`eslint . --max-warnings=0`（0 errors / 0 warnings）、改动文件 `prettier --check` 全绿；
  - 定向单测：`china-v2-account-e2e.test.ts`（8/8）、`china-browser-tools.test.ts`（15/15）、`postgres-v2-recovery.test.ts`（6/6）全绿；`postgres-v2-tools.test.ts` 启动器与模式守卫用例通过（仅 2 项既有沙箱 ACL/管道用例除外）。
- **未执行（红灯区实测，须逐项授权后单步执行）**：
  - `55433` 升级 `0005`/`0006`、`-Reuse -IncludeDeletion -IncludeExport` 完整 E2E、真实 CloudBase 登录、真实 Qwen API 冒烟、删除 Worker 实测。

## 4. 证据与阻断

- **最新真实证据（只读保留）**：
  - P1-E Step 5 浏览器 `--probe` 10/10：`.tmp/china-browser-5fe77f2b-95b8-494f-a4c2-ca553cdf6727.json`
  - P1-D 隔离 PG 16 导出 5/5：`.tmp/postgres-export-b9461b609cff4695be4d6655751a115b/result.json`
  - P1-C 隔离 PG 16 删除集成 7/7：`.tmp/postgres-deletion-9b382a987ab24e25bc9f62e17abfe4a1/result.json`
  - CAM V3 二轮 `--live` 4/4：`.tmp/cloudbase-cam-probe-cfb53201b5c94e4ba528ff4affffcab6/result.json`
- **上线前待决项**：确认已在腾讯云 CAM 控制台禁用/删除非生产探针密钥（`mindtrace-probe-test`）；Tombstone/TTL 与生产部署载体待拍板；PostHog 保持 `POSTHOG_ENABLED=false`。

## 5. 下一步执行指令（自包含）

- **唯一目标**：进入 **P1-E 红灯区单步联调**，由用户确认优先执行哪一项并给出第 5.3 节明确授权：
  1. `55433` 升级单步：`powershell.exe -NoProfile -File .\scripts\run-postgres-feedback-v2.ps1 -AuthorizeLocalFeedbackV2 -UpgradeTo0006`（确认口令 `UPGRADE FEEDBACK V2 TO 0006`）；完成后再另开单步跑 `-Reuse -IncludeDeletion -IncludeExport`。
  2. 真实 Qwen API 单条冒烟（`pnpm run diagnose:qwen -- --live`）或真实 CloudBase 登录校验（`pnpm run diagnose:cloudbase:auth -- --live ...`）。
- **所属区域**：**红灯区（单步推进，先授权后执行，完成后立即暂停）**。
- **禁止事项**：严禁修改 `0001–0006` SQL 原文件或执行 down migration；迁移结果未知时立即停止禁止重试；严禁未授权连库/解密 DPAPI/调外部云服务；严禁启用 PostHog。
- **完成标准**：记录该单步脱敏证据与结果，覆写更新 `docs/CURRENT_HANDOVER.md` 后暂停。
