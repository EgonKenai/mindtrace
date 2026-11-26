# 独立便携 PostgreSQL Feedback V2 测试集群

## 结论与当前交付

首次启动阻塞的修复及当前半初始化集群的操作边界，见 [Feedback V2 恢复准备](POSTGRES_FEEDBACK_V2_RECOVERY.md)。已有现场禁止重跑本文的 Initialize 命令；必须先安全停止控制器、正常停库并只读核验。恢复工具不会自动续跑迁移。

旧库31条候选记录和48条未知记录原样保留。本轮没有初始化、创建、启动或删除任何集群/数据库/角色，没有执行迁移或浏览器测试。

已实现独立执行入口 `scripts/run-postgres-feedback-v2.ps1`、CurrentUser DPAPI 凭据保护、原消费者的固定 profile 适配及离线测试。初始化、迁移、真实数据库行为和浏览器 E2E 本轮均未执行，不能将离线测试视为真实验收通过。原 `plan-postgres-feedback-cluster.ps1 -PlanOnly` 继续仅输出计划，`executable=false` 不会启动执行入口。

## 严格隔离

| 项目     | 原集群（只保留，不操作）               | 新集群（计划）                                 |
| -------- | -------------------------------------- | ---------------------------------------------- |
| 数据目录 | D:/MindTraceLocal/postgres16-test/data | D:/MindTraceLocal/postgres16-feedback-v2/data  |
| 地址     | 127.0.0.1:55432                        | 127.0.0.1:55433                                |
| 数据库   | mindtrace_schema_test                  | mindtrace_cn_feedback_test                     |
| 登录     | postgres + mindtrace*local*\*\_test    | 独立 postgres + mindtrace*cn_feedback*\*\_test |
| 凭据     | 不读取、不复用、不重置                 | 首次进程内生成，CurrentUser DPAPI 保护         |
| 二进制   | 已核验16.16                            | 只读复用原 pgsql/bin，不重复下载               |

历史迁移必须使用的 mindtrace_owner、mindtrace_app、mindtrace_identity、mindtrace_auth_executor/gateway/worker、mindtrace_feedback_owner 为集群级角色。同名角色在两个独立集群中是不同对象，绝不互授成员关系或连接旧集群。新五个测试登录仅分别加入原有五类最小权限组，PUBLIC 基线不加入组；所有登录均不得拥有业务对象或有 SUPERUSER/BYPASSRLS（独立 postgres 初始化管理员除外）。

不允许 host、URL、端口、目录或用户名来自浏览器/请求参数。启动器只使用固定 feedback-v2，经清理后的受控子进程环境传给工具。实际 SQL 核验 inet_server_addr/port、current_database、data_directory、server_version_num、UTF8、cluster system identifier 和角色；仅选中 profile 不代表目标已可信。初次建库前允许连接同一 V2 实例的 postgres 管理库，不能将观察到的库名伪装为测试库。V2 浏览器网络策略只允许 127.0.0.1 的 9443 和 55433，拒绝旧库端口 55432。缺少完整 V2 标识或混用目标一律停止，不回退旧 profile。

## 空集群安装依赖

1. 空目录 initdb，UTF8、SCRAM，绝不 trust；只监听 loopback，端口占用/目录已有集群即停止。禁止注册服务或修改 PATH。
2. 新建独立数据库，运行现有 db/postgres/bootstrap/roles.sql。它创建三类 NOLOGIN 角色，并仅对当前新库授予 owner CREATE。
3. 原样执行0001（migration_sha256）、0002（migration_sha256 + core_sha256）、0003、0004，逐次检查登记哈希。每版最多一次，提交未知停止，不自动重试/重建/下迁移。
4. 必须先完成0003，再创建 gateway/worker 测试登录及成员关系：0002/0003 对认证角色存在成员关系时会拒绝。0004 要求本集群反馈 owner 尚不存在；新集群满足，旧集群绝不再次执行。
5. 创建五个独立非特权登录，验证登录及精确成员关系，十表为空后运行原目录/权限、日记/趋势/反馈及真实双连接测试。

0001–0004 up 未绑定旧库名/目录/端口，适用于新的独立数据库；down 中存在旧目标硬编码，因此新 profile 不提供 down 或自动回滚重置。任何需要新环境回滚的后续需求必须另行设计，不替换历史 SQL 的目标字符串。

## 凭据与可重复使用

六个登录分别用 CSPRNG 生成独立256-bit、可打印ASCII口令，只在受控进程内使用，不写命令参数、源码、普通日志或配置。原生 initdb 的 `--pwfile` 用文件读取，不假设 `--pwfile=-` 支持 stdin：使用仅当前 SID 可访问的一次性 Windows 命名管道，参数仅包含随机管道路径，口令仅通过管道传递。离线测试已实际验证 Windows 原生 CRT `fopen` 读取同类管道；尚未执行真实 initdb，首次初始化仍需实测该二进制的完整调用路径。依据：[PostgreSQL initdb 文档](https://www.postgresql.org/docs/16/app-initdb.html)及[官方源码](https://github.com/postgres/postgres/blob/REL_16_STABLE/src/bin/initdb/initdb.c)。

SQL 登录创建若需要 SCRAM verifier，它同样属于凭据：只能在内存构造，禁用语句/参数/异常正文日志，不能打印。现有一次性测试口令初始化脚本不能对新集群直接调用或复用其固定角色/授权逻辑。

初始化前在新集群专属 `secrets/credentials.dpapi` 原子写入 prepared 状态的 CurrentUser DPAPI 密文；全部迁移与登录创建完成后，绑定实际 cluster system identifier 并更新为 ready。文件和父目录仅当前 Windows SID 可访问，保留现有所有者、拒绝链接和宽松 ACL，不要求提权变更所有者。恢复运行验证密文、SID、profile、目标和集群标识后在进程内解密，不再六次手输；账号失配、解密或 ACL 失败即停止，绝不覆盖或重新生成。

PowerShell→Node 的六口令数据包通过匿名 stdin 管道；浏览器子进程仅继承本轮 V2 口令及固定配置，结束后删除敏感进程环境变量。DPAPI 字节缓冲区用后清空；托管字符串不能保证逐字节擦除，因此不承诺内存绝对清零。普通证据不记录口令、其哈希、长度、SCRAM verifier、密钥、Token 或 SQL 参数。新库启动关闭 SQL/错误语句及参数正文日志；该设置绝不写入旧库。

凭据文件丢失、Windows 用户变化、DPAPI 失败或 prepared 初始化中断时：保留整个新目录和脱敏证据，停止复用；由用户另行授权只读状态核验及恢复方案。不自动重置密码、不复制旧凭据、不覆盖残留目录、不删除后重建。本入口没有凭据恢复或强制重置模式。

复用模式与初始化模式必须明确分开。新目录存在时不能重新initdb；复用只接受已登记四版、目标和角色匹配、十表为空的已知新集群。失败保留证据和虚构数据，不自动清空；未知数据或提交不确定必须人工审查。

## 所需工具适配

- scripts/run-postgres-feedback-v2.ps1：独立初始化/复用编排；原 run-postgres-session-local.ps1 及其默认旧目标保持不变，不依赖旧角色来源清单或旧回滚run。
- scripts/postgres-auth-login-check.mjs：从受控 profile 获取新登录/库/端口/目录，仍逐个真实验证最小权限。
- scripts/postgres-feedback-migration.cjs：复用哈希验证与证据格式，但空集群顺序安装需要独立状态机，不能直接调用旧的“已有三版后apply0004”入口。
- scripts/china-browser-database.cjs：将固定目标和登录名改为可信 profile，保留全部空表、角色、RLS和所有者断言。
- scripts/run-china-browser.cjs / china-browser-network.cjs：同进程运行时继续复用；反馈v2测试进程只允许9443及55433，不能把新旧端口一并无条件开放。
- 原单独psql/schema工具带有旧目标断言，保持原样，不在新目标运行；本次反馈浏览器/Node行为测试可复用，不替换历史SQL。

上述登录验证器、浏览器数据库配置、网络策略及反馈权限测试已接入 profile；默认不传 V2 profile 仍走原受保护测试路径。只替换迁移文件中原有的 psql 哈希变量，绝不替换历史 SQL 中的目标或放宽断言。反馈测试使用当前 profile 的基线登录核对函数权限，而不是旧登录名。

## 资源与验收顺序

此前规划的磁盘/端口观察不代表执行时状态。启动器会重新核验工具版本16.16、D盘余量、新目录及55433占用，发现任何冲突即停止。只读复用原 pgsql/bin，不访问原 data，不控制原实例。

容量是保守规划而非实测新集群：数据/初始WAL/日志建议预留1–2GiB，独立Next构建和临时浏览器产物另留1–3GiB。预检要求D盘至少4GiB余量；复用现有浏览器和PG二进制，不重复下载。数据库仅测试期间运行，池大小沿用受限配置；与旧集群不同时运行。下一阶段进程TEMP/TMP可绑定D盘专用测试目录，不修改全局设置。

验收按“初始化→真实目标校验→新库/角色→四版迁移→六登录→目录权限→原日记/趋势→反馈Repository/双连接锁等待/模拟Qwen浏览器→明确本轮夹具清理→HTTPS关闭与pg_ctl fast停机”运行。必须复用原断言及 pg_blocking_pids 阻塞证据，不把顺序执行视为并发。清理先核对本次进程中记录的账户/挑战/桶精确归属，最终十表计数必须为0；失败不自动清除记录。后续恢复时非空表即停止，不能仅按时间或名称清理。

脱敏结果：`.tmp/postgres-v2-<run>/result.json`，包含阶段、子进程退出码、六登录状态、浏览器证据路径及最终清理/停机状态。原浏览器和反馈数据库 JSON 独立保留。只有浏览器完整运行、无真实 CloudBase 调用、retries=0、清理成功、HTTPS关闭及PG停机全部确认，最终 passed 才为 true。Node 超时尝试终止其自有子进程树；数据库始终单独 pg_ctl fast 停止。进程被系统强杀/断电的恢复、真实 PG 停机失败以及实际浏览器故障尚未实测，不保证此类情形自动恢复。

## 初始化与验收命令（需要下一次执行授权）

```powershell
powershell.exe -NoProfile -File "D:\Projects\AI-Mood-Journal\scripts\run-postgres-feedback-v2.ps1" -AuthorizeLocalFeedbackV2 -Initialize
```

使用普通 Windows PowerShell 5.1，无需管理员权限；提示时准确输入 `INIT FEEDBACK V2`。不输入、显示或重置旧账号口令，不更改全局 PATH/服务/证书。命令已完成语法和离线机制检查，尚未实际初始化或执行真实 E2E。需要本机既有 Node/pnpm 依赖、Chrome/Playwright 及本地测试证书工具可用。

成功完成后再次运行只将 `-Initialize` 改为 `-Reuse`，提示输入 `REUSE FEEDBACK V2`。复用不创建角色、不执行迁移、不生成新口令；要求原ready凭据、相同集群标识、四版登记一致和十表为空。初始化失败不能直接切换复用或重复初始化；先审查结果中的阶段和提交不确定标识。没有自动 down 或重试。

下一次授权须明确包括：新目录/端口/数据库、初始化、角色及权限建立、新库四版迁移、本地HTTPS/浏览器和本轮夹具清理/停机。旧集群不在任何执行范围内。不购买资源、不联网CloudBase或真实Qwen。
