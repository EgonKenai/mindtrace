# MindTrace 实时断点交接（2026-11-26）

## 1. 当前进度

- **已完成阶段**：
  - **P1-C（账户删除）**、**P1-D（用户原始数据导出）**、**P1-E 绿灯区（Step 1–4）与 `--probe` 复验（Step 5）**：全部完成。
  - **P1-E 红灯区单步 1（固定 V2 集群 `55433` 升级 `0005`/`0006`）**：**已正式通过**（`V2 passed: True; stopped: True`）。
  - **P0+P1+P2 全链路审计修复（绿灯区）**：**已完成**（修复 `account/deletion/status` E2E 契约断言与 `badOrigin` 覆盖、加固 `china-http.ts` 跨实例 `PostgresError`/`ChinaAuthError` 映射、修复 `panel.tsx` 对 `/api/cn/auth/session` 返回 `400` 映射为 `UNAUTHENTICATED`）。
- **下一阶段**：**P1-E 红灯区剩余实测（单步推进，每步执行前须按 `开发规范.md` 第 5.3 节获明确授权）**：
  1. 在本机 PowerShell 5.1 对 `55433` 执行 `run = 0e723b9a-c0bf-4146-bda6-455269bd947e` 残留数据「只读盘点 → 定向清理并复核 11 表归零停库」；
  2. 重跑固定 V2 集群（`55433`）完整浏览器 E2E（`-AuthorizeLocalFeedbackV2 -Reuse -IncludeDeletion -IncludeExport`）；
  3. 真实 CloudBase 登录校验（`diagnose:cloudbase:auth -- --live`）与真实 Qwen API 单条冒烟（`diagnose:qwen -- --live`）。

## 2. 本步改动（本轮 6 个文件，未触碰 `0001–0006` SQL）

- `scripts/china-account-browser-scenarios.cjs`：修正 `initialStatus` 断言为 `{ hasActiveRequest: false }`，补充 `deletion/status` 的 `badOrigin`（`400`）校验。
- `tests/unit/china-v2-account-e2e.test.ts`：同步修正 `deletion/status` mock 契约与 `Origin` 检查，补充 `handleChinaJournal` 跨实例 `PostgresError` 回归单测。
- `src/server/journal/china-http.ts`：新增跨模块实例安全的 `postgresErrorCategory` 与 `ChinaAuthError` 识别，避免误落 `503`。
- `src/features/china-auth/panel.tsx`：`fetchSessionCsrf` 将 `/api/cn/auth/session` 的 `400`/`401` 统一映射为 `UNAUTHENTICATED`。
- `tests/unit/china-export-ui.test.ts`：补充 `/api/cn/auth/session` 返回 `400 -> UNAUTHENTICATED` 与 `503 -> UNAVAILABLE` 回归单测。
- `docs/CURRENT_HANDOVER.md`：更新断点至本机残留盘点/清理与 `-Reuse` 复跑。

## 3. 验证状态（严格分层）

- **已通过（纯离线静态检查与定向单测）**：
  - `node --check scripts/china-account-browser-scenarios.cjs`、`tsc --noEmit`（0 errors）、`eslint . --max-warnings=0`（0 errors / 0 warnings）、5 个改动文件 `prettier --check` 全绿；
  - 定向单测：`china-v2-account-e2e.test.ts`（11/11）、`china-export-ui.test.ts`（7/7）、`china-export-http.test.ts`（9/9）、`china-deletion-http.test.ts`（13/13）、`china-journal.test.ts`（48/48）、`china-browser-tools.test.ts`（15/15），合计 **103/103 全绿**。
- **未执行（红灯区实测，须用户在本机按授权单步执行）**：
  - `55433` 残留数据清理、`-Reuse -IncludeDeletion -IncludeExport` 复跑、真实 CloudBase 登录、真实 Qwen API 冒烟、删除 Worker 实测。

## 4. 证据与阻断

- **最新真实证据（只读保留）**：
  - 固定 V2（`55433`）升级 `0005`/`0006` 通过：`.tmp/postgres-v2-cd7fcb90300743f69a8acf02c05eef48/result.json`
  - 最近一次 `Reuse` 42/43 通过证据：`.tmp/postgres-v2-d1bc529785b94185b73912352c4a04fa/result.json` 与 `.tmp/china-browser-0e723b9a-c0bf-4146-bda6-455269bd947e.json`
  - P1-E Step 5 `--probe` 10/10、P1-D 导出 5/5、P1-C 删除 7/7、CAM V3 二轮 `--live` 4/4 证据保持不变。
- **当前阻塞与待决项**：`55433` 残留 `run = 0e723b9a-c0bf-4146-bda6-455269bd947e` 虚构测试数据，须先盘点归属并定向清理归零后再重跑 `-Reuse`；CAM 非生产探针密钥、Tombstone/TTL、生产部署载体、PostHog 关闭状态不变。

## 5. 下一步执行指令（自包含）

- **唯一目标**：由用户在本机 Windows PowerShell 5.1 先清理 `run = 0e723b9a-c0bf-4146-bda6-455269bd947e` 残留数据（确认 `unknown_accounts = 0` 且 11 表归零停库），再单步复跑 `powershell.exe -NoProfile -File .\scripts\run-postgres-feedback-v2.ps1 -AuthorizeLocalFeedbackV2 -Reuse -IncludeDeletion -IncludeExport`（口令 `REUSE FEEDBACK V2`）。
- **所属区域**：**红灯区（单步推进，完成后立即暂停并核对新 `.tmp/` 证据）**。
- **禁止事项**：严禁重复运行 `-UpgradeTo0006`、严禁 `TRUNCATE` 或清理未知归属数据、严禁修改 `0001–0006` SQL 原文件或执行 down migration、严禁打印 DPAPI 明文、严禁启用 PostHog。
- **完成标准**：`V2 passed: True; stopped: True` 且新 `china-browser-*.json` 全绿 + `databaseCleanup: true`，更新 `docs/CURRENT_HANDOVER.md` 后暂停。
