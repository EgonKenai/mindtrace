# MindTrace 实时断点交接（2026-11-26）

## 1. 当前进度

- **已完成并闭环阶段**：
  - **P1-C（账户删除）**、**P1-D（用户原始数据导出）**、**P1-E 绿灯区（Step 1–4）与 `--probe`（Step 5）**：全部闭环。
  - **P1-E 红灯区单步 1 & 2（固定 V2 集群 `55433` 升级 `0005`/`0006` + 删除/导出完整浏览器 E2E）**：**已正式闭环**（`V2 passed: True; stopped: True`，46/46 全绿，`databaseCleanup: true`）。
  - **CloudBase 真实 `/auth/v1/user/me` 协议适配（绿灯区）**：**已完成**（通过脱敏诊断捕获真实 CloudBase `/auth/v1/user/me` 缺省 `status` 字段，最小放宽 `status` 缺省/`ACTIVE`/`DEFAULT` 及 `internal_user_type` 缺省/`null`/`generalUser`，同时严格拒绝 `PENDING`/`BLOCKED`、非普通用户类型与 `sub` 不一致）。
- **剩余待完成项（红灯区，单步推进，执行前须按 `开发规范.md` 第 5.3 节明确授权）**：
  1. 复测真实 CloudBase 登录校验（`diagnose:cloudbase:auth -- --live --operation=login`）；
  2. 真实 Qwen API 单条冒烟（`diagnose:qwen -- --live` / `smoke:qwen`）；
  3. 账户删除 Worker 实测（`scripts/run-china-deletion-worker.ts`）；
  4. 生产部署载体、CAM 密钥轮换与 Tombstone/TTL 确认（PostHog 保持关闭）。

## 2. 本步改动（本轮 5 个文件，未触碰 `0001–0006` SQL）

- `src/server/auth/providers/cloudbase-http.ts`：`profileSchema` 与 `verify()` 允许 `/auth/v1/user/me` 缺省 `status`（及 `ACTIVE`/`DEFAULT`）和缺省/`null` 的 `internal_user_type`，仍严格拒绝 `PENDING`/`BLOCKED`、非 `generalUser` 类型及 `sub` 不一致。
- `tests/unit/cloudbase-http-auth.test.ts`：更新拒绝用例并新增缺省/`DEFAULT`/`null` 放行回归单测。
- `tests/unit/cloudbase-auth-protocol-tool.test.ts`：同步更新 `user/me` 脱敏诊断失败用例（覆盖 `PENDING`、`UNEXPECTED_STATUS`、非普通用户类型）。
- `docs/CLOUDBASE_AUTH_INTEGRATION_PREPARATION.md`：记录隔离测试环境 `/auth/v1/user/me` 实测契约与边界。
- `docs/CURRENT_HANDOVER.md`：更新断点至本机 `--operation=login` 复测。

## 3. 验证状态（严格分层）

- **已通过（离线 + 真实 PG 16 + 真实 Chromium E2E）**：
  - 离线静态检查（`tsc --noEmit`、`eslint . --max-warnings=0`、`prettier --check`）与 CloudBase 相关单测全部通过；
  - 真实 PostgreSQL 16.16（`55433`）+ 真实 Chromium 完整 E2E（46/46 全绿、`databaseCleanup: true`）。
- **未执行（红灯区真实云端实测）**：
  - 真实 CloudBase `--operation=login` 复测、真实 Qwen API 冒烟、账户删除 Worker 实测。

## 4. 证据与阻断

- **最新真实证据（只读保留）**：
  - V2 `0006` + 删除/导出完整浏览器 E2E 全绿：`.tmp/postgres-v2-160828c6a93e4abebd4df7fc9fd93056/result.json` 与 `.tmp/china-browser-d61e6cf5-b3b2-42b7-b27a-00e71b1c785f.json`
  - 固定 V2（`55433`）升级 `0005`/`0006`：`.tmp/postgres-v2-cd7fcb90300743f69a8acf02c05eef48/result.json`
  - P1-E `--probe` 10/10、P1-D 导出 5/5、P1-C 删除 7/7、CAM V3 `--live` 4/4 证据保持不变。
- **当前无本地阻断**：待复测真实 CloudBase `--operation=login` 后推进 Qwen 冒烟与删除 Worker；PostHog 保持关闭。

## 5. 下一步执行指令（自包含）

- **唯一目标**：由用户在本机复跑 `pnpm run diagnose:cloudbase:auth -- --live --operation=login`（配合原有授权参数），确认 5 次请求与最终 `stage: "result"` 全部 `status: "passed"` 后，再单步推进真实 Qwen API 冒烟与删除 Worker 实测。
- **所属区域**：**红灯区（单步推进，完成后暂停并更新交接文档）**。
- **禁止事项**：严禁未经授权联网调用真实 API、严禁使用真实日记文本做冒烟、严禁修改 `0001–0006` SQL、严禁打印密钥/PII、严禁启用 PostHog。
- **完成标准**：`diagnose:cloudbase:auth -- --live --operation=login` 输出 `stage: "result", status: "passed", requestCount: 5, emailSendCount: 1`。
