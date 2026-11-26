# MindTrace 实时断点交接（2026-11-26）

## 1. 当前进度

- **已完成阶段**：
  - **P1-C（账户删除）**、**P1-D（用户原始数据导出）**：均已正式关闭并留存真实 PG 16 实跑证据。
  - **P1-E 全部纯离线绿灯区步骤（Step 1–4）**：**已完成**（配置契约与代理网络解析、Web 运行态组合器、独立删除 Worker 宿主与 CLI、全部 `/api/cn/*` 路由与 `/cn/*` 页面切换至 `resolveChinaRuntime()`、Web 脱敏启动自检 CLI 及 `ARCHITECTURE.md`/`PRIVACY.md` 同步）。
- **下一阶段**：**P1-E Step 5（全量切换 `resolveChinaRuntime()` 后的闭环本地浏览器 `--probe` 复验；后续真实 PG `55433`/云端联调均属红灯区，须先获授权）**。

## 2. 本步改动

- `src/server/china-runtime/preflight.ts`：新增纯离线 Web 运行态脱敏启动自检逻辑与 CLI 执行器（`runChinaWebRuntimePreflight`、`parseWebPreflightCliArgs`、`runChinaWebRuntimePreflightCli`，支持可选 `--require-opt-in`，不连库、不发网络请求、零凭据回显）。
- `scripts/check-china-web-runtime.ts`：新增 Web 运行态启动自检可执行 CLI 入口。
- `tests/unit/china-web-runtime-preflight.test.ts`：新增 4 项离线单测，覆盖合法/非法配置自检、零密钥回显、`--require-opt-in` 门禁及退出码（0/1/2）。
- `docs/ARCHITECTURE.md` & `docs/PRIVACY.md`：补充 P1-E 统一运行态解析、最小权限角色分离、独立删除 Worker、脱敏自检及 PostHog 硬关闭说明。
- `docs/CURRENT_HANDOVER.md`：更新断点至 P1-E Step 5。

## 3. 验证状态（严格分层）

- **已通过（离线静态与单测）**：
  - China 运行态定向单测 5 文件 / 32/32 全绿；
  - `tsc --noEmit`（0 errors）、`eslint . --max-warnings=0`（0 errors / 0 warnings）、改动文件 `prettier --check` 全绿；
  - 全量 `tests/unit/`：98/99 文件（1421/1423）通过（仅 `postgres-v2-tools.test.ts` 2 项既有 Windows ACL/命名管道用例受沙箱限制）。
- **未执行（留待后续复验与红灯区授权后执行）**：
  - 闭环本地浏览器 `--probe` 复验；
  - 红灯区实测：固定 V2 集群（`55433`）应用 `0005`/`0006`、真实 CloudBase 登录、真实 Qwen API 冒烟、删除 Worker 真实环境单次冒烟。

## 4. 证据与阻断

- **最新真实证据（只读保留）**：
  - P1-D 隔离 PG 16 导出 5/5：`.tmp/postgres-export-b9461b609cff4695be4d6655751a115b/result.json`
  - 隔离 PG 16 删除集成 7/7：`.tmp/postgres-deletion-9b382a987ab24e25bc9f62e17abfe4a1/result.json`
  - CAM V3 二轮 `--live` 4/4：`.tmp/cloudbase-cam-probe-cfb53201b5c94e4ba528ff4affffcab6/result.json`
  - 浏览器 `--probe` 10/10：`.tmp/china-browser-445db1ad-3c6c-4a98-aa53-3251667782c9.json`
- **上线前待决 / 阻断项**：
  1. 确认已在腾讯云 CAM 控制台禁用或删除非生产探针测试密钥（`mindtrace-probe-test`）。
  2. Tombstone/TTL 待产品法务拍板；生产部署载体与 CAM 凭据注入方式待确认；`0005`/`0006` 尚未应用到固定 V2 集群（`55433`）；PostHog 保持 `POSTHOG_ENABLED=false`。

## 5. 下一步执行指令（自包含）

- **唯一目标**：完成 **P1-E Step 5（闭环本地浏览器 `--probe` 复验）** —— 先只读核查 `scripts/run-china-browser.cjs` 参数与是否触碰真实数据库/凭据；确认纯本地闭环且不触碰 `55433`/DPAPI/真实云端后，运行一次 `--probe` 复验全部 `/cn/*` 页面与 `/api/cn/*` 路由在 `resolveChinaRuntime()` 下的 10/10 兼容性并留存新 `.tmp/` 证据（若需绑定本地端口或启动 Chromium 超出沙箱限制，先说明影响并按规范处理）。
- **所属区域**：**本地闭环验证（若涉及真实 PG `55433`/凭据/云端则立即停止并按红灯区第 5.3 节请求授权）**。
- **涉及路径**：只读核查 `scripts/run-china-browser.cjs`，仅在必要时更新 `docs/CURRENT_HANDOVER.md`（不修改已有 `.tmp/` 证据）。
- **禁止事项**：严禁触碰 `55432`/`55433` 固定集群、DPAPI 凭据、`0001–0006` 原文件、真实 Qwen API / 生产 CloudBase / 国际版 Firebase 路径；严禁为绕过 Chromium 阻塞降低系统安全限制；严禁启用 PostHog。
- **完成标准**：记录 `--probe` 复验结果与新证据路径（或明确记录阻塞原因），更新 `docs/CURRENT_HANDOVER.md`（指向经授权的红灯区首步）后暂停。
