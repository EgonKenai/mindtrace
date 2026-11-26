# 阶段 2B-2B：身份、账户与同意 Repository

## 范围与状态

独立实现阶段 2A 的 IdentityRepository、AccountRepository，依赖阶段 2B-2A 的连接池与事务封装。
没有接入现有网站、Firebase repository、service、认证或 API；没有 CloudBase Auth、后端切换、用户迁移或账号删除功能。
不改变 SQL migration、领域契约、版本常量或生产环境配置，不增加依赖。
实现阶段完成了离线测试。后续经单独授权，于 2026-11-21 在既有本地 PostgreSQL 16.16 执行真实 Repository 集成测试：**1/1 通过，执行一次、retry=0、退出码 0**，七个阶段标记全部出现。
实际 SQL、身份冲突回查、同意原子回滚、RLS 和删除状态保护已在该本地测试范围内通过，不代表生产环境或未覆盖场景验证完成。
安全预检确认五表为空、迁移哈希与角色权限正确；Schema 原本存在，因此没有恢复迁移或修改 migration。成功后五表为空，数据库正常停止、端口无监听、无相关测试残留进程。
本次脱敏证据为 `.tmp/postgres-repositories-48cb85607c1f46bab11a87b9092de371/` 中的 result、events、lifecycle 与 verification 文件；这些文件不进入 Git。

## 文件

- `identity-repository.ts`：完整身份键查询、旧 Firebase UID 保留、服务器生成 CN ID、原子开户与唯一冲突回读。
- `account-repository.ts`：get、ensure、同一快照读取、基础同意和独立 AI 同意。
- `repository-data.ts`：复用现有 schema，返回固定安全错误；拒绝 NUL 和不成对 UTF16 代理字符，不修改或正规化原文。
- `errors.ts`：仅增加允许的 `23505` 状态码，供适配器区别唯一冲突与死锁/序列化冲突；日志仍只记录原有固定分类。
- `tests/unit/postgres-repositories.test.ts`：模拟驱动响应并运行真实事务封装的离线契约测试，不是 SQL 引擎或真实并发证明。
- `tests/postgres/repositories.integration.test.ts`：独立授权的本地真实 SQL/RLS/并发测试。

## 身份与可信边界

身份 repository 不是认证验证器。调用方必须先在服务端验证来源、issuer、subject、签名/会话及撤销状态。
不能直接把浏览器请求体转给 resolve/provision，不能用类型断言或 schema 解析代替认证。
本阶段不新增验证器，不接入现有认证，因此不存在新的公开身份查询入口。

resolve 只按 `(provider, issuer, subject)` 三列完整且区分大小写查询；不存在按邮箱或裸 UID 自动合并。
registerLegacyFirebase 使用已审核身份的 subject 作为 appUserId；provisionChina 使用服务器 `crypto.randomUUID()` 生成 `cn_<UUID v4>`。
两种开户方法都不接受 appUserId 参数；额外 uid、邮箱或 owner 字段会被 strict schema 拒绝。

开户步骤在身份池的同一笔事务中完成：

1. 读取完整身份键；存在时幂等返回，不重置账户偏好或状态。
2. 创建新账户，再创建身份映射；任何失败都回滚整笔事务。
3. 身份角色仅有账户 INSERT 权限，所以账户插入不使用 RETURNING，也不读取账户表。
4. 映射插入可以 RETURNING 白名单字段及服务器时间；校验返回身份和新 owner 与预期一致。

只在明确 `23505` 唯一冲突且原事务已结束后，开启新的只读查询事务，按原完整身份键查找赢家。
找到则返回赢家；找不到则报固定 `IDENTITY_CONFLICT`，不会把新身份绑定到已有 UID。
这覆盖 Firebase 不同 issuer 使用相同 UID 的拒绝路径，以及 CN 并发开户失败候选账户的回滚。
没有写入重试、重新生成 ID 重试、按邮箱补救或身份 UPDATE。
40001、40P01、超时、连接异常和 outcome_unknown 不触发此唯一冲突恢复。

## 账户与同意

所有账户方法显式接收可信身份解析后的 UserScope，使用应用池的事务上下文，并在 SQL 条件中显式绑定 app_user_id。
应用池与身份池不可混用，不能自动 SET ROLE 或改用管理员连接。
普通应用角色对身份表的写入/改绑继续由现有权限阻止；读取自己的映射仍遵循现有 SQL 策略。

| 方法                      | 实际行为                                                                                   |
| ------------------------- | ------------------------------------------------------------------------------------------ |
| get                       | 只读本人账户，缺失返回 null；输出使用明确字段白名单                                        |
| ensure                    | 缺失才 INSERT，冲突 DO NOTHING 后重新读取；不 UPDATE，不重置偏好、成年确认、时间或删除状态 |
| getAccessSnapshot         | 用单条 SQL 的同一 MVCC 快照读取账户与当前两类同意，不混合三次 READ COMMITTED 读取          |
| recordConsent             | 同事务更新成年确认和语言/时区，再 upsert 基础同意及接受/拒绝 AI 决定                       |
| recordAiProcessingConsent | 锁定本人 active 账户，仅 upsert AI 决定，不修改基础同意或账户偏好                          |

getAccessSnapshot 的 JSONB 仅是白名单结果的传输投影，不是新的 JSONB 存储或日记内容复制。
秒字段显式转 text，纳秒显式转 integer，再复用无损时间转换和领域输出 schema，不用 Date 回读排序时间。
所有服务器时间仍由原有触发器生成，不能由输入指定；基础同意更新用固定 `(0,0)` 成年确认标记触发数据库写入当前服务器时间，不保存客户端时间。

基础更新带 `status='active'` 条件并持有账户行锁，独立 AI 更新前用 SELECT FOR UPDATE 锁定同样条件的账户。
这使删除请求与同意写入串行；已 deletion_requested 的账户不会被重新激活或写入新决定。
缺失和删除中写入均返回固定 NOT_FOUND，不泄漏额外资源状态；ensure 可以读取删除状态，但不会恢复它。
同意操作不创建缺失账户；开户须先经可信身份流程，ensure 仅接受已验证用户的可信 scope。

两个同意 ID 和三个版本值全部复用服务器常量，不接受客户端覆盖。
基础输入复用原 schema 并在适配器边界 strict 拒绝额外管理字段；不修改原 HTTP schema 行为。
AI 同意拒绝保存为 accepted=false；缺失、拒绝和过期不等同于接受，不影响已有合法基础准入。
evaluateConsentAccess 仍负责解释成年、账户状态、基础条款和 AI 当前版本；repository 不是完整的服务准入层。
接受 AI 同意本身不授予未成年/未完成基础同意账户 AI 使用权。

## 安全错误与日志

仅传递固定 DataContractError / PostgresError，不透出原始 pg 错误、约束详情、SQL、参数、身份键或凭据。
不增加正文、邮箱、token、Cookie 或 subject 日志；现有事务日志字段白名单保持不变。
23505 是安全允许的判别码，原始 constraint/detail/message 不被保存到错误 cause 或日志中。
NUL/无效代理字符会固定拒绝，不悄悄删字符，也不修改共享 schema。

没有新增表、集合或持久化字段，导出和账号删除覆盖仍使用已有五表及关联外键设计；真实迁移、备份恢复、永久删除仍未实现。

## 离线检查

```powershell
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test:unit
git diff --check
```

离线覆盖身份幂等、23505 后新事务回查、不合并跨 issuer 账户、无写入重试、CN ID、原子事务调用顺序、同意版本与拒绝、删除保护、所有者过滤、无损时间、严格输入和日志脱敏。
模拟响应证明调用与边界契约，不证明真实锁、SQL 权限或失败事务的数据库原子性。

## 真实集成测试：需要另行授权

入口：`pnpm test:postgres:repositories`。
独立配置只包含 Repository 测试，retry=0，不进入默认单元测试、Firebase integration、E2E 或 CI。
显式使用 default reporter，避免 agent reporter 隐藏成功阶段标记；输出只有固定阶段名，失败转换为安全分类。

安全前置条件：

1. 单独授权启动现有 PostgreSQL 16.16，目录为 D:/MindTraceLocal/postgres16-test/data，仅监听 127.0.0.1:55432；无转发到云端的隧道。
2. 固定数据库 mindtrace_schema_test，UTF8，0001 up 已存在且 SHA-256 一致，五张业务表为空。
3. 沿用本地 postgres、mindtrace_local_app_test、mindtrace_local_identity_test；两个业务登录仅有已审查的组权限，不能拥有表、BYPASSRLS 或超级用户权限。
4. 密码由用户在普通 PowerShell 隐藏输入，或由获授权的本地外层入口读取受保护凭据并仅传入子进程环境；不放在参数、聊天、仓库、日志或 .env.local。
5. 设置以下非敏感参数，再安全提供三个密码变量后执行；本轮不执行这些命令。

```powershell
$env:MINDTRACE_PG_TEST_AUTHORIZATION = 'LOCAL_ONLY'
$env:MINDTRACE_PG_HOST = '127.0.0.1'
$env:MINDTRACE_PG_PORT = '55432'
$env:MINDTRACE_PG_DATABASE = 'mindtrace_schema_test'
$env:MINDTRACE_PG_TLS = 'false'
$env:MINDTRACE_PG_APP_USER = 'mindtrace_local_app_test'
$env:MINDTRACE_PG_IDENTITY_USER = 'mindtrace_local_identity_test'
# Securely supply these in the current process only; never echo:
# MINDTRACE_PG_TEST_ADMIN_PASSWORD
# MINDTRACE_PG_APP_PASSWORD
# MINDTRACE_PG_IDENTITY_PASSWORD
pnpm test:postgres:repositories
```

授权/目标不符时在构造池之前拒绝，不连接默认数据库，不读取 .env 或 pgpass，不启动数据库、应用迁移或创建角色。
管理员仅预检与成功后清理本次虚构行；业务操作全部使用真实受限角色。

本次本地真实测试已验证：

- Firebase UID、CN ID、完整身份键幂等及不同 issuer 的 UID 冲突。
- 两个真实身份连接在初次查无映射后使用 barrier 同时继续，实际制造 23505 并验证仅一条候选账户存活，无孤儿账户。
- 实际账户与同意的 SQL、触发器时间、JSON 投影、版本准入和 AI 拒绝独立性。
- 在 AI 同意写入处仅对虚构参数注入非法 locale，触发真实数据库 CHECK，验证前面的账户/基础同意更改整体回滚。
- 访问另一个实际存在账户及同意时被 RLS 隐藏；普通应用对身份 INSERT/UPDATE 被拒绝。
- 删除中账户不能被 ensure/任一同意方法恢复或修改，成功后五表清理确认。

并发 barrier 证明两个初始查询都未找到映射，且预期捕获一次真实唯一冲突；它不额外采集 pg_blocking_pids，不能宣称记录了锁等待时长。
失败不重试、不 down、不清理已提交虚构账户，保留现场；全部成功才按本次随机 ID 清理。
入口关闭所有池，外层流程仍须正常停止本地 PostgreSQL 并清除测试密码环境变量。
失败时不要绕过空表预检重跑，应先审查证据并单独授权残留处理。

仍不覆盖生产托管环境、CloudBase Auth、历史数据导入、备份恢复、账号永久删除，以及上一阶段尚未完成的网络故障/连接池压力测试。
本次也没有单独执行 ensure 的缺失账户插入分支、并发删除与同意操作的锁等待观测，或记录 Repository 竞争的阻塞 PID/等待时长；这些不能由幂等 ensure 和唯一冲突断言替代。
