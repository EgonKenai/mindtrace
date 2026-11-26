# MindTrace 实时断点交接（2026-11-26）

## 1. 当前进度

- **所属阶段**：P1-C（中国大陆版账户删除），已完成 **Step 7B（本地测试宿主 `runtime.deletion` 离线装配 + 设计文档同步，绿灯区纯离线）**。
- **阶段总览**：Step 6（CAM V3 + 隔离 PG 16 + 非生产协议实测）→ Step 7A（Next.js API 路由挂载 + 前端个人入口删除/取消交互）→ **Step 7B（本地浏览器测试宿主离线装配与设计文档收口，本步已完成）**。

## 2. 本步改动

- `scripts/run-china-browser.cjs`：导出 `forwardBrowserAuthorizationEnv` 与 `buildChinaBrowserRuntimeConfig`（增加 `require.main !== module` 保护便于离线单测）；`--probe` 模式离线接入 fail-closed `runtime.deletion` 桩并校验 `/api/cn/account/deletion/status` 匿名/无 CSRF 返回 400 且零数据库调用；真实库模式仅在显式 `MINDTRACE_PG_DELETION_AUTHORIZATION=LOCAL_DELETION_ONLY` 时转发门禁并装配 `backend.deletion`。
- `scripts/china-browser-database.cjs`：新增显式 `LOCAL_DELETION_ONLY` 门禁（要求同时开启 `LOCAL_FEEDBACK_ONLY`），校验 `0005_account_deletion.up.sql` 哈希与 `mindtrace_deletion.tasks` 空表/属主清理（先清 `tasks` 再删 `accounts`），并以最小权限 `auth_gateway` 连接池（`pools[3]`）创建 `PostgresDeletionGatewayRepository`（默认未开启时与既有 `0001–0004` 行为完全一致）。
- `tests/unit/china-browser-tools.test.ts`：新增离线单测覆盖授权环境变量转发、probe 模式 fail-closed 桩、backend 模式显式装配/缺省关闭，以及两脚本的静态权限与模块边界断言。
- `docs/CHINA_ACCOUNT_DELETION_DESIGN.md`：更新 §10.1 文件索引与 §10.2 分层验收核对，同步记录 App Router API 路由、前端 `/cn/auth/overview` 交互及本地测试宿主离线装配。
- `docs/CURRENT_HANDOVER.md`：更新断点交接。

## 3. 验证状态（严格分层）

- **已通过（离线）**：
  - `node --check scripts/run-china-browser.cjs` 与 `node --check scripts/china-browser-database.cjs` 语法通过；
  - 删除模块 + 中国大陆版路由/宿主边界 9 个离线单测文件：**9/9 文件、77/77 用例全绿**（含 `china-browser-tools.test.ts` 14/14、`china-deletion-http.test.ts` 13/13）；
  - `tsc --noEmit`、`eslint . --max-warnings=0`（0 errors / 0 warnings），以及本步全部改动文件 `prettier --check` 全绿。
- **未执行**：真实 PostgreSQL（固定 V2 `55433` 应用 `0005` 迁移或 `55434` 隔离重跑）、浏览器 E2E（含 `--probe` 与 `LOCAL_DELETION_ONLY`）、真实 CloudBase/Qwen API、Worker 宿主调度。

## 4. 证据与阻断

- **最新真实证据（只读保留）**：
  - Step 6B 二轮 `--live` 4/4 全绿：`.tmp/cloudbase-cam-probe-cfb53201b5c94e4ba528ff4affffcab6/result.json`
  - Step 6C-4 PG 16 隔离全链路 7/7 全绿：`.tmp/postgres-deletion-e660bdd02c2e4c47bbb3bc5b36ac71f1/result.json`
- **当前未解决阻断项 / 待决事项**：
  1. **安全收尾**：用户侧需确认已在腾讯云 CAM 控制台禁用或删除非生产探针测试密钥（`mindtrace-probe-test`）。
  2. **上线前门禁**：Tombstone/TTL 待产品法务拍板；删除 Worker 运行载体与生产 CAM 凭据注入方式待确认；`0005` 尚未应用到固定 V2 集群（`55433`）；PostHog 保持禁用；`开发规范.md` 存在既有 Prettier 风格差异未触碰。

## 5. 下一步执行指令（自包含）

- **唯一目标**：P1-C 绿灯区（离线代码、路由、前端交互、宿主装配、单测与设计文档）已全部收口，由用户授权下一步方向（二选一）：
  - **选项 A（红灯区，需先按规范 §5.3 授权）**：在固定 V2 测试库（`55433`）上评审并推进 `0005_account_deletion.up.sql` 迁移（或重跑本地隔离 PG 16 `55434` `scripts/test-postgres-deletion.ps1` 验证端到端）；
  - **选项 B（红灯区/受控本地验证，需先按规范 §5.3 授权）**：在本地授权运行 `node scripts/run-china-browser.cjs --probe` 离线浏览器探针，或在已完成 `0005` 的本地隔离库上执行账户删除浏览器 E2E 场景。
- **本步禁止事项**：未经明确授权，严禁触碰 `55433` V2 集群、修改 `0001–0005`、读取/解密 DPAPI 凭据、调用真实 CloudBase/Qwen 或启用 PostHog。
- **完成标准**：任何红灯区单步操作须先按规范 §5.3 说明影响并获得明确授权，单步执行并落盘脱敏证据后立即暂停交接。
