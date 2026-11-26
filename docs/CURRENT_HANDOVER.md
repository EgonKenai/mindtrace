# MindTrace 实时断点交接（2026-11-26）

## 1. 当前进度

- **已完成阶段**：
  - **P1-C（账户删除）**、**P1-D（用户原始数据导出）**：均已正式关闭并留存真实 PG 16 实跑证据。
  - **P1-E Step 1（配置契约与受信任代理网络解析器）**、**Step 2（Web 生产运行态组合器 + 独立删除 Worker 宿主与 CLI）**：已完成。
  - **P1-E Step 3（5 个 `/api/cn/*` HTTP 路由适配器切换至 `resolveChinaRuntime()`）**：**已完成**。
- **下一阶段**：**P1-E Step 3b（将 `/cn/*` 页面与 `page-access.ts` 切换至 `resolveChinaRuntime()` + 页面分流单测）**。

## 2. 本步改动

- `src/server/auth/china/route-adapter.ts`、`src/server/journal/china-http.ts`、`src/server/journal/china-feedback-http.ts`、`src/server/deletion/china-deletion-http.ts`、`src/server/export/china-export-http.ts`：5 个 `/api/cn/*` 路由适配器从 `getChinaLocalRuntime()` 切换为 `resolveChinaRuntime()`；未启用时保持 fail-closed 404，显式启用但配置异常时 fail-closed 返回 503 且不泄漏敏感信息。
- `tests/unit/china-web-runtime.test.ts`：新增 3 项离线单测，覆盖 5 个路由适配器的默认 404、非法生产配置 503 零泄漏及生产单例分流。
- `docs/CURRENT_HANDOVER.md`：更新断点至 P1-E Step 3b。

## 3. 验证状态（严格分层）

- **已通过（离线静态与单测）**：
  - 定向单测 5 文件 / 38/38 全绿（含 `china-web-runtime`、`china-runtime-module-boundary`、`china-isolated-routes`、`china-deletion-http`、`china-export-http`）；
  - `tsc --noEmit`（0 errors）、`eslint . --max-warnings=0`（0 errors / 0 warnings）、改动文件 `prettier --check` 全绿；
  - 全量 `tests/unit/`：97/98 文件（1414/1416）通过（仅 `postgres-v2-tools.test.ts` 2 项既有 Windows ACL/命名管道用例受沙箱限制）。
- **未执行（留待 P1-E 后续步骤与红灯区授权后执行）**：
  - `/cn/*` 页面切换后的浏览器 `--probe` 复验；
  - 固定 V2 集群（`55433`）应用 `0005`/`0006`；真实 CloudBase 登录；真实 Qwen API 冒烟；删除 Worker 真实环境单次冒烟。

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

- **唯一目标**：完成 **P1-E Step 3b（纯离线绿灯区）** —— 将 `/cn/*` 页面及页面鉴权辅助（`page-access.ts`、`src/app/cn/auth/layout.tsx`、`src/app/cn/auth/trends/page.tsx`、`src/features/china-journal/page.tsx`）从 `getChinaLocalRuntime()` 切换为 `resolveChinaRuntime()`（异常配置 fail-closed），补充页面分流离线单测并跑通 `tsc`/`eslint`/`prettier`/全量单测。
- **所属区域**：**绿灯区（纯离线代码 + 单元测试 + 静态检查，修改文件上限 ≤ 6 个）**。
- **涉及路径**：`src/server/auth/china/page-access.ts`、`src/app/cn/auth/layout.tsx`、`src/app/cn/auth/trends/page.tsx`、`src/features/china-journal/page.tsx`、`tests/unit/china-web-runtime.test.ts`、`docs/CURRENT_HANDOVER.md`。
- **禁止事项**：严禁触碰 `55432`/`55433` 固定集群、DPAPI 凭据、`0001–0006` 原文件、真实 Qwen API / 生产 CloudBase / 国际版 Firebase 路径；严禁启用 PostHog；严禁破坏 `china-runtime-module-boundary.test.ts` 与 `china-isolated-routes.test.ts` 的命名空间隔离断言。
- **完成标准**：4 个页面/鉴权文件切换至 `resolveChinaRuntime()` 且定向单测、全量单测与静态检查全绿，更新 `docs/CURRENT_HANDOVER.md` 后暂停。
