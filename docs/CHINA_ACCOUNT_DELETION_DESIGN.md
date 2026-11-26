# MindTrace 中国大陆版 P1-C：账户删除完整技术设计

> **文档状态：** 实施已落盘（离线单测 + 本地隔离 PG 16 端到端 + 非生产 CloudBase CAM V3 协议实测全绿；待产品法务拍板与上线前部署门禁）  
> **基准日期：** 2026-11-26  
> **适用范围：** MindTrace 中国大陆版（CloudBase Auth + PostgreSQL 16 + Next.js 服务端单体）  
> **变更边界：** 本文档同步记录 P1-C 设计规范、离线/本地隔离 PG 16 验证及非生产 CloudBase 协议实测结论；固定 V2 集群（`55433`）、既有迁移（`0001–0004`）与生产环境均**未改动**。

---

## 1. 设计目标与架构边界

1. **双版本严格隔离**：本设计仅适用于中国大陆版（`AUTH_PROVIDER=cloudbase`、`DATA_BACKEND=postgres`）。不修改海外版 Firebase Authentication / Firestore 的账户删除与认证路径。
2. **隐私与数据权利合规**：账户删除是可验证、幂等、可审计的系统能力，不以“软停用”代替物理删除；删除完成后清除全部个人业务数据与认证凭据，仅保留最小化完成审计记录。
3. **与匿名分析解耦**：PostHog 匿名事件删除遵循独立设计（见 [POSTHOG_DELETION_DESIGN.md](POSTHOG_DELETION_DESIGN.md)），当前保持禁用；不承诺账户删除自动覆盖无账户关联的匿名浏览器事件。
4. **不改写历史迁移**：`0001–0004` 已登记迁移文件严格只读；所有新增对象、权限调整与触发器兼容必须由后续新增迁移（`0005`）前向完成。

---

## 2. 账户与删除任务状态机（双状态解耦）

将**业务访问闸门**与**删除执行进度**彻底分离，避免在两张表中重复表达 `processing` / `failed` 导致状态漂移。

### 2.1 状态定义

| 维度         | 存储位置                         | 允许状态                                                                                               | 语义说明                                                                                                                                                                                       |
| ------------ | -------------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 账户访问闸门 | `mindtrace.accounts.status`      | `active`、`deletion_requested`（最终删除后行不存在）                                                   | 提交删除申请后立即冻结为 `deletion_requested`；冷静期等待、处理中、自动重试、对账挂起、人工排障期间**始终保持冻结**。仅在冷静期内、尚未被 Worker 领取且经重新认证的取消流程中可恢复 `active`。 |
| 删除任务进度 | `mindtrace_deletion.tasks.state` | `requested`、`processing`、`retry_wait`、`reconciliation_required`、`failed`、`completed`、`cancelled` | 记录删除生命周期状态。`failed` 表示自动预算耗尽或遇到永久错误、等待人工排障，**绝不代表账户恢复可用**。                                                                                        |

### 2.2 跨表不变量（由数据库事务与受控函数强制维护）

| 任务状态                                                                         | 对应 `mindtrace.accounts` 状态                           | 说明                                                                |
| -------------------------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------- |
| `requested` / `processing` / `retry_wait` / `reconciliation_required` / `failed` | 账户行存在且 `status = 'deletion_requested'`             | 任何未解决任务必须对应冻结账户；每账户最多存在一个未解决任务        |
| `cancelled`                                                                      | 账户行存在且 `status = 'active'`（除非后续发起了新周期） | 仅可由 `requested` 转移而来，且发生时任务未被领取、未到计划执行时间 |
| `completed`                                                                      | 账户行**不存在**，`tasks.app_user_id IS NULL`            | 上游删除核验通过且本地最终删除事务提交后达成                        |

### 2.3 状态转移图

```mermaid
stateDiagram-v2
    [*] --> requested: 用户申请删除（需近期认证+二次确认）\naccounts.status: active → deletion_requested\n立即撤销全部会话与凭据
    requested --> cancelled: 冷静期内且未领取（clock_timestamp() < scheduled_at）\n经重新认证后取消\naccounts.status: deletion_requested → active
    requested --> processing: 到期领取（clock_timestamp() >= scheduled_at）\n递增 task_version, attempt_count, lease_epoch
    processing --> retry_wait: 确认安全可重试的瞬态错误\n且未超次数/期限预算
    retry_wait --> processing: 到达退避时间后重新领取
    processing --> reconciliation_required: 上游 DeleteUsers 或本地提交结果未知
    reconciliation_required --> processing: DescribeUserList 核验或人工确认可安全继续
    processing --> failed: 永久错误 / 达到重试次数或 14 天上限\n账户保持冻结
    failed --> processing: 受审计运维流程启动新有限重试周期\n不改变账户冻结状态
    processing --> completed: 上游已核验删除 + 本地账户及业务数据物理删除\nON DELETE SET NULL 断开 app_user_id
    cancelled --> [*]
    completed --> [*]
```

### 2.4 冷静期、取消边界与重试预算

- **冷静期计算**：`scheduled_at = requested_at + interval '30 days'`，全部使用数据库生成的 UTC `timestamptz(6)` 与 `clock_timestamp()`，不信任客户端或应用节点时钟。
- **严格时间闸门**：
  - 用户取消严格要求 `state = 'requested'`、未曾被 Worker 领取，且 `clock_timestamp() < scheduled_at`；同时必须要求重新验证身份。
  - Worker 领取严格要求 `clock_timestamp() >= scheduled_at`。
  - 一旦进入 `processing`（含后续进入 `retry_wait` / `reconciliation_required` / `failed`），**不再允许普通用户取消**。
- **重新申请隔离**：取消时递增 `task_version` 并将旧任务置为终态 `cancelled`；用户若再次申请删除，必须创建全新 `deletion_id`，不可重开旧任务。
- **自动重试策略**：
  - 初次执行后最多自动重试 **8 次**，且不晚于 `scheduled_at + interval '14 days'`（即 `retry_deadline`）。
  - 退避序列（带随机抖动）：`1 分钟 → 5 分钟 → 15 分钟 → 1 小时 → 6 小时 → 之后上限 24 小时`。
  - 每次领取原子递增 `attempt_count` 与 `lease_epoch`；每次状态转移原子递增 `task_version`。
  - 达到次数或期限上限后转入 `failed`，账户保持 `deletion_requested` 冻结状态。人工修复后仅可由受审计运维入口开启新的有限重试周期，绝不自动解冻账户。

---

## 3. 统一业务冻结屏障与全局锁序

### 3.1 当前源码缺口（已核实）

- [transaction.ts](file:///d:/Projects/AI-Mood-Journal/src/server/data/postgres/transaction.ts#L82-L101) 在 `BEGIN` 后仅执行 `roleCheckSql` 与 `mindtrace.set_local_user($1)`，**未在事务开始时锁定并验证 `mindtrace.accounts.status = 'active'`**。
- [china-http.ts](file:///d:/Projects/AI-Mood-Journal/src/server/journal/china-http.ts#L99) 先检查会话与账户准入快照，再另起数据库事务调用 Repository；两步不共享同一事务。
- [account-repository.ts](file:///d:/Projects/AI-Mood-Journal/src/server/data/postgres/account-repository.ts#L132) 的 `getAccessSnapshot()` 仅为普通一致性读，不持有行锁。
- 目前仅基础同意、AI 同意写入（[account-repository.ts](file:///d:/Projects/AI-Mood-Journal/src/server/data/postgres/account-repository.ts#L191)）以及 AI 反馈受控函数（[0004_entry_feedback.up.sql](file:///d:/Projects/AI-Mood-Journal/db/postgres/migrations/0004_entry_feedback.up.sql#L58)）具备账户行锁校验。

### 3.2 统一冻结屏障设计

1. **所有个人业务事务统一前置账户行锁**：
   - 在 `createUserTransactions()` 开启事务并设置 `set_local_user($1)` 后，所有需要用户态访问的业务事务（日记 CRUD、统计摘要、反馈读写、设置/同意更新）在执行任何业务 SQL 前，先执行账户行锁并验证 `status = 'active'`：
     - 最简单可靠的基线方案：统一使用互斥行锁 `SELECT 1 FROM mindtrace.accounts WHERE app_user_id = $1 AND status = 'active' FOR UPDATE`，锁持续至事务结束。代价为同一用户的并发请求串行化，但彻底杜绝 `FOR KEY SHARE` → `FOR UPDATE` 的锁升级死锁风险。
     - 若后续因读并发需要改为只读事务 `FOR KEY SHARE`、写事务 `FOR UPDATE`，**必须**在真实 PostgreSQL 双连接并发测试中验证不存在同一事务内锁升级死锁。
   - 账户不存在或 `status <> 'active'` 时，事务立即失败并返回统一冻结/拒绝错误码，不泄露内部细节。
2. **删除申请的原子冻结与会话撤销**：
   - 申请删除的受控函数先锁定同一 `mindtrace.accounts` 行（`FOR UPDATE`），验证 `status = 'active'`，随后在同一事务内：
     1. 将 `accounts.status` 更新为 `'deletion_requested'`；
     2. 撤销该用户全部 `mindtrace_auth.sessions` 并物理删除对应的 `mindtrace_auth.session_credentials`；
     3. 将在途 AI 反馈记录（`mindtrace_feedback.entries` 中 `claimed` / `dispatched`）标记失效（如置为 `uncertain`）；
     4. 插入一条 `state = 'requested'` 的删除任务记录。
   - **并发线性化效果**：删除申请事务会等待已经开始的业务事务提交或回滚；删除申请提交后，排队等待账户行锁的新业务事务获得锁时立即看到 `deletion_requested` 并拒绝执行。
3. **身份解析、登录与刷新闸门**：
   - `mindtrace_identity` / `mindtrace_auth_gateway` / `mindtrace_auth_worker` 在检查会话、刷新 Token 或创建新会话时，均须锁定账户行并拒绝 `status = 'deletion_requested'` 的账户继续建立普通业务会话（取消删除专用的“重新验证 + 取消”窄通道除外，见 §5）。
4. **在途外部 AI 模型请求的线性化点**：
   - [china-feedback.ts](file:///d:/Projects/AI-Mood-Journal/src/server/journal/china-feedback.ts#L49) 在调用外部模型前释放数据库事务，模型返回后再重新验权落库。
   - 数据库事务无法原子撤回已经发往外部模型供应商的 HTTP 请求。因此明确定义：**线性化点为 `claim/dispatch` 数据库提交时刻**；提交删除申请后，所有在途请求的结果写回都会因账户行锁与状态校验被数据库拒绝，且不会发起新的模型请求；在删除提交前已获准发出的 HTTP 请求按在途操作处理并在返回时丢弃。

### 3.3 全局锁序规范（防死锁）

所有涉及多表行锁的业务与删除事务必须严格遵守以下从父到子的固定锁序：

```text
1. mindtrace.accounts (app_user_id)
2. mindtrace_deletion.tasks (deletion_id)          -- 仅删除/取消/领取流程
3. mindtrace_auth.sessions (app_user_id / session) -- 认证/撤销/删除流程
   └── mindtrace_auth.session_credentials
4. mindtrace.journal_entries (app_user_id, entry_id)
   └── mindtrace_feedback.entries
```

- 禁止任何函数先锁 `tasks`、`sessions` 或 `journal_entries` 再回头锁 `accounts`。
- `mindtrace_auth.bound_session`（`0003`）与 `mindtrace_feedback.access_entry`（`0004`）当前已遵守“先锁 `accounts`”的顺序，新设计与其完全对齐。

---

## 4. 数据库模型规格与 `0005` 迁移兼容边界

> 本节仅定义表结构、约束与受控函数契约，作为后续 `0005` SQL 草案的评审基准，不在本轮产出或执行 SQL。

### 4.1 删除任务表 `mindtrace_deletion.tasks`

| 字段                  | 类型与约束                                                                                                                                | 说明                                                                                 |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `deletion_id`         | `uuid PRIMARY KEY DEFAULT gen_random_uuid()`                                                                                              | 随机任务标识，对外/运维唯一引用                                                      |
| `app_user_id`         | `mindtrace.app_user_id REFERENCES mindtrace.accounts(app_user_id) ON DELETE SET NULL`                                                     | 未完成时非空；账户物理删除后自动置 `NULL` 保留最小完成审计                           |
| `state`               | `text NOT NULL CHECK (state IN ('requested','processing','retry_wait','reconciliation_required','failed','completed','cancelled'))`       | 任务进度状态                                                                         |
| `requested_at`        | `timestamptz(6) NOT NULL DEFAULT clock_timestamp()`                                                                                       | 申请时间（UTC）                                                                      |
| `scheduled_at`        | `timestamptz(6) NOT NULL`                                                                                                                 | 强制约束 `scheduled_at = requested_at + interval '30 days'`                          |
| `retry_deadline`      | `timestamptz(6) NOT NULL`                                                                                                                 | 强制约束 `retry_deadline = scheduled_at + interval '14 days'`                        |
| `next_attempt_at`     | `timestamptz(6)`                                                                                                                          | 下次允许领取时间（`requested` 时等于 `scheduled_at`，`retry_wait` 时为退避目标时间） |
| `task_version`        | `bigint NOT NULL DEFAULT 1 CHECK (task_version > 0)`                                                                                      | 每次状态变更递增，用于 CAS fencing                                                   |
| `attempt_count`       | `integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0)`                                                                                   | 实际领取执行次数                                                                     |
| `lease_epoch`         | `bigint NOT NULL DEFAULT 0 CHECK (lease_epoch >= 0)`                                                                                      | 每次领取递增，防止旧 Worker 迟到覆盖                                                 |
| `lease_until`         | `timestamptz(6)`                                                                                                                          | 当前租约到期时间（仅 `processing` 非空）                                             |
| `active_operation_id` | `uuid`                                                                                                                                    | 当前在途操作幂等 ID（`processing` 时非空，终态清空）                                 |
| `upstream_status`     | `text NOT NULL DEFAULT 'pending' CHECK (upstream_status IN ('pending','delete_dispatched','verified_deleted','reconciliation_required'))` | CloudBase 上游删除进度                                                               |
| `last_error_category` | `text`                                                                                                                                    | 固定枚举白名单错误码（不存原始异常或上游正文）                                       |
| `completed_at`        | `timestamptz(6)`                                                                                                                          | 终态完成时间                                                                         |
| `cancelled_at`        | `timestamptz(6)`                                                                                                                          | 终态取消时间                                                                         |
| `updated_at`          | `timestamptz(6) NOT NULL DEFAULT clock_timestamp()`                                                                                       | 最近更新时间                                                                         |

**关键约束与索引**：

- **不复制个人敏感信息**：任务表**绝不**保存 `email`、`subject`、`note`、Token、密文或原始错误消息。
- **部分唯一索引（每账户最多一个未解决任务）**：
  - `UNIQUE (app_user_id) WHERE state IN ('requested', 'processing', 'retry_wait', 'reconciliation_required', 'failed')`。
  - 未解决的 `failed` 或 `reconciliation_required` 任务在人工处理前阻止新开任务。
- **状态完备性 CHECK**：
  - `state = 'completed'` 要求 `app_user_id IS NULL`、`completed_at IS NOT NULL`、`upstream_status = 'verified_deleted'`、`lease_until IS NULL`、`active_operation_id IS NULL`。
  - 未解决状态要求 `app_user_id IS NOT NULL` 且 `completed_at IS NULL`、`cancelled_at IS NULL`。

### 4.2 现有十张业务表的删除覆盖核对

根据已核实的 `0001–0004` 迁移定义，物理删除 `mindtrace.accounts` 行时的清理覆盖如下：

| 序号 | 表名                                     | 所属迁移 | 与 `accounts` 关联                                           | 删除方式与验证要点                                                                            |
| ---- | ---------------------------------------- | -------- | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| 1    | `mindtrace.accounts`                     | `0001`   | 主表                                                         | 最终事务中由受控函数 `DELETE`                                                                 |
| 2    | `mindtrace.auth_identities`              | `0001`   | `ON DELETE CASCADE`                                          | 随账户级联删除；删除前需先读取 `subject` 供 CloudBase 删除使用                                |
| 3    | `mindtrace.product_consents`             | `0001`   | `ON DELETE CASCADE`                                          | 随账户级联删除                                                                                |
| 4    | `mindtrace.ai_processing_consents`       | `0001`   | `ON DELETE CASCADE`                                          | 随账户级联删除                                                                                |
| 5    | `mindtrace.journal_entries`              | `0001`   | `ON DELETE CASCADE`                                          | 随账户级联删除                                                                                |
| 6    | `mindtrace_feedback.entries`             | `0004`   | 经 `journal_entries` `ON DELETE CASCADE`                     | 随日记级联删除；且申请冻结时先使在途任务失效                                                  |
| 7    | `mindtrace_auth.sessions`                | `0002`   | `ON DELETE CASCADE`                                          | 申请删除时立即全部撤销；最终删除时级联物理清除                                                |
| 8    | `mindtrace_auth.session_credentials`     | `0002`   | 经 `sessions` `ON DELETE CASCADE`                            | 申请删除时立即物理删除密文信封；最终删除时确认无残留                                          |
| 9    | `mindtrace_auth.verification_challenges` | `0002`   | 无 `app_user_id` 外键（按 `address_hmac` 短期存活 ≤10 分钟） | 短期过期自动清理；确认不包含 `app_user_id` 长期关联，且不得在申请删除后允许新发普通登录验证码 |
| 10   | `mindtrace_auth.rate_limit_buckets`      | `0002`   | 无 `app_user_id` 外键（按 `bucket_hmac` 短期窗口 ≤24 小时）  | 窗口过期自动清理，无个人业务内容                                                              |

> [!IMPORTANT]
> 由于所有业务表均启用 `FORCE ROW LEVEL SECURITY`，最终删除函数的所有者（`mindtrace_deletion_owner`）**必须**对上述 1–8 号表拥有显式的 `DELETE`（及必要 `SELECT`/`UPDATE`）表权限与对应的 `TO mindtrace_deletion_owner` RLS 策略，否则 `ON DELETE CASCADE` 在 `FORCE RLS` 下会被策略拦截或因权限不足失败。此点必须在真实 PostgreSQL 集成测试中逐表验证。

### 4.3 与 `0001` 的前向兼容方案（不改写历史迁移）

1. **撤销直接状态写权限**：`0005` 执行 `REVOKE UPDATE (status) ON mindtrace.accounts FROM mindtrace_app;`（保留其他允许列的更新权，具体通过撤销表级/列级 `UPDATE` 后重授非 `status` 列实现），使应用角色无法通过普通 SQL 修改 `accounts.status`。
2. **受控取消与 `guard_account_write()` 兼容**：
   - `0001` 中 `mindtrace.guard_account_write()` 禁止一切 `OLD.status = 'deletion_requested' AND NEW.status <> OLD.status`。
   - `0005` 通过 `CREATE OR REPLACE FUNCTION mindtrace.guard_account_write()`（以 `mindtrace_owner` 身份前向升级）保留对普通 SQL 的严格禁止，仅当满足**全部**以下条件时放行 `deletion_requested → active`：
     - 当前调用处于受控取消函数的事务内（例如校验 `current_user = 'mindtrace_deletion_owner'` 且由取消函数设置的事务级受控上下文标识有效）；
     - 且同一事务内关联删除任务已原子锁定并校验为 `state = 'requested'`、未曾被领取且 `clock_timestamp() < scheduled_at`。
   - 普通角色（包括 `mindtrace_app`、`mindtrace_identity` 等）永远无法直接触发该转移。

---

## 5. RLS 与最小权限角色矩阵

### 5.1 角色职责与边界

| 角色                                        | 既有能力（`0001–0004`）                                                           | P1-C / `0005` 变更与边界                                                                                                                                                                                    |
| ------------------------------------------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mindtrace_app`                             | 核心表直接 SQL（受 owner RLS）；反馈函数执行权；现有 `accounts.status` 更新权     | **撤销 `accounts(status)` 更新权**；无 `mindtrace_deletion` 表权限；仅按需保留读取自身删除状态的窄受控函数执行权（若不走 gateway）                                                                          |
| `mindtrace_identity`                        | 身份查找与开户                                                                    | 无删除表权限；不得改写删除状态；对已冻结账户禁止重复开户或建立普通会话                                                                                                                                      |
| `mindtrace_auth_gateway`                    | 会话校验、触摸、撤销；验证码与限流函数                                            | 仅授予用户侧受控函数 `EXECUTE`：**申请删除**、**重新认证后取消删除**、**查询当前账户删除状态**；无删除任务表直读/直写权限                                                                                   |
| `mindtrace_auth_worker`                     | 会话信封读写、刷新与挑战清理                                                      | 不直接触碰删除任务表，不读取认证密文用于删除；如复用为后台 Worker 登录入口或另设 `mindtrace_deletion_worker`，均只能通过按 `deletion_id + task_version + lease_epoch + operation_id` fencing 的受控函数操作 |
| `mindtrace_auth_executor`                   | 认证函数 `NOLOGIN` 所有者，认证表 policy 较宽                                     | **不复用**于删除流程，严格保持既有认证函数职责                                                                                                                                                              |
| `mindtrace_feedback_owner`                  | 反馈函数 `NOLOGIN` 所有者                                                         | 不承担账户删除，不扩大权限                                                                                                                                                                                  |
| `mindtrace_owner`                           | 核心表与触发器所有者                                                              | 仅用于迁移与既有触发器职责，不作为运行时或 Worker 登录角色                                                                                                                                                  |
| `mindtrace_deletion_owner`（**新增**）      | `NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS` | `mindtrace_deletion` schema、任务表及全部删除受控函数的唯一所有者；受 `FORCE RLS` 约束，仅拥有明确授予的最小跨表策略与权限；任何登录角色均不可 `SET ROLE mindtrace_deletion_owner`                          |
| `mindtrace_deletion_worker`（**建议新增**） | `NOLOGIN` 组角色（由专用删除 Worker 登录账号继承，与普通 Web 进程分离）           | 仅拥有 `USAGE ON SCHEMA mindtrace_deletion` 及 Worker 受控函数 `EXECUTE` 权限；无任何表直读/直写权限；不接收任意 `app_user_id` 参数                                                                         |

### 5.2 受控函数安全规范

- 所有删除函数均为 `SECURITY DEFINER`，所有者固定为 `mindtrace_deletion_owner`，显式固定 `SET search_path = pg_catalog`，所有表与函数名全限定。
- `REVOKE ALL ON ALL TABLES / FUNCTIONS IN SCHEMA mindtrace_deletion FROM PUBLIC` 显式执行，并配置 `ALTER DEFAULT PRIVILEGES`。
- **Worker 函数接口 fencing**：
  1. `list_due_candidates(limit_count)`：只读返回到期候选 `deletion_id` 列表，**不加锁、不返回个人数据**。
  2. `claim_task(deletion_id, operation_id, lease_seconds)`：先锁 `accounts` 再锁 `tasks`，重验账户为 `deletion_requested`、任务为 `requested`/`retry_wait`（或租约已过期的 `processing`）、`clock_timestamp() >= next_attempt_at`、未超预算；原子递增 `attempt_count`、`lease_epoch`、`task_version`，返回执行所需的最小上下文（`deletion_id`、`task_version`、`lease_epoch`、`provider`、`issuer`、`subject` 列表，不含日记/邮箱/会话密文）。
  3. `mark_upstream_dispatched(...)` / `mark_reconciliation_required(...)` / `schedule_retry(...)` / `mark_failed(...)` / `finalize_local_deletion(...)`：全部强制校验 `deletion_id + task_version + lease_epoch + operation_id` CAS 条件；不匹配立即拒绝，防止旧 Worker 迟到覆盖。
- **运维只读与人工恢复接口**：独立于普通应用与 Worker，需显式运维角色，仅按 `deletion_id` 查询脱敏状态或开启受审计的新有限重试周期。

---

## 6. CloudBase 外部身份删除与对账协议（CAM V3 管理面）

### 6.1 认证面与管理面物理隔离

- 现有 [cloudbase-http.ts](file:///d:/Projects/AI-Mood-Journal/src/server/auth/providers/cloudbase-http.ts) 仅处理面向终端用户的 `/auth/v1/*` 认证面请求，不包含管理凭据。
- 上游用户删除通过腾讯云 API 管理面域名 `tcb.tencentcloudapi.com` 实现，采用 **TC3-HMAC-SHA256（CAM V3）** 签名，必须作为独立 `server-only` 管理适配器模块实现，**严禁**引入 Web 前端或普通业务 API 路由。

### 6.2 凭据与最小权限边界

- 删除 Worker 独占专用 CAM 子账号凭据（`SecretId` / `SecretKey`，或短期 STS 临时凭据），存储在受控服务端密钥管理中，**严禁**写入仓库、构建产物、前端环境变量、普通日志或异常消息。
- CAM 策略按最小权限收窄：
  - 仅允许 `tcb:DeleteUsers` 与 `tcb:DescribeUserList` 两个 Action；
  - Resource 严格限定到目标中国大陆版 `EnvId`（非生产测试与生产环境严格分离，绝不共用凭据或环境）。

### 6.3 删除执行与对账状态流转

```mermaid
flowchart TD
    A["Worker 领取任务<br/>claim_task 成功（持 lease_epoch & task_version）"] --> B["数据库标记<br/>upstream_status = delete_dispatched"]
    B --> C["调用 tcb.tencentcloudapi.com<br/>DeleteUsers（目标 EnvId + subject）"]
    C -->|明确成功| D["调用 DescribeUserList 复核<br/>确认用户已不存在"]
    C -->|明确可重试错误<br/>如限流/网络建连前失败| E["schedule_retry<br/>进入 retry_wait（指数退避）"]
    C -->|超时 / 5xx / 响应中断<br/>结果未知| F["mark_reconciliation_required<br/>禁止自动重发 DeleteUsers"]
    C -->|明确永久错误<br/>如权限/配置/非法参数| G["mark_failed<br/>账户保持冻结，告警人工介入"]
    D -->|确认已不存在| H["finalize_local_deletion<br/>校验 CAS → DELETE accounts → tasks=completed"]
    D -->|仍存在或核验异常| F
    F --> I["对账步骤（DescribeUserList 只读查询<br/>或人工核实）"]
    I -->|确认已删除| H
    I -->|确认仍存在且可安全重试| J["人工/受控推进回 processing<br/>重新执行 DeleteUsers"]
```

- **核心红线**：
  1. 绝不将 `/auth/v1/user/me` 的 profile 状态视为“已删除证明”。
  2. `DeleteUsers` 返回结果未知时，**禁止自动重发删除请求**，必须先进入 `reconciliation_required`，经 `DescribeUserList` 对账或人工确认后再推进。
  3. 只有在上游用户确认删除后，才执行 `finalize_local_deletion` 物理删除本地 `mindtrace.accounts`；本地删除若提交结果未知，同样进入运维只读核验流程，禁止盲目重发外部删除。

### 6.4 隔离环境 4 项协议契约实测结论（Step 6B 已闭环）

已在专用非生产 CloudBase 测试环境（`ap-shanghai`）使用虚构测试账号完成两轮脱敏实测：

- 首轮实测证据：`.tmp/cloudbase-cam-probe-e334120f26524013ba6f7dff5f8fb8ac/result.json`（CAM V3 验签与最小权限通过；定位到 `DescribeUserList` 需传 `UidList`、`DeleteUsers` 需传 `Uids`）；
- 二轮实测证据：`.tmp/cloudbase-cam-probe-cfb53201b5c94e4ba528ff4affffcab6/result.json`（4 项探针 HTTP 200、`strictSchemaAccepted: true` 全绿）。

| #   | 协议契约项                  | 实测结论（2026-11-26）                                                                                                                                                                                                                                                                                                                                                                                                   |
| --- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | 标识字段一致性              | **已确认完全一致**：`auth_identities.subject`（`/auth/v1/signin` 的 `sub`）与 `DescribeUserList` 返回的 `Response.Data.UserList[].Uid` 精确匹配（`matchedField: "Uid"`），适配器自动剥离其余 10 项 PII/扩展字段。                                                                                                                                                                                                        |
| 2   | `DeleteUsers` 幂等与返回体  | 请求体为 `{ EnvId, Uids: string[] }`；响应体为 `Response.Data.{SuccessCount, FailedCount}`。首次删除返回 `{ SuccessCount: 1, FailedCount: 0 }`；对已删除 `Uid` 重复调用返回 HTTP 200 `{ SuccessCount: 0, FailedCount: 1 }`（无 `Error` 字段）。适配器将 `FailedCount > 0` 或 `SuccessCount !== userIds.length` 判为 `allSucceeded: false`，由 Worker 严格转入 `reconciliation_required` 经只读 `DescribeUserList` 复核。 |
| 3   | `DescribeUserList` 对账能力 | 请求体为 `{ EnvId, UidList: [uid], PageNo, PageSize }`；响应体为 `Response.Data.{Total, UserList}`。删除前 `Total: 1` 精确命中，删除后 649ms 内首次轮询即返回 `Total: 0`、`UserList: []`。                                                                                                                                                                                                                               |
| 4   | 错误码分类表                | 首轮实测验证了 `UnknownParameter` 与 `MissingParameter` 真实返回码，已统一映射至 `CAM_INVALID_PARAMETER`（`failed`）；限流/权限/5xx/未知错误维持 fail-closed 分类。                                                                                                                                                                                                                                                      |

---

## 7. 最终审计记录、Tombstone 评估与隐私红线

### 7.1 完成后保留与清除清单

| 类别                     | 具体字段 / 数据                                                                                                                                                                                                                                                                                             |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **保留（最小完成审计）** | `deletion_id`、`state = 'completed'`、`requested_at`、`completed_at`、`attempt_count`、`upstream_status = 'verified_deleted'`、`last_error_category`（固定白名单码）、`task_version`、对应迁移/规则版本                                                                                                     |
| **必须清除**             | `tasks.app_user_id`（`ON DELETE SET NULL`）、`accounts`、`auth_identities`（含 `subject`）、`product_consents`、`ai_processing_consents`、`journal_entries`、`mindtrace_feedback.entries`、`sessions`、`session_credentials`、租约字段（`lease_until` / `active_operation_id`）、任何邮箱/原始异常/模型输出 |

### 7.2 Keyed-HMAC Tombstone 评估

- **当前结论**：**默认不启用**，列为待产品、隐私与法务评估的可选项。
- **理由**：即使使用 Keyed-HMAC，稳定的上游身份指纹仍属于可跨记录关联的伪名数据；既然已确认 CloudBase 具备 `DeleteUsers` + `DescribeUserList` 的上游删除与核验能力，上游身份一旦删除即无法再以原身份登录，优先不保留额外伪名标识。
- **若未来经审批决定启用**：必须满足独立密钥管理、域分离、严格访问审计、明确用途限制及法务批准的保留期限。

### 7.3 未知提交结果的只读核验与日志红线

- **未知提交核验**：由运维专用只读函数按 `deletion_id` 查询任务终态、版本号及“账户行是否仍存在”的布尔值；禁止根据普通用户可控字段推断提交结果，禁止在未核验前重发上游删除。
- **日志与脱敏**：严格遵守 [PRIVACY.md](PRIVACY.md) §6——日志与指标仅记录 `deletion_id`、状态转移、尝试次数与固定错误类别；绝不记录 `subject`、邮箱、日记正文、CAM 签名头、凭据或完整上游响应体。

---

## 8. 测试与验收矩阵（进入实施后的必需验证）

### 8.1 离线单元测试（`tests/unit/`）

- 状态机转移表全覆盖（含非法转移拒绝、重试预算与退避计算、14 天截止边界、CAS fencing 拒绝）。
- CAM V3 签名器与 `DeleteUsers` / `DescribeUserList` 响应 strict Zod schema 校验（仅使用虚构凭据与 mock transport，绝不触发真实网络请求）。
- 日志脱敏断言：验证错误路径不泄露 `SecretKey`、`subject`、邮箱或正文。

### 8.2 真实 PostgreSQL 集成与双连接并发测试（本地隔离 V2 实例）

1. **权限与 RLS 审计**：
   - 验证 `mindtrace_app` 无法直接 `UPDATE mindtrace.accounts SET status = ...`；
   - 验证 `mindtrace_deletion_owner` 为 `NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT`，且登录角色无法 `SET ROLE`；
   - 验证 `PUBLIC` 对 `mindtrace_deletion` 所有表/函数零权限；
   - 验证 `FORCE RLS` 下 `finalize_local_deletion` 能完整级联清除 1–8 号表且跨账户操作被拒绝。
2. **双连接锁等待并发证据**：
   - 申请删除 vs 正在进行的日记写入/读取（证明申请等待进行中事务，提交后排队中的新业务事务被冻结屏障拒绝）；
   - 取消删除 vs Worker 到期领取（证明同一账户锁串行化，仅一方成功，绝不同时进入 `cancelled` 和 `processing`）；
   - 租约过期后的新 Worker vs 迟到的旧 Worker（证明 `lease_epoch + task_version + operation_id` CAS 阻止旧 Worker 覆盖或删除）；
   - AI 反馈生成（模型请求期间）vs 删除申请提交（证明反馈写回被拒绝，不产生脏反馈）。
3. **跨周期隔离**：申请 → 取消 → 再次申请产生全新 `deletion_id`，旧 `deletion_id` 不可被任何函数重开。

### 8.3 CloudBase 隔离环境协议演练（另行授权）

- 仅在专用非生产测试 `EnvId` 中使用虚构测试账号验证 §6.4 的 4 项协议契约，形成脱敏证据后再进入生产部署审批。

---

## 9. 上线前待决事项与门禁

| #   | 门禁项                                                                                             | 责任方             | 当前状态                                                              |
| --- | -------------------------------------------------------------------------------------------------- | ------------------ | --------------------------------------------------------------------- |
| 1   | 确认是否**不保留** Keyed-HMAC tombstone，以及 `completed` / `failed` 审计记录的保留期限（TTL）     | 产品 / 隐私法务    | ⏳ 待拍板                                                             |
| 2   | 确认统一冻结屏障首版采用**全业务事务 `FOR UPDATE` 互斥账户行锁**（最简无锁升级死锁）               | 工程               | ✅ 已实施并经真实 PG 16 双连接锁等待验证                              |
| 3   | 在非生产 CloudBase 隔离环境核实 `DeleteUsers` / `DescribeUserList` 的 `sub`/`Uid` 映射与幂等错误码 | 工程（需另行授权） | ✅ 已闭环（Step 6B-3，二轮脱敏实测 4/4 `strictSchemaAccepted: true`） |
| 4   | 确认删除 Worker 的运行载体（独立定时任务 / CloudBase 托管后台进程）及 CAM V3 凭据注入方式          | 工程 / 运维        | ⏳ 待确认                                                             |
| 5   | 确认 `0005` 迁移设计与双连接并发测试计划通过评审                                                   | 工程               | ✅ 已通过本地隔离 PG 16 7/7 全绿验证                                  |

---

## 10. 实施落盘清单与分层验收核对（P1-C Step 1–7B）

### 10.1 已落盘文件索引

| 层次               | 文件路径                                                                                                                    | 职责与边界                                                                                                                     |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 数据库迁移         | `db/postgres/migrations/0005_account_deletion.up.sql`                                                                       | 双状态机、`mindtrace_deletion` 受控函数、最小权限角色矩阵、8 表 `FORCE RLS` 级联与 `0001` 前向兼容                             |
| 数据库回滚         | `db/postgres/migrations/0005_account_deletion.down.sql`                                                                     | 仅限显式目标钉选与校验和门禁的受控回滚脚本（未在 V2 执行）                                                                     |
| 业务冻结屏障       | `src/server/data/postgres/transaction.ts`                                                                                   | `runActive()` 事务内 `FOR UPDATE` 账户行锁与 `status = 'active'` 校验                                                          |
| CAM V3 管理面      | `src/server/deletion/cloudbase-cam-v3.ts`                                                                                   | 独立 `server-only` `TC3-HMAC-SHA256` 签名器、仅允许 `DeleteUsers`/`DescribeUserList`、PII 剥离                                 |
| 删除 Repository    | `src/server/deletion/postgres-deletion-repository.ts`                                                                       | 角色分离的 Gateway / Worker 受控函数封装、零直表 SQL、`bigint` CAS fencing、脱敏错误                                           |
| 删除 Worker        | `src/server/deletion/deletion-worker-service.ts`                                                                            | 严格状态机编排、`delete_dispatched` 禁止自动重发 `DeleteUsers`、指数退避与零 PII 摘要                                          |
| 用户侧 HTTP 与装配 | `src/server/deletion/china-deletion-http.ts`、`src/server/auth/china/local-runtime.ts`                                      | `status`/`request`/`cancel` 同源 Origin/CSRF、近期认证窗口、二次确认与清会话 Cookie；`chinaAccountDeletionRoute` 运行态适配器  |
| Next.js API 路由   | `src/app/api/cn/account/deletion/[action]/route.ts`                                                                         | 挂载中国大陆版 `POST /api/cn/account/deletion/{status,request,cancel}`，仅依赖运行态 `deletion` 槽，不引入 Firebase 或管理凭据 |
| 前端交互与文案     | `src/features/china-auth/panel.tsx`、`src/i18n/messages/cn-auth.ts`                                                         | `/cn/auth/overview` 个人入口嵌入 `ChinaAccountDeletionSection`：状态展示、二次确认申请、冷静期撤销、刷新与简体中文错误码映射   |
| 本地测试宿主装配   | `scripts/run-china-browser.cjs`、`scripts/china-browser-database.cjs`                                                       | `--probe` 离线模式 fail-closed 桩与 `/api/cn/account/deletion/status` 探针校验；真实库模式需显式 `LOCAL_DELETION_ONLY` 门禁    |
| 离线单测           | `tests/unit/china-deletion-http.test.ts`、`tests/unit/china-browser-tools.test.ts` 等 7 个文件                              | 覆盖迁移静态门禁、CAM V3、Repository、Worker、App Router 路由、前端 CSRF/SSR 简体中文渲染与本地测试宿主离线装配                |
| 隔离 PG 16 集成    | `tests/postgres/deletion.test.sql`、`tests/postgres/deletion-e2e.integration.test.ts`、`scripts/test-postgres-deletion.ps1` | 临时独立本地 PG 16（`127.0.0.1:55434` / `mindtrace_deletion_test`）7/7 端到端回归                                              |

### 10.2 分层验收核对（严禁混淆验收层级）

- **已通过（离线层）**：
  - 删除模块 + 中国大陆版路由/宿主边界全部相关离线单测文件（含 `china-deletion-http.test.ts` 13/13 与 `china-browser-tools.test.ts`）、Prettier、ESLint（`--max-warnings=0`）、`tsc --noEmit`、PowerShell AST 语法检查全绿。
- **已通过（真实本地 PG 16.16 临时隔离库，`127.0.0.1:55434`，Mock CloudBase）**：
  - `scripts/test-postgres-deletion.ps1 -AuthorizeLocalDeletionTest` 7/7 全绿（`Passed=true`、`Stopped=true`、`ClusterCleaned=true`、`Error=null`），实测证据保留在 `.tmp/postgres-deletion-e660bdd02c2e4c47bbb3bc5b36ac71f1/result.json`。
  - 覆盖：`0001–0005` 迁移、8 表 `FORCE RLS` 级联删除与旁观账户零误伤、down 迁移门禁、双连接冻结屏障锁等待、双连接取消 vs 领取串行化、迟到 Worker CAS fencing，以及完整 TypeScript Gateway + Worker + Repo + Mock CAM V3 端到端链路。
- **已通过（非生产 CloudBase 隔离环境 CAM V3 协议实测，Step 6B）**：
  - 首轮脱敏证据 `.tmp/cloudbase-cam-probe-e334120f26524013ba6f7dff5f8fb8ac/result.json` 验证 CAM V3 签名与最小权限，校准 `UidList`/`Uids` 入参及 `UnknownParameter` 错误分类；
  - 二轮脱敏证据 `.tmp/cloudbase-cam-probe-cfb53201b5c94e4ba528ff4affffcab6/result.json` 验证 `preDeleteDescribe`（`Uid` 精确匹配）、`firstDelete`（`SuccessCount: 1, FailedCount: 0`）、`postDeleteReconciliation`（649ms 内 `Total: 0`）与 `repeatDelete`（HTTP 200 `{ SuccessCount: 0, FailedCount: 1 }`），4/4 `strictSchemaAccepted: true`。
- **尚未执行（上线前阻断项）**：
  1. **产品/法务拍板**：Tombstone（当前默认不启用）与 `completed` / `failed` 审计记录 TTL。
  2. **运行载体与部署**：`0005` 尚未应用到固定 V2 集群（`55433`）；浏览器 E2E 尚未针对 `LOCAL_DELETION_ONLY` 实库运行；生产环境删除运行态装配、Worker 宿主调度与生产 CAM 凭据密钥管理待上述门禁关闭后实施（非生产探针测试密钥应及时禁用/删除）。
