# MindTrace 实时断点交接（2026-11-26）

## 1. 当前进度

- **P1 基线 & P2-A（均已正式闭环）**：固定 V2 集群 `55433` 已通过 `0001–0007` 实库验收（P2-A 证据：`.tmp/postgres-v2-7fc1d99c137342b3b99439dabbfbef5d/result.json`）。
- **P2-B（长期洞察与行动计划）离线开发已全部闭环，准备进入红灯区实库验收**：
  - **Step 1 / Step 2 / Step 3A / Step 3B-1 / Step 3B-2 / Step 4A / Step 4B（纯离线绿灯区）已完成**。
  - **Step 4C（纯离线绿灯区）已完成**：为固定 V2 集群脚本接入 `-UpgradeTo0008` 与 `-Verify0008`、新增 `0008` 实库核验模块并补齐离线单测与语法检查。
  - 待推进：**Step 5A（红灯区单步）** 在固定 V2 集群 `55433` 执行 `-UpgradeTo0008`；随后 **Step 5B（红灯区单步）** 执行 `-Verify0008`。

## 2. 本步改动（本轮 5 个脚本/测试文件 + 交接文档，共 6 个，纯离线绿灯区）

- `scripts/postgres-v2-security.ps1`（修改）：扩展 `Resolve-V2SchemaOptions` 支持 `-UpgradeTo0008` / `-Verify0008` 互斥模式与浏览器参数隔离。
- `scripts/run-postgres-feedback-v2.ps1`（修改）：新增 `-UpgradeTo0008` / `-Verify0008` 开关、显式确认短语、`--target-version=8` 源码校验及 `verify_0008_passed` 验收分支。
- `scripts/postgres-v2-bootstrap.cjs`（修改）：登记 `0008_long_term_insights_and_plans.up.sql` 精确 SHA-256（`643cf02adbc0fccb538eff382120d808d8cc9b1dd7669b48097238a256d71751`），支持 `targetVersion=8` 升级、4 张 P2-B 表空库校验与 `verify0008` 分发。
- `scripts/postgres-v2-verify-0008.cjs`（新增）：P2-B `0008` 实库核验器，覆盖 4 张表 `FORCE RLS` 与属主/函数边界、CRUD 与状态机/不可变触发器、跨用户 RLS 与最小权限、只读事务导出作用域及计划/账户级联清理。
- `tests/unit/china-v2-account-e2e.test.ts`（修改）：更新 `0001–0008` 校验和数量断言，补充 `0007->0008` 升级、中断不重试、`0008` SQL 静态守卫、`--check-sources --target-version=8` 与 PowerShell 选项单测。
- `docs/CURRENT_HANDOVER.md`（更新）：记录 Step 4C 闭环并切换断点至 Step 5A（红灯区）。

## 3. 验证状态（严格分层）

- **已通过（真实 V2 集群，历史证据）**：`0001–0007` 与 `-Verify0007`（schema 7，已干净停库）。
- **已通过（纯离线，本步）**：
  - PowerShell AST 语法（`run-postgres-feedback-v2.ps1`、`postgres-v2-security.ps1`）、`node --check`（`postgres-v2-bootstrap.cjs`、`postgres-v2-verify-0008.cjs`）、`prettier --check`、`eslint --max-warnings=0`、`tsc --noEmit` 全部通过；
  - 定向离线单测 3 文件 42/42：`china-v2-account-e2e.test.ts`（17/17）、`p2a-migration-0007.test.ts`（3/3）、`postgres-migrations.test.ts`（22/22）。
- **未执行**：真实 V2 集群 `0008` 升级与 `-Verify0008`、全量 `npm test`、真实 Qwen API 调用、Chromium E2E、生产部署。

## 4. 证据与阻断

- P2-A 关闭证据：`.tmp/postgres-v2-7fc1d99c137342b3b99439dabbfbef5d/result.json`（只读保留）。
- `0001–0007` SQL 零改动；PostHog 保持 `POSTHOG_ENABLED=false`、`POSTHOG_PROJECT_KEY` 为空。
- 即将进入**红灯区**（操作固定 V2 本地集群 `127.0.0.1:55433`），必须先按 `开发规范.md` 第 5.3 节获得用户明确授权。

## 5. 下一步执行指令（自包含）

- **唯一目标**：完成 **P2-B Step 5A（红灯区单步）** — 先向用户发起授权请求（说明操作对象、具体影响、是否修改数据、回滚/中断风险、预计费用），获批后仅执行固定 V2 集群 `55433` 的 `-UpgradeTo0008`（由 schema 7 升级至 schema 8 并确认干净停库与 `.tmp/` 证据），完成后立即暂停（不顺延 `-Verify0008`）。
- **所属区域**：**红灯区（真实本地 PostgreSQL V2 集群迁移，严格单步，必须先授权）**。
- **涉及命令与文件**：
  - 授权后执行：`powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/run-postgres-feedback-v2.ps1 -AuthorizeLocalFeedbackV2 -UpgradeTo0008`（交互确认短语 `UPGRADE FEEDBACK V2 TO 0008`）；
  - 仅更新 `docs/CURRENT_HANDOVER.md` 记录 `.tmp/postgres-v2-<run>/result.json` 证据路径并将断点切至 Step 5B（`-Verify0008`）。
- **禁止事项**：未经明确授权禁止启动数据库或读取 DPAPI 凭据；若迁移提交结果未知立即停止禁止重试；严禁修改 `0001–0008` SQL 或覆盖 `.tmp/` 历史证据；严禁调用真实 Qwen API 或触碰生产环境。
- **完成标准**：用户明确授权后 `-UpgradeTo0008` 返回 `passed: true`、`upgradePassed: true`、`stopped: true`、`targetVersion: 8`，记录安全证据路径到交接文档并立即暂停。
