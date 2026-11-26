# 阶段 2B-1.7：本地并发与连接复用测试

## 已有证据与本轮状态

已核对 `.tmp/postgres-schema-result.json`：五次 psql 调用退出码均为 0、SchemaSuitePassed=true、Stopped=true、最终 pg_ctl status=3。
执行证据包含 SCHEMA_TESTS_PASSED，之后执行开发 down 并 COMMIT；结合结果记录，可确认上一轮真实 Schema 用例和回滚完成。
既有用例覆盖五表/RLS 元数据、唯一约束、字段边界、日期/纳秒、修订、同日多条、所有者隔离、同一物理连接跨事务与级联清理。
这不证明双连接锁竞争或真实驱动连接池。此前 GUC 最小实测通过，也不能单独替代 RLS 测试。

本轮只新增测试工具、离线源码检查和本文档。没有启动数据库、执行迁移、创建登录角色或读取密码文件内容。
脚本尚未真实执行，静态检查不是其运行正确性的证明。

## 文件与工作方式

`scripts/test-postgres-concurrency.ps1` 使用 .NET Process 启动现有 psql，不安装数据库驱动。
脚本不启动/停止数据库，也不安装或回滚 migration；只对已经准备好的本地专用实例运行。
默认无授权时立即拒绝，连接固定为 127.0.0.1:55432/mindtrace_schema_test，无任意数据库 URL 参数。
要求现有 schema version=1 且迁移文件哈希一致，五张业务表必须为空。不是空库或角色不合适就停止，不删除已有数据。
因为上一轮已经回滚，下一次需要另行授权先重新应用现有 up migration；本工具不会擅自应用它。

## 下次真实测试前置条件（需另行授权）

1. 用户手动启动既有 D 盘实例，仅监听固定回环端口；确认没有隧道、代理或生产目标。
2. 应用现有角色引导与 up migration，保留迁移校验记录，不运行会自动 down 的现有完整入口后再直接接并发测试。
3. 在独立测试集群中单独准备两个真实本地 LOGIN：`mindtrace_local_app_test` 和 `mindtrace_local_identity_test`。
   分别只继承 mindtrace_app / mindtrace_identity；无超级用户、BYPASSRLS、CREATEDB、CREATEROLE 或复制权限，不拥有业务表。
   普通应用登录不得属于 owner/identity，身份登录不得属于 owner/app；不得复用生产账号。
4. 密码由用户通过 psql 的交互式 `\password` 设置，不放在 CREATE ROLE 字面量、命令行或聊天。
   准备 `D:\MindTraceLocal\postgres16-test\private\pgpass.conf`，三条精确目标分别对应上述两个登录及本地 postgres 管理员。
   文件内容仅由用户维护，限定当前用户（以及必要 SYSTEM/管理员）可读，禁止 Everyone/Users/Authenticated Users 读取。
   本轮没有授权创建这些角色或配置该文件。若不愿使用受保护密码文件，需要另行设计交互式多进程认证方案，不能改 trust 或借管理员冒充应用登录。
5. 在原生 PowerShell 中执行，不改变全局 PATH。测试后无论结果如何，由外层管理流程正常停止数据库。

```powershell
# 本轮不执行；前置条件获单独授权且完成后才运行。
powershell -NoProfile -File scripts/test-postgres-concurrency.ps1 -AuthorizeLocalDatabase
```

子进程只通过 PGPASSFILE 引用文件，不把密码传入参数；清除继承的 PG 配置后写入固定文件路径和连接超时。
只修改子进程环境，不修改系统环境。psql -X 禁止 psqlrc，-w 禁止意外密码等待，ON_ERROR_STOP=1，VERBOSITY=sqlstate。

## 实际测试设计

- 无上下文时默认不可见；用户 B 无法看、更新、删除 A 的数据，也不能插入另一所有者账户。
- 现有 migration 明确允许读自己的身份映射。测试对此作正向断言，同时检查跨用户隐藏及 INSERT/改绑权限拒绝；不宣称身份表完全不可读。
- 应用使用真实非特权 LOGIN，不用超级用户连接上的 SET ROLE 代替。验证不能切为 owner/identity，row_security=off 不能绕过 RLS。
- 重复使用同一个 psql backend，从 A 的 COMMIT 到 B 的 ROLLBACK，再到无上下文读取，验证切换、清空与旧会话级 GUC 指纹失效。
- 日记竞争：两个物理连接更新同一条 A 的日记，管理员监测 pg_blocking_pids 确认真实行锁等待，A 提交后 B 继续；最终 revision=3 且 mood/stress 两项更新都保留。
- 身份竞争：两个独立身份连接分别在事务中创建候选账户、插入相同完整身份键。确认实际唯一索引等待后提交 A；B 必须以 23505/psql exit=3 结束并整笔回滚，失败候选账户不存在。
- 仅完整成功后由管理员删除本次随机标记的虚构账户，检查五表清理；没有后台业务任务或自动重试。

本工具不是 Node.js 数据库驱动连接池。RealDriverPoolTested 永远为 false；真实池的归还、超时、连接丢弃和并行借用，留待驱动/adapter 阶段。
本轮也未新增不同用户独立行的性能/不阻塞对照、死锁恢复或生产认证撤销测试，不应据此声称所有并发场景已覆盖。

## 超时、证据与失败处理

连接超时 5 秒、数据库 statement_timeout 12 秒、lock_timeout 10 秒、单响应 15 秒，锁观察窗口 5 秒。
锁判断依靠真实阻塞 PID；25ms 轮询只是观察节奏，不把固定 sleep 当作竞争证据。发送语句前检查 180 秒套件预算。
超时或断言失败即停止，不重新运行或调整 migration；关闭/终止仅由本工具创建的客户端进程，使未提交事务断开回滚。
已提交虚构行保留用于排障，不在失败时删库、down 或清理账户。若客户端清理不确定，结果明确为 CLIENT_CLEANUP_UNCONFIRMED。

每次生成独立 `.tmp/postgres-concurrency-<随机标记>/events.jsonl` 和 `result.json`，不覆盖旧证据。
日志仅记录固定阶段/断言标记、退出码和白名单 SQLSTATE，不记录密码、passfile 内容、SQL 请求正文或原始 stderr。
result.Passed=true 仅表示届时工具实际跑完所列用例，不代表真实驱动池、生产环境或备份恢复通过。
所有运行路径和 SQL 均待下一轮真实执行验证；本次只能报告 PowerShell 语法、离线静态检查及单元测试结果。
