# 阶段 2B-2C：PostgreSQL 日记 Repository

## 范围与状态

实现阶段 2A JournalRepository 的独立 PostgreSQL 适配器，不接入网站、认证、service、API 或生产后端选择器。
没有修改 Firebase repository、SQL migration、领域契约、Qwen 或 CloudBase 配置，没有安装新依赖。
实现阶段完成了离线测试。后续经单独授权，于 2026-11-21 在既有 PostgreSQL 16.16 执行真实日记集成测试：**1/1 通过，执行一次、retry=0、退出码 0**，六个阶段标记全部出现。
实际 CRUD、所有者隔离/RLS、日期快照、纳秒 keyset 分页、并发 revision 和测试外键级联已在该本地测试范围内通过，不代表生产环境或未覆盖场景验证完成。
安全预检通过；未修改或重跑 migration。测试后额外只读确认五表为空、专用测试 schema 不存在；数据库正常停止，55432 无监听、无 PID 文件或相关测试残留进程。
脱敏证据保留在 `.tmp/postgres-journal-ff938ed85a2d46cfae9c9c0382e0f475/` 的 result、events、lifecycle 与 verification 文件中，不进入 Git。

## 文件与方法

- `journal-repository.ts`：create、get、list、update、delete、listTrendRecords、listSummaryRecords。
- `journal-cursor.ts`：独立 PostgreSQL v3 游标，不改或复用 Firestore v2 codec。
- `journal-row.ts`：白名单列、精确时间和 numeric 映射、最小趋势/摘要投影。
- `tests/unit/postgres-journal.test.ts`：模拟驱动与真实事务封装的离线测试，不模拟 SQL 引擎。
- `tests/postgres/journal.integration.test.ts` / 独立 Vitest 配置：仅在未来单独授权后运行。

所有方法先校验可信 UserScope，使用应用池事务内的 set_local_user，并在 SQL 中显式限定 app_user_id。
身份池不能用于日记访问。schema 解析和 owner 指纹都不替代服务端认证；本阶段不新增认证或同意准入逻辑。
未来接入时必须先验证身份映射及产品同意，不得把客户端 owner 参数直接当作 scope。

create 在服务端生成 UUID，只插入可写业务列；revision、createdAt 和 updatedAt 由现有触发器生成。
get/update 对不存在或属于其他用户的资源均返回 null；delete 均返回 false。
查询或返回行若异常包含不同所有者，则安全拒绝整个结果，不静默筛掉问题行，不泄漏其字段。
输出使用领域 schema 与明确字段白名单，不返回所有者字段、SQL 列细节或内部状态。

## 校验与数据兼容

复用 createJournalRecordSchema、updateJournalRecordSchema、journalRecordSchema 和原日记输入 schema：

- mood/stress/energy/sleepQuality 整数 1–10；sleepHours 0–24，保留小数。
- 受控标签 1–5 个、无重复；note 允许空字符串，最多 5000 个 Unicode 码点。
- 不 trim、不正规化 Unicode、不改变正文、评分语义或标签规则。
- 未知字段、客户端管理字段、空更新、仅含 undefined 的更新、无效日期/时区均拒绝。
- 复用 repository-data 对 NUL、不成对 UTF16 代理字符的拒绝；不悄悄替换乱码或删字符。

数据库 bigint 以字符串回读，纳秒为整数，复用 instantFromColumns / instantToColumns。
缺失时间、无效时间范围或非安全整数 revision 返回固定 invalid_data，不补造服务器时间。
排序键和游标不经过 JavaScript Date；本实现不输出新的 ISO API 格式，也不改变现有 service 序列化。

numeric 先转文本，再做有限值和十进制往返检查，最后用既有领域 schema 验证。
6.5000 等等值表示允许；无法按领域 number 无损往返的旧高精度值、NaN、Infinity、下溢值或超过 400 字符的异常 numeric 文本会拒绝，不静默舍入。
正常 JavaScript sleepHours 数值生成的 PostgreSQL 十进制表示在该范围内；旧数据导入策略仍需单独审查。

## 日期快照与 revision

Repository 接收可信服务层已经计算的 occurredAt/localDate/timeZone，而不是从浏览器直接接受日期快照。
发生时间变化时，契约要求三项同时提供，适配器同时写入秒、纳秒、本地日期和时区。
日历有效性由共享 schema 检查，日期与时间/时区是否一致由原有 SQL trigger 验证。
只修改正文、标签或数值时，不读取账户时区、不重算日期，也不写上述快照列。
账户日后改时区不会通过普通编辑改变历史快照。

UPDATE 不写 revision，不先读后写；由数据库行锁和 OLD.revision+1 trigger 原子递增，并 RETURNING 本次结果。
不新增 expectedRevision，不承诺防止旧表单覆盖同一字段；不自动重试冲突、死锁或未知提交。
同一本地日期允许多条记录，本适配器不引入日期唯一性。

## 稳定分页与游标

历史排序为：occurredAt 秒 DESC、纳秒 DESC、createdAt 秒 DESC、纳秒 DESC、entryId COLLATE C DESC。
使用这五项组成严格小于的 keyset 条件，limit 默认 20、最大 50，查询 limit+1。
nextCursor 来自最后一条实际返回记录，不是额外探测行；没有 OFFSET 或无界历史读取。
发生时间被编辑后，分页不是跨请求快照，调用方应刷新列表，不保证这种编辑下跨页永不重复。

游标 envelope 复用阶段 2A 的 version=3、backend=postgres、ownerScope 和精确时间字段。
ownerScope 为带 PostgreSQL/v3 命名空间的 SHA-256 前 32 位；不是签名，也不是授权凭据。
所有查询始终独立限定可信所有者。持有或构造一个自己范围内的排序边界不能扩大用户数据权限。

codec 只接受自己生成的规范 base64url/UTF8/JSON 表示，最大 2048 字符。
严格拒绝多余字段、重复 JSON 键、无效 UTF8/Unicode、非规范表示、时间字段越界、错误版本、后端或所有者指纹。
Firestore v2/v3 游标均不能作为 PostgreSQL 游标使用。无效游标统一 INVALID_CURSOR，在借连接前拒绝。
游标不是加密数据；不要把它当作存储秘密或记录到普通日志的理由。

## 趋势与统计

listTrendRecords 仅选择本地日期和五项数值；listSummaryRecords 另加受控标签。
两者不选择正文、完整时间、资源 ID、revision 或其他账户信息；内部 owner 只用于隔离校验，不对外返回。
日期窗口复用 localDateSchema，包含起止两天，拒绝反向范围；按保存的 local_date 整理，不用服务器 UTC 日期分组。
返回窗口内全部记录，保留同日多条；不新增聚合公式、不伪造缺失日为 0，也不静默限量截断统计。
这是有日期条件的统计投影，不是历史列表的无限读取接口；未来数据量扩大时需评审内部流式/分批实现，不能通过丢记录解决资源问题。

## 删除和关联清理边界

现有 Firestore 删除会清理 entryFeedback、safetyEvents 和相应 suggestionOutcomes。
这些数据域尚未迁移，现有 PostgreSQL 五表没有对应的日记依赖表。
本实现只删除当前所有者的日记行，并由数据库执行已存在的本地 FK 级联；不调用 Firestore，不跨库删数据，也不假装完成了 AI/安全关联清理。

因此删除跨域兼容**尚不完整，不能据此切换生产运行路径**。
未来迁入这些关联域时必须定义复合所有者外键/安全清理事务，并补齐导出和账号删除覆盖。
本阶段没有新增生产表/集合，原有覆盖清单不变；永久账号删除和数据导出仍未实现。

真实测试会在专用 schema 中创建一张临时生命周期的持久测试表，使用复合 (app_user_id, entry_id) FK 和 ON DELETE CASCADE。
它仅证明本地复合关联约束与级联模式，**不是反馈、安全或建议结果的真实适配器**。

## 错误与隐私

不存在/其他所有者使用相同 null/false；数据库权限失败为 permission，输入/存量数据错误为 invalid_data，无效游标为 INVALID_CURSOR。
并发/唯一冲突为 conflict，连接故障为 connection，超时和取消沿用既有固定分类；COMMIT 不确定仍为 outcome_unknown。
不返回原始 pg 错误、SQL 参数、约束详情或正文，不新增日记/游标/用户 ID 日志。
所有失败由原事务层回滚或淘汰连接，Repository 不执行自动写入重试。

## 离线验证

```powershell
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test:unit
git diff --check
```

离线验证 CRUD 调用、所有者过滤、字段规则、Unicode 边界、时间无损往返、日期快照字段选择、游标拒绝、分页参数、投影和脱敏。
它们不能证明真实 PostgreSQL SQL、RLS、锁等待、revision 触发器、索引使用或关联删除已经成功。

## 真实集成入口与验证范围

命令为 `pnpm test:postgres:journal`，独立配置、retry=0、default reporter，不进入 unit/Firebase integration/E2E/CI。
必须另行授权，先启动既有 D 盘 PostgreSQL 16.16，仅监听 127.0.0.1:55432，无云端隧道或代理转发。
固定数据库 mindtrace_schema_test、UTF8、0001 up 校验和一致、五张业务表为空、mindtrace_journal_test 不存在。
三项密码通过获授权的安全本地方式仅提供给子进程；不放入命令行、仓库、聊天、日志或 .env.local。
入口不读取密码文件，不启动数据库、不应用 migration、不创建/修改角色。

```powershell
$env:MINDTRACE_PG_TEST_AUTHORIZATION = 'LOCAL_ONLY'
$env:MINDTRACE_PG_JOURNAL_FIXTURE_AUTHORIZATION = 'LOCAL_DEPENDENT_TABLE'
$env:MINDTRACE_PG_HOST = '127.0.0.1'
$env:MINDTRACE_PG_PORT = '55432'
$env:MINDTRACE_PG_DATABASE = 'mindtrace_schema_test'
$env:MINDTRACE_PG_TLS = 'false'
$env:MINDTRACE_PG_APP_USER = 'mindtrace_local_app_test'
$env:MINDTRACE_PG_IDENTITY_USER = 'mindtrace_local_identity_test'
# Securely supply MINDTRACE_PG_TEST_ADMIN_PASSWORD, MINDTRACE_PG_APP_PASSWORD,
# MINDTRACE_PG_IDENTITY_PASSWORD in this process only; never echo them.
pnpm test:postgres:journal
```

额外 fixture 授权只允许在固定本地库中创建 mindtrace_journal_test.dependents；不得因此连接生产或放宽表权限。
管理员负责目标/空表预检、测试表 DDL、仅删除本次随机虚构账户和成功后清理测试 schema；日记操作全部使用实际应用角色。
失败不重跑、不 down、不删除已提交虚构数据或测试表；保留现场等待单独处理授权。
测试完成关闭全部池，外层仍须正常停止本地实例并清除测试密码变量。

本次本地真实测试已验证：

- 完整 CRUD、其他所有者 get/update/delete、直接跨用户查询的 RLS 拒绝。
- 5000 Unicode 码点、亚微秒时间、同日多条、普通编辑保留旧时区/日期、重设时间时更新快照、DST 日期与不一致快照拒绝。
- 持久记录 keyset 多页无覆盖、纳秒排序、跨用户游标拒绝、最小统计投影；完全相同时间键的 ID 边界另用只读 VALUES 探针验证。
- 双连接实际 UPDATE 行锁竞争，通过 pg_blocking_pids 确认等待，最后 revision 从 1 到 3，保留两项更改。
- 复合关联拒绝跨用户引用、删除 A 仅级联 A 的测试关联行，不影响 B，最后五表与测试 schema 清理。

并发阶段已通过 pg_blocking_pids 确认第二个 UPDATE 被第一个事务实际阻塞；释放后结果 revision 为 2/3，最终 revision=3、mood=6、stress=7。没有记录锁等待时长。
尚未验证：EXPLAIN/索引性能、生产托管环境、跨库关联清理、CloudBase Auth 端到端认证、历史数据导入、备份恢复及账号永久删除。
完全相同时间键的 ID 边界仅使用只读 VALUES 探针；没有构造持久表完全同键的记录。DST 仅覆盖纽约开始边界，并非全部时区/结束边界。其他离线字段边界和真实网络故障也不能据此宣称全部完成实测。
