# MindTrace 实时断点交接（2026-11-26）

## 1. 当前进度

- **所属阶段**：P1-C（中国大陆版账户删除），已完成 **Step 7A（Next.js API 路由挂载 + 前端个人入口设置页删除/取消交互，绿灯区纯离线）**。
- **阶段总览**：Step 6（6A 离线 CAM V3 + 6C PG 16 隔离全链路 + 6B 非生产 CloudBase 协议实测）已闭环 → **Step 7A 路由与前端交互（本步已完成）**。

## 2. 本步改动

- `src/server/auth/china/local-runtime.ts`：为 `ChinaLocalRuntime` 扩展可选 `deletion` 能力槽（仅 `import type`，保持零运行时依赖）。
- `src/server/deletion/china-deletion-http.ts`：新增 `chinaAccountDeletionRoute` 运行时适配器（校验运行态与 Origin、基于 `flow.sessions.read` 解析主体与 PG 时间戳 `authenticatedAt`）。
- `src/app/api/cn/account/deletion/[action]/route.ts`：挂载中国大陆版账户删除 App Router `POST` 路由（`status` / `request` / `cancel`），附带 `x-mindtrace-test-runtime` 诊断头。
- `src/i18n/messages/cn-auth.ts`：新增 `cnAuth.deletion` 简体中文文案（30 天冷静期说明、状态枚举、确认项、错误码映射）。
- `src/features/china-auth/panel.tsx`：在 `overview` 个人入口嵌入 `ChinaAccountDeletionSection`，支持状态查询、二次确认申请删除、冷静期内撤销与错误码提示（不引入服务端或 Firebase 模块）。
- `tests/unit/china-deletion-http.test.ts`：新增 6 个离线用例（路由未安装 404、全链路挂载与 Cookie 清除、Origin/过期认证/会话拒绝、前端 CSRF 载荷与错误映射、SSR 简体中文状态渲染）。
- `docs/CURRENT_HANDOVER.md`：更新断点交接。

## 3. 验证状态（严格分层）

- **已通过（离线）**：
  - 删除模块 + 中国大陆版路由/边界 8 个离线单测文件：**8/8 文件、63/63 用例全绿**（含 `tests/unit/china-deletion-http.test.ts` 13/13）；
  - 全量离线单测 `vitest.config.ts`：**89/90 文件、1345/1347 用例通过**（仅 `tests/unit/postgres-v2-tools.test.ts` 中 2 项依赖宿主 Windows ACL/命名管道的用例在沙箱内受限失败，与本步无关）；
  - `tsc --noEmit`、`eslint . --max-warnings=0`（0 errors / 0 warnings）、本步 6 个改动文件 `prettier --check` 全绿。
- **未执行**：真实 PostgreSQL（固定 V2 集群 `55433` 应用 `0005` 迁移或 `55434` 隔离重跑）、真实 CloudBase/Qwen API、浏览器 E2E、Worker 宿主调度。

## 4. 证据与阻断

- **最新真实证据（只读保留）**：
  - Step 6B 二轮 `--live` 4/4 全绿：`.tmp/cloudbase-cam-probe-cfb53201b5c94e4ba528ff4affffcab6/result.json`
  - Step 6C-4 PG 16 隔离全链路 7/7 全绿：`.tmp/postgres-deletion-e660bdd02c2e4c47bbb3bc5b36ac71f1/result.json`
- **当前未解决阻断项 / 待决事项**：
  1. **安全收尾**：用户侧需确认已在腾讯云 CAM 控制台禁用或删除非生产探针测试密钥（`mindtrace-probe-test`）。
  2. **上线前门禁**：Tombstone/TTL 待产品法务拍板；删除 Worker 运行载体与生产 CAM 凭据注入方式待确认；`0005` 尚未应用到固定 V2 集群（`55433`）；PostHog 保持禁用；`开发规范.md` 存在既有 Prettier 风格差异未触碰。

## 5. 下一步执行指令（自包含）

- **唯一目标**：由用户确认下一阶段方向（二选一）：
  - **选项 A（绿灯区，纯离线）**：补充本地测试宿主（`scripts/run-china-browser.cjs` 或本地运行态组装）对 `runtime.deletion` 的离线装配与对应单测，或完善 `docs/CHINA_ACCOUNT_DELETION_DESIGN.md` 中新增 API 路由与前端交互说明；
  - **选项 B（红灯区，需先按规范 §5.3 授权）**：在固定 V2 测试库（`55433`）上评审并推进 `0005_account_deletion.up.sql` 迁移，或重跑本地隔离 PG 16（`55434`）`scripts/test-postgres-deletion.ps1`。
- **精确涉及范围**：选项 A 仅限 `docs/CHINA_ACCOUNT_DELETION_DESIGN.md` / `scripts/run-china-browser.cjs` 与 `tests/unit/*`；选项 B 涉及 `db/postgres/migrations/0005_account_deletion.up.sql`（只读评审，禁改 `0001–0005`）及本地 PostgreSQL 实例。
- **本步禁止事项**：未经明确授权，严禁触碰 `55433` V2 集群、修改 `0001–0005`、读取/解密 DPAPI 凭据、调用真实 CloudBase/Qwen 或启用 PostHog。
- **完成标准**：绿灯区跑通 `vitest` / `tsc` / `eslint` / `prettier` 后暂停并更新 `docs/CURRENT_HANDOVER.md`；红灯区单步授权执行并核验后立即暂停交接。
