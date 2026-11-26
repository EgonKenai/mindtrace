# 阶段 2B-2A：PostgreSQL 连接池基础设施

## 范围与验证状态

独立新增 server-only 的连接池、事务、配置、时间转换和安全错误处理；没有接入现有 API、认证、Firestore repository、CloudBase 或 Qwen。
没有新增数据库表、迁移或真实用户数据，因此现有导出/账号删除覆盖范围不变。
驱动为官方 node-postgres `pg@8.23.1`，开发类型为 `@types/pg@8.23.1`；不使用 ORM、原生扩展或额外驱动。
安装时保留原有无关依赖版本，旧依赖所需的 pg 版本也保留在锁文件中。

此前 PostgreSQL 16.16 Schema 与 psql 双连接测试已通过，但不替代本阶段的 Node.js 驱动测试。
本阶段仅执行离线单元测试；下述真实连接池入口已经编写，但**尚未运行**。没有启动或连接数据库。

## 模块

- `config.ts`：严格解析显式服务端配置；不读取 `.env`、密码文件或配置回退值。
- `connection.ts`：惰性创建连接的 pg Pool；独立应用/身份角色池、类型解析器、空闲连接错误处理和幂等关闭。
- `transaction.ts`：每笔事务借出一个客户端，绑定事务级用户上下文，提交/回滚后归还；异常不确定时淘汰。
- `time.ts`：精确时间列与显式 UTC timestamptz 文本转换。
- `errors.ts`：固定分类与白名单日志，不携带原始错误、cause、SQL、参数、连接地址或用户标识。

## 配置与角色

这些配置仅供将来经审查的服务端 composition root 使用，当前运行路径不会读取它们。
不要使用浏览器请求体、URL 参数或公开 API 来填充配置。

| 配置                                                            | 用途                                                  |
| --------------------------------------------------------------- | ----------------------------------------------------- |
| `MINDTRACE_PG_HOST`                                             | 数据库主机，必须明确设置                              |
| `MINDTRACE_PG_PORT`                                             | 端口，无默认回退                                      |
| `MINDTRACE_PG_DATABASE`                                         | 数据库名，无默认回退                                  |
| `MINDTRACE_PG_TLS`                                              | 明确 `true` 或 `false`；非回环主机强制 TLS 并验证证书 |
| `MINDTRACE_PG_APP_USER` / `MINDTRACE_PG_APP_PASSWORD`           | 只继承 mindtrace_app 的独立登录                       |
| `MINDTRACE_PG_IDENTITY_USER` / `MINDTRACE_PG_IDENTITY_PASSWORD` | 只继承 mindtrace_identity 的可信服务端身份登录        |

不支持任意连接 URI，不设置 `rejectUnauthorized=false`，不修改系统 PG 环境变量。
驱动显式设置连接信息、UTF8、TLS、UTC、search_path、应用名及超时，避免使用 pg 的隐式目标配置。
远端自签证书/私有 CA 支持、托管数据库证书和生产连接数预算需另行评审；本阶段不默认关闭证书校验解决连接问题。

默认每池最大 4 个连接、连接等待 5 秒、语句/锁等待 5 秒、驱动读取 6 秒、整个事务 15 秒、空闲连接 10 秒。
显式配置对象支持有界调整；这里没有全局连接池单例、导入时连接或生产后端选择器。

每笔事务在 BEGIN 后检查真实登录属性和组成员：禁止超级用户、BYPASSRLS、建库、建角色、复制权限、表所有者、owner/另一业务角色成员。
不自动执行 SET ROLE，不借管理员身份来模拟普通应用。
身份池只用于已验证外部身份的服务端流程，不接受普通用户 scope；普通用户事务工厂拒绝身份池，反之亦然。

## 事务生命周期

1. 验证由可信服务器提供的 UserScope；schema 解析不是身份认证。
2. 从指定池借出一个客户端，在同一客户端上 BEGIN 并校验角色。
3. 普通事务参数化调用 `mindtrace.set_local_user($1)`；身份事务不绑定普通用户上下文。
4. repository 只得到 query facade，不得到原始客户端/release；语句串行且必须 await，不允许逃逸到事务之后执行。
5. 成功 COMMIT；失败尽可能 ROLLBACK；finally 归还，且只释放一次。

不使用会话级 SET 保存用户身份。数据库函数的 transaction ID 指纹继续防止旧事务上下文被复用。
SQL 必须是可信 repository 代码、值必须参数化；正则拒绝生命周期语句仅是防误用措施，不是 SQL 沙箱或认证边界。
驱动使用 extended protocol 拒绝一条请求内的多条 SQL；未来 repository 仍必须显式带 app_user_id 条件。
本阶段不实现业务 repository、同意准入、自动重试、客户端 expectedRevision 或历史迁移。

取消/整笔事务超时会销毁借出的连接，而不是把 Promise 超时当作远端查询已经取消。
连接尚未借到时，取消立即结束调用；将来迟到的连接会被销毁，不能流入其他用户事务。
查询超时、连接错误、回滚失败或协议状态不确定同样淘汰；约束失败在确认回滚成功后可以复用。
COMMIT 已发出而结果未知时，返回 `outcome_unknown`，不自动重放；调用方未来必须核验业务结果。
取消不能终止任意 JavaScript 回调计算，但失效 facade 会拒绝后续查询，未完成查询不得排队提交。
关闭池阻止新借用，等待驱动回收连接；业务应先停止接收请求，再等待事务结束并 close。

## 时间精度

权威时间仍为 `(seconds bigint, nanoseconds integer)`，通过 PreciseInstant schema 验证。
bigint 保持字符串传输，仅在验证安全范围后转为领域 number；不通过 Date 排序或构造游标。
连接局部解析器让 bigint、numeric、date、timestamp/timestamptz 保持文本，不修改 pg 全局解析器。
生成的 timestamptz(6) 是 SQL 已有的微秒投影，不能从它恢复旧记录的亚微秒部分。

`instantToColumns` / `instantFromColumns` 无损保留所有纳秒。
`instantToTimestamp` 只允许纳秒能被 1000 整除的时间，拒绝静默截断；`instantFromTimestamp` 只接收有效 UTC 文本，保留六位小数，拒绝 Date、非法日期和超过六位的小数。
date/localDate 必须保持 YYYY-MM-DD 字符串，不能由服务器时区转换；本阶段不改变契约、SQL 或日期快照。
评分/numeric 到领域 number 的逐字段映射属于后续 repository 适配器，本阶段不隐式转换。

## 离线测试

```powershell
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test:unit
git diff --check
```

新增测试模拟驱动，不发起网络请求。覆盖配置、角色边界、借还、回滚、迟到连接、取消、超时、未知提交、关闭、日志脱敏、协议设置和时间边界。

## 真实连接池测试：仅准备，等待单独授权

入口：`pnpm test:postgres:pool`，独立 Vitest 配置，retries=0，不进入默认 unit、Firebase integration、E2E 或 CI。
没有授权/目标不符时，在构造连接池之前报固定错误；不以 skip 冒充验证。
脚本不启动数据库、不执行 migration、不创建/修改角色、不读取 pgpass、不自动回滚或重跑。

执行前必须：

1. 单独授权启动既有 PostgreSQL 16.16，仅监听 `127.0.0.1:55432`，不存在隧道/代理指向云端。
2. 目标固定为 `mindtrace_schema_test`；现有 0001 migration 哈希一致，五张业务表为空。
3. 沿用已建立的两个非特权 LOGIN，确认密码正确、仅继承对应组、没有额外危险授权。测试不重置密码。
4. 由用户在自己的 PowerShell 安全输入管理员及两个测试登录密码，只提供给该进程环境；不要放到命令行、源码、聊天或 `.env.local`。
5. 设置下列非敏感参数，并安全提供三项密码变量后执行；本阶段不执行这些命令。

```powershell
$env:MINDTRACE_PG_TEST_AUTHORIZATION = 'LOCAL_ONLY'
$env:MINDTRACE_PG_HOST = '127.0.0.1'
$env:MINDTRACE_PG_PORT = '55432'
$env:MINDTRACE_PG_DATABASE = 'mindtrace_schema_test'
$env:MINDTRACE_PG_TLS = 'false'
$env:MINDTRACE_PG_APP_USER = 'mindtrace_local_app_test'
$env:MINDTRACE_PG_IDENTITY_USER = 'mindtrace_local_identity_test'
# Securely supply MINDTRACE_PG_TEST_ADMIN_PASSWORD, MINDTRACE_PG_APP_PASSWORD,
# and MINDTRACE_PG_IDENTITY_PASSWORD in this local process only. Never echo them.
pnpm test:postgres:pool
```

预检由独立管理员连接核对固定目标、版本、编码、迁移校验和与空表。
业务操作使用实际应用/身份登录，创建两个随机虚构账户，不导入用户记录。
准备验证：max=1 真实 backend 复用与上下文清空、跨用户隔离、回滚不留更改、语句超时/取消后的恢复、max=2 并行借用不同 backend、幂等关闭与成功清理。
管理员只用于预检和成功后删除本次两个随机账户，不能进入普通业务事务。
失败保留已提交虚构账户，不重跑、不删除证据、不 down；管理员凭据不供业务角色使用。
最后关闭全部池；需由外层流程正常停止本地实例并清除当前终端中的测试密码变量。

尚未真实验证：上述驱动池测试全部项目、网络中断/回滚失败的真实故障注入、排队取消压力、锁竞争恢复、TLS、生产连接数和关闭耗时。
这些不能用之前 psql 并发成功或本轮离线测试替代。账号迁移、备份恢复、永久删除和 CloudBase Auth 仍未实现。

参考：[pg Pool](https://node-postgres.com/apis/pool)、[单客户端事务](https://node-postgres.com/features/transactions)、[驱动参数](https://node-postgres.com/apis/client)。
