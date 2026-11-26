# 中国大陆版阶段 2B-1：PostgreSQL SQL 基础

## 状态与安全范围

目标为 PostgreSQL 16+、UTF8。本机未发现 psql/postgres/pg_ctl、Docker 或 Podman，常用安装目录也不存在。
因此本阶段只编写 SQL、静态源码检查、手动授权的本地 psql 测试入口和真实数据库测试用例。
没有实际执行 SQL，没有验证 PostgreSQL 语法、执行计划、锁、RLS 或回滚成功。
没有安装数据库/驱动、读取数据库凭据、连接生产服务、创建云资源或改变 MindTrace 的运行路径。

静态测试不是 SQL 解析器，更不是数据库模拟器。下文的真实验证均为待执行项。
既有的 `src/server/data/contracts` 四个文件保持不变。CloudBase 3 秒事件函数不是 SQL 测试运行环境。

## 文件与执行分工

- `db/postgres/bootstrap/roles.sql`：管理员审核的集群角色引导，不创建登录账号、密码或角色成员关系。
- `db/postgres/migrations/0001_accounts_identity_journal.up.sql`：显式事务中的五表、域、检查函数、触发器、索引、权限和策略。
- 对应 `.down.sql`：只允许固定回环测试数据库、显式授权、按版本逆序的破坏性开发回滚。
- `tests/postgres/schema.test.sql`：可由 psql 执行的 SQL 断言与虚构数据清理，尚未实跑。
- `tests/unit/postgres-migrations.test.ts`：无连接的静态防回归检查。
- `scripts/test-postgres-schema.ps1`：只操作已有本地测试数据库，默认拒绝执行；没有自动安装或创建数据库功能。

## 表与关系

| 表                     | 主键/外键/唯一约束                                                       | 核心内容                                              |
| ---------------------- | ------------------------------------------------------------------------ | ----------------------------------------------------- |
| accounts               | app_user_id 主键                                                         | locale、时区、成年确认、账户状态与服务端时间          |
| auth_identities        | identity_id UUID 主键，账户外键；完整 `(provider, issuer, subject)` 唯一 | 不保存邮箱，不自动合并；来源键使用 C 排序以区分大小写 |
| product_consents       | `(app_user_id, consent_id)` 复合主键，账户外键                           | 两种基础同意各自的版本与布尔决定                      |
| ai_processing_consents | `(app_user_id, consent_id)` 复合主键，账户外键                           | 接受或拒绝独立 AI 同意及其版本                        |
| journal_entries        | `(app_user_id, entry_id)` 复合主键，账户外键                             | 状态数值、标签、正文、日期快照、精确时间与 revision   |

四个账户外键都定义 ON DELETE CASCADE，普通应用角色不能删除账户；账户永久删除服务尚未实现。
五表当前没有自然需要引用 `(所有者, 子资源ID)` 的子表，因此没有伪造复合外键字段，也没有增加第六张生产业务表。
SQL 集成测试单独创建/删除 `mindtrace_test.journal_dependents_fixture`，用真实复合外键引用日记复合主键，
验证跨用户引用不成立和级联清理。此项是未来反馈/行动项等依赖表的约束模板，不应描述为生产五表中已存在复合外键。

## 约束、数值与时间

- 评分使用无固定 scale 的 numeric，并检查 1–10 且等于 trunc(value)。原方案建议 smallint，
  但直接 SQL 将 5.5 转 smallint 时可能先舍入再检查，无法拒绝非整数来源值；numeric 整数 CHECK 避免这一点，不改变领域 number 类型。
- sleep_hours 使用无固定 scale 的 numeric，范围 0–24，拒绝 NaN/Infinity；不对小数进行新舍入。
- note 使用 UTF8 text 和 char_length<=5000，按 Unicode 码点而非字节/UTF16 单元计数。
- 标签 CHECK 校验一维、数量 1–5、ID 受控、无 NULL、无重复；所有者 ID 长度和来源类型均有约束。
- local_date 使用 date，限定公元 1–9999 年。时区须在服务器时区目录中；触发器校验发生时间、保存时区和日期一致。
  应用未来仍须复用 Intl/IANA 校验，PostgreSQL tzdata 与 Node.js ICU 的别名或版本差异需要集成验证。
- 账户删除请求不能通过 UPDATE 恢复为 active；服务端时间由触发器生成；不允许应用修改所有者、主键、创建时间或 revision。
- INSERT revision=1；每次 UPDATE 使用行锁下的 OLD.revision+1，不引入 expectedRevision。revision 上限保持 JS 安全整数范围。
  普通 SQL UPDATE 的并发重检/触发器行为必须用下述双连接测试验证，不能用静态检查代替。

精确时间的权威存储为 `*_seconds bigint` 和 `*_nanoseconds integer`，分别用域约束限定范围。
对应 timestamptz(6) 是 GENERATED ALWAYS 的可读投影，明确向下取整到微秒，不是排序、迁移或回读契约的权威值。
原始 123456789 纳秒仍完整保留，不能只 SELECT 生成列后宣称无损往返。
转换函数拆分整天、天内秒和微秒，避免直接将远期时间点乘以浮点秒而损失精度。
时间来源只能使用整数秒/纳秒；适配器必须先调用阶段 2A schema，不能让 SQL 的整数输入强制转换替无效分数输入做舍入。
发生时间和所有服务端时间都采用同一精度表示，因此不需要改变 PreciseInstant 契约。
未来导入历史时间需要单独批准的管理员工具；本阶段没有允许应用打开“导入模式”的 GUC 开关。

精确历史索引：`(app_user_id, occurred_at_seconds DESC, occurred_at_nanoseconds DESC, created_at_seconds DESC, created_at_nanoseconds DESC, entry_id DESC)`。
它等价于契约中的发生时间、创建时间、ID 倒序，并保留亚微秒的先后次序；日期窗口另有 `(app_user_id, local_date)` 索引。
不设置同日唯一约束，不改聚合公式；不增加 JSONB 文档兜底存储。

## 数据库角色与 RLS

| 角色               | 权限                                                               | 禁止事项                                                           |
| ------------------ | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| mindtrace_owner    | 拥有业务 schema、表和函数；引导时只获当前数据库的 CREATE 权限      | NOLOGIN、NOBYPASSRLS、非超级用户；不授给应用或身份角色             |
| mindtrace_app      | 自己账户/同意/日记的有限列读写，删除自己的日记；读取自己的身份映射 | 不拥有表、无身份写入、无账户删除、无 TRUNCATE、无 DDL/角色管理权限 |
| mindtrace_identity | 专用于可信服务端的身份查询及账户/映射 INSERT                       | 不得成为普通应用成员；没有日记/同意读取、身份改绑或删除权限        |

三个角色都是 NOLOGIN、NOINHERIT、非超级用户且 NOBYPASSRLS。引导发现角色危险属性或未审查的角色继承时拒绝继续。
真实登录角色、密码和角色成员关系尚未创建。将来需要独立普通应用池与身份池，不能把两个角色都授给同一个应用登录。
身份池是得到 appUserId 之前的最小可信查询入口，因此身份 SELECT 策略跨账户；输入必须来自服务器验证后的来源和 subject，
不能暴露给浏览器。它与普通应用的 owner-only RLS 是明确隔离的权限例外，不是公开账号查询功能。

五张业务表均 ENABLE + FORCE ROW LEVEL SECURITY，普通应用策略同时限制读取和写入所有者。
表所有者也受 FORCE 限制，但超级用户始终能绕过 RLS，不能把管理员测试身份当作生产应用身份。
外键/唯一检查可能绕过 RLS；不得直接向前端透出数据库约束错误、表名、参数或内部详情。
固定错误码交给未来适配器转换，普通资源的“属于他人”和“不存在”仍使用相同结果。
RLS 不负责验证 Cookie、认证签名、成年确认或当前条款版本；这些仍由现有语义对应的服务端准入层负责，不能因为数据库有策略而绕过它。

## 事务级上下文与连接池

未来适配器每次检出连接后：BEGIN → 必要的 SET LOCAL ROLE → 调用 `mindtrace.set_local_user($1)` → 全部带所有者条件的语句 → COMMIT/ROLLBACK → 归还连接。
helper 使用 set_config(...,true)，同时写入当前事务的 xid8。策略只在指纹匹配当前事务时取用户 ID。
即使错误代码曾将用户 GUC 设置成会话级，上一事务的指纹在下一事务也失效；缺失上下文默认不可见。
禁止在 autocommit 的单独语句里设置上下文后再查询；禁止在请求参数里直接接受 scope。
GUC 不是认证凭据：控制同一应用 SQL 连接的人仍能设置其他用户上下文，故需可信服务器、参数化 SQL 和阻断注入。
此设计仅防止无意的连接复用泄漏，不承诺防御被完全攻陷的应用服务器。

## 迁移与回滚

引导角色由本地管理员显式执行。版本迁移使用事务、同一 advisory lock、5 秒锁等待和 30 秒语句上限。
`mindtrace_meta.schema_migrations` 不授予应用，记录版本、名字、文件 SHA-256 和执行时间。
本地 runner 从文件字节计算哈希，通过 psql 变量提供；迁移重跑/乱序会拒绝，不用 IF NOT EXISTS 掩盖五表结构漂移。
生产使用前须建立受审查迁移执行流程，核对既有记录与版本控制文件的哈希；数据库里有哈希并不能自动检测后续人为 DDL 改动。

down 只允许数据库名 `mindtrace_schema_test`、服务器回环地址、显式 allow_destructive_rollback=yes 且当前最高版本为 1。
它按依赖顺序删除已知对象和该版本记录，不使用 DROP SCHEMA CASCADE、不删除数据库/集群角色，不在错误时自动执行。
测试脚本只有显式 `-RollbackAfterSuccess` 才在成功后调用 down；失败保持现场，需管理员另行检查清理。
生产逆向迁移需另行审查，不得解除这个开发回滚保护直接用于生产；新库已有数据时不能简单切回 Firestore。
备份、PITR、恢复演练和账户永久删除仍未实现，不保证现有 CloudBase 套餐具备这些能力。

## 未来本地真实执行条件与命令

需要用户先单独准备 PostgreSQL 16+、psql、UTF8 的全新可丢弃数据库 `mindtrace_schema_test`，TCP 回环监听。
测试管理员须有本地超级用户权限以创建 NOLOGIN 角色、切换角色、检查 RLS 外的清理结果；这只针对测试，生产应用绝不能用超级用户。
密码通过受保护的本地 pgpass 等机制提供，不放进 URI、参数、源码、日志或本文件；不要使用指向云数据库的隧道/端口转发。
脚本 -X 禁止加载用户 psqlrc，-w 禁止意外等待密码提示；不会读取应用 .env.local 或创建数据库。

```powershell
# 尚未执行；必须先确认是专用本地数据库，再显式授权。
powershell -NoProfile -File scripts/test-postgres-schema.ps1 -AuthorizeLocalDatabase -Port 5432 -AdminUser postgres -RollbackAfterSuccess
```

所有连接参数固定回环和测试库，不接收任意 URL/数据库名；预检失败不会应用迁移。
无授权开关则在找 psql/连接之前立即拒绝。SQL 断言中间提交，失败可能留下虚构测试行，严禁在共享数据库执行。
普通测试覆盖实际约束、角色、隔离、同日多条、纳秒、分页、AI 拒绝、账户状态、回滚、连接复用与关联清理。
连接复用测试使用一条物理连接跨事务模拟池复用；将来仍须实际数据库驱动连接池的并行归还/复用测试。

## 双连接并发测试方案（尚未执行）

单连接 SQL 用例不能证明并发正确。以下必须在结构测试之外，用同一专用本地库的两个独立 psql 会话执行。
各会话设置 statement_timeout/lock_timeout 以保证失败有界，关闭自动重试；所有数据均为虚构标识。

### 并发编辑

1. 管理员使用 identity 角色创建 `fictional-race-owner` 账户；应用角色设置自己的事务上下文并创建 revision=1 的日记。
2. 会话 A：BEGIN，SET LOCAL ROLE mindtrace_app，set_local_user，UPDATE mood；查询自己的 revision=2，保持事务未提交。
3. 会话 B：BEGIN，同一角色/用户上下文，UPDATE stress；它应等待 A 的行锁。
4. 管理员会话通过 `pg_blocking_pids` 和仅属于该测试库的 application_name 过滤确认 B 被 A 阻塞，不以固定 sleep 判断。
5. A COMMIT；B 完成后必须读到 revision=3，mood 和 stress 的修改均存在，然后 COMMIT。
6. 用两个不同用户各自的同名 entry_id 再测，无越权且不应互相等待同一行锁；清理测试账户。

### 同身份并发注册

1. A：BEGIN，SET LOCAL ROLE mindtrace_identity，创建候选账户 A 并插入固定完整身份键，保持未提交。
2. B：BEGIN，同一可信角色创建候选账户 B，插入同一完整身份键；确认 B 等待唯一索引冲突。
3. A COMMIT 后 B 必须收到 23505 并整笔 ROLLBACK；候选 B 不能残留，完整身份只有一个所有者。
4. adapter 阶段再验证捕获冲突后在新的受控事务中解析原映射，返回幂等结果，不重新绑定身份，也不把原始错误返回给用户。
5. 对不同 issuer 的相同 subject 进行对照，应允许不同身份，但旧 UID 的 appUserId 主键冲突仍不能自动合并。

### 连接池与恢复

未来驱动池设 max=1 交替执行 A/B 请求，覆盖 COMMIT、显式 ROLLBACK、SQL 失败、超时后连接丢弃。
每次重新借用连接都必须在新事务设置上下文；没有上下文时读取为 0，写入失败。
另在全新库执行 up → SQL 测试 → 显式 down → up；比较结构目录、权限和迁移记录，进行失败中断的原子性验证。
这些均未由本地静态测试证明，也没有作为本次“数据库验证通过”计数。

## 尚未验证与下一阶段

- 没有真实 PostgreSQL 语法/执行验证，SQL 文件及 psql/PowerShell runner 都须先在本地专用实例实跑。
- 管理型 PostgreSQL 的角色管理权限、运行版本/扩展、时区库、连接限制和费用需要独立确认。
- text 不能存 NUL，非法 UTF16 代理也无法无损存入 UTF8。阶段 2A 的普通字符串 schema 未拒绝这些值；
  未来适配器必须报告固定安全错误，不能悄悄删字符；如需收紧公共 schema，必须先申请契约变更。
- 账户契约允许旧记录缺少时间，SQL 新记录始终具有服务器时间；历史缺失字段导入策略未实现，不伪造原始时间。
- 本阶段不实现 identity/account/journal adapters、不改变现有 consent-service 的 status=active 行为；新触发器接入前需要单独兼容评审。
- 下一批建议仅新增 `src/server/data/postgres/{connection,transaction,identity-repository,account-repository,journal-repository,cursor,time}.ts`，
  和独立本地集成测试配置/测试；数据库驱动须先解释用途再获授权，不改现有生产选择器、认证、API或 Firestore repository。

参考官方说明：

- [PostgreSQL RLS 与所有者/约束边界](https://www.postgresql.org/docs/16/ddl-rowsecurity.html)
- [事务 ID 函数](https://www.postgresql.org/docs/16/functions-info.html)
- [日期与时间函数](https://www.postgresql.org/docs/16/functions-datetime.html)
