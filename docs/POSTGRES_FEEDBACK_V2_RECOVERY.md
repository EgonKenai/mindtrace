# Feedback V2 半初始化现场保护与恢复准备

本轮只开发工具和离线测试。不连接当前 PostgreSQL、不停止原启动器、不读取现有 DPAPI 文件、不执行任何迁移。不得再次使用 `-Initialize`，不得删除目录后重建。

## 阻塞机制与修复边界

### Windows PowerShell 5.1 状态替换修复

`[IO.File]::Replace($pending,$path,$null)` 的第三参数在 Windows PowerShell 5.1 的字符串绑定中会变成空字符串，导致 `System.ArgumentException`。这不是源/目标路径必然错误，也不代表数据库初始化失败。已用独立临时虚构文件复现，并验证 `[NullString]::Value` 能传递真正的 null 备份路径。

首次创建状态文件仍用同目录 `File.Move`，再次保存使用 `File.Replace` 和显式类型化 null，不先删除目标、不退回直接覆盖。JSON与凭据写入共用 `postgres-v2-files.ps1`，检查绝对普通文件路径、现有父目录、目录/链接/ADS/越界路径；状态写入仅允许受控V2证据目录中的结果或事件文件。随机pending文件使用CreateNew，刷新后再原子提交；失败仅清理本次成功创建的pending，不删除目标或其他证据。目标突然出现或消失时停止，不自动改变创建/替换语义。

一轮恢复流程会多次Save，因此“第一次运行脚本”同样会走Replace分支；catch/finally的再次保存也可能掩盖更早的身份核验错误。修复后仍须按原门禁重新核验，不能假定其余检查已通过。

原失败运行可能保留第一次成功写入的result.json；进程异常终止时也可能留pending。保留这些历史证据，不读取或删除凭据pending，不将部分状态当作停库收据。正常重试使用新的随机证据目录，无需删除任何旧文件。只有完整成功且具备controllerExitConfirmed与stopped确认的收据，才能用于后续只读数据库检查。

原 Native 在进程退出等待之后无超时访问 ReadToEndAsync 的 Result。Windows 原生离线夹具通过 CreateProcess 显式继承标准句柄，验证了“父进程已退出、后代仍持有管道”的情形。新通用执行器分别限制 stdin、进程退出及两个输出流等待；只在任务有界完成后读取 Result。不把合成复现当作现场等待栈或句柄已确认。

pg_ctl start/stop/status 使用独立固定目标执行方式：不重定向 stdout/stderr，不等待后台服务关闭管道，关闭自身 stdin，仅等待 pg_ctl 退出。启动仍为 `-w -t 20`，退出预算30秒、总操作预算35秒。通用工具默认进程120秒、输入5秒、输出每路3秒、总操作130秒；Node 阶段720/730秒。initdb 管道连接15秒、写入5秒、进程120秒、输出每路3秒，共享130秒截止时间。异常子进程另有最多6秒清理预算；不是硬实时或内核故障恢复保证。

启动超时不等于数据库未启动。清理独立核对 PID、目录、二进制、当前Windows用户、监听地址和端口，能证明身份时才正常停库；不能证明就记录未确认，不强杀服务器。普通子进程超时只处理本次创建的子进程，pg_ctl 不执行树形强杀。

授权、凭据prepared、initdb完成、启动派发/观察、就绪观察、bootstrap、Node退出、浏览器派发和停机均用临时文件+原子替换落盘。每次阶段另留独立事件；Node 在迁移开始及登记验证后各写一条独立脱敏事件，不等整个阶段结束。Node事件不包含口令、SCRAM、clusterId、SQL、正文、密文或原始异常。浏览器完整报告仍使用原净化证据。

## 先停止控制器，再正常停库

以下是未来取得执行授权后使用的命令，本轮不运行：

```powershell
powershell.exe -NoProfile -File "D:\Projects\AI-Mood-Journal\scripts\recover-postgres-feedback-v2.ps1" -AuthorizeLocalFeedbackV2 -StopAfterReview
```

入口限定 V2 目录和127.0.0.1:55433，核对 PID文件、16.16工具、实际可执行文件/启动参数、进程所有者和唯一IPv4监听。先枚举保守的启动器/bootstrap/浏览器/pg_ctl候选；命令参数不足、候选多个、Node已派发、身份不明或PID复用都会拒绝。

只有精确证明原启动器是当前用户的 Windows PowerShell `-File <固定V2脚本> -Initialize` 时，才提示输入 `STOP LAUNCHER <实际PID>`。这是仅终止该启动器、不递归强杀其后代的明确授权。打开进程句柄并核对创建时间后执行，确认它已退出，再复查没有任何候选控制器。如果原启动器已经退出或是在无法识别的交互终端中执行，工具不能独立证明归属，会停止并要求人工核验；不以“没搜到脚本名”代替安全证明，没有强制绕过开关。

随后再次核对服务器身份，提示输入 `STOP V2 DATABASE`，仅执行 pg_ctl fast 正常停机。保留全部数据、凭据和历史证据。停机成功必须同时满足无V2 PID文件和无55433监听；记录原控制器已确认退出的收据。不自动运行迁移、浏览器或删除SQL。若残留pg_ctl或Node控制器，先停止并审查，不继续停库。

不带两个操作模式运行此入口，只做进程元数据观察，凭据状态记为not_read，不停库、不连接数据库。观察成功并不代表初始化或验收成功。证据写入新的 `.tmp/postgres-v2-recovery-<run>/`，不覆盖旧结果。

## 后续只读凭据和数据库核验

必须另行授权读取已有DPAPI凭据、临时启停V2和只读数据库连接；本轮未执行。先取得上述成功停机收据，然后运行：

```powershell
powershell.exe -NoProfile -File "D:\Projects\AI-Mood-Journal\scripts\recover-postgres-feedback-v2.ps1" -AuthorizeLocalFeedbackV2 -InspectState -AuthorizeCredentialInspection -StoppedRun <成功停机收据的32位runID>
```

提示输入 `INSPECT V2 ONLY`。入口要求服务器当前已停止、原控制器不存在和有效停机收据；拒绝链接、额外tablespace及宽松凭据ACL。仅为检查允许读取prepared凭据：保持原文件和状态，不生成、不覆盖、不升级ready，不重置密码。ready凭据还要核对现有clusterId；prepared缺少该绑定会明确标注prepared_not_bound，不能声称已有绑定证明。

核验使用固定V2实例的postgres管理库，必要时只读连接固定测试库。每条连接 `BEGIN READ ONLY`，仅查询实例元数据、目标库是否存在、迁移登记/哈希匹配、十表存在性及计数；不读取日记/反馈/认证秘密正文，不建库、不迁移、不补角色、不修改凭据。目标测试库不存在也是有效的只读观察结果，不会自动创建。检查结束正常停库；不确定结果保留全部证据并停止。

## 是否可以恢复

### 仅业务库尚未创建的 Resume

新增到原启动器的互斥模式，不新增另一套初始化脚本。当前已核验的只读收据为 `366b39a80bcf477e856c5fc1aa3c667c`：passed/stopped为true、prepared、目标库不存在、登记与计数为空、身份字段匹配、子进程退出0。此收据没有system identifier绑定，不能声称已经比对过历史system identifier。

下一次取得真实执行授权后，唯一命令：

```powershell
powershell.exe -NoProfile -File "D:\Projects\AI-Mood-Journal\scripts\run-postgres-feedback-v2.ps1" -AuthorizeLocalFeedbackV2 -Resume -InspectionRun "366b39a80bcf477e856c5fc1aa3c667c"
```

提示时输入 `RESUME FEEDBACK V2`，这明确授权本地建库、0001–0004顺序迁移、测试登录与成员关系、模拟Qwen浏览器验收和受控夹具清理/停机。工具不运行initdb（包括其版本命令）、不生成新口令、不改旧数据目录、不修改历史迁移。当前文档及代码准备阶段没有执行该命令。

Resume要求收据字段、路径和实时状态共同通过，使用独占文件锁阻止并行Resume，并拒绝其他启动器/浏览器控制器、已监听端口、残留PID、链接/额外tablespace、错误版本/目录/ACL和非prepared凭据。实时连接固定V2的postgres管理库，验证地址、端口、目录、版本、编码、管理员及SCRAM规则，读取有效system identifier，并在后续数据库连接上持续比对。由于历史凭据尚未绑定，这是经用户确认后的首次受控绑定，不是绕过已有绑定。

建库前还拒绝非默认数据库、自定义角色/Schema及public对象；目标业务库必须仍不存在。随后只创建一次固定数据库、按原依赖运行bootstrap角色和四版原始migration，逐版检查固定文件哈希及登记；四版完成后才创建五个非特权测试登录。只有全部bootstrap验证结束，才将同一组既有DPAPI凭据更新为ready并绑定本次观察到的system identifier。浏览器沿用原权限/RLS、真实双连接阻塞证据、模拟模型、日记/趋势/反馈及清理断言，不连接真实模型或认证服务。

任何提交或登记确认未知均立即停止，不自动重试或执行down。若建库后中断且凭据仍prepared，下一次本Resume会因业务库已存在拒绝，必须先授权只读核验再设计精确后续恢复；不得反复运行Resume、改凭据状态或删除数据库。若ready已成功绑定但E2E失败，也必须先审查本轮归属/计数；非空表不能直接Reuse。阶段证据保留于新的postgres-v2运行目录，最终通过仍要求浏览器成功、精确清理、HTTPS关闭和正常停库全部确认。

### InspectState 分阶段诊断

实例检查的地址查询使用 `host(inet_server_addr())`，不再依赖inet直接转text的表示形式。比较仍只允许127.0.0.1；管理库上下文仅允许postgres，业务库上下文仅允许mindtrace_cn_feedback_test。端口55433、固定目录、160016、UTF8及已有system identifier绑定不放宽。prepared状态不检查未建立的clusterId绑定，不输出systemIdentifierMatch。

实例阶段成功/失败事件保留hostMatch、portMatch、databaseMatch、dataDirectoryMatch、versionMatch、encodingMatch、systemIdentifierChecked，以及实际比较时的systemIdentifierMatch。仅允许布尔值，经原子事件和PowerShell childResult传递；不包含实际地址、路径或标识原值。普通字段先校验，失败即停止，不继续查询system identifier。本轮仅离线验证，不表示现场具体失败字段已经确定。

只读Node工具对module_load、payload_validation、connection_open、readonly_transaction_start、instance_identity、target_database_check、migration_registry_check、table_count_check、connection_close记录start/success/failed，逐条原子写入inspect-NNNN.json。记录保留固定错误类别、白名单SQLSTATE、最后成功阶段、首次失败阶段、退出码及身份检查布尔结果；后续关闭连接失败不会覆盖原始失败。开始加载pg和只读模块也在诊断范围内。

PowerShell通过OnResult在抛出失败之前保存childResult，包括实际数值exitCode、独立processFailure和经白名单过滤的Node分类；最终errorCategory优先保留Node具体错误。stdout只在内存解析，stderr和原始输出不写入证据。超时/通信错误与数据库认证、连接、SQL和身份不匹配分开；没有可靠SQLSTATE时不猜测数据库损坏。载荷无法解析或证据路径无法建立时，可能只有父进程的通信失败结果，不承诺Node事件文件一定存在。

本次仅用模拟数据库与合成子进程验证上述诊断；再次InspectState仍需显式授权，继续绑定成功停机收据1d4431dfd1344af495c5be1d366067e6。诊断增强不代表半初始化数据库已恢复或迁移已通过，不改变任何目标检查及只读限制。

原则上可保留并恢复现有集群，不必重新初始化。先确认原控制器已停止、只读核验实际建库/迁移状态，以及原始prepared凭据可安全使用。再设计单独授权的精确续跑阶段。当前入口只停止和核验，**没有自动续跑迁移或E2E的能力**。凭据丢失/解密失败、未知数据库内容、迁移部分提交或异常角色均要求独立人工评审，禁止重试初始化、自动覆盖、清空或猜测密码。

## 离线验证范围

### Chromium 阻断及验收证据

浏览器启动仍使用原有Playwright Chrome channel，不自动切换浏览器、不自动下载或重试；设置显式30秒启动超时。`china-browser-diagnostics.cjs`通过注入启动对象进行离线测试，记录固定的可执行文件缺失、权限不足、超时、进程退出、运行依赖缺失、临时profile目录失败及其他异常分类。原始message仅在内存匹配，不写日志；exitCode仅在异常实际提供数值或存在固定进程退出标记时记录，否则为null，不伪造退出码。

V2从受控证据目录生成父run ID，传递到浏览器父/子进程及最终报告。NodePhase先解析并原子保存每个mode的实际退出码、阶段、浏览器路径、父run匹配及净化摘要，然后再抛非零退出错误；失败不再留下旧bootstrap阶段作为test阶段。最终验收也强制浏览器报告parentRun匹配本轮。历史报告没有此绑定，不能事后伪造关联。

报告failureKind区分browser_start_failed、database_assertion_failed、e2e_case_failed、cleanup_failed及environment_failed。关闭浏览器、HTTPS和数据库连接的失败另外记录在cleanupFailures，不覆盖首个业务失败。PostgreSQL停机仍独立记录在V2 result.stopped；浏览器JSON不能代替数据库停机证明。原日记/趋势/反馈断言不变。

历史chromium_start UNCLASSIFIED的底层原因依然未知，离线分类测试不证明本机Chrome安装及实际启动能力。下一步先只读检查本机Chrome channel可执行文件、临时目录可访问性及Playwright版本；不要自动安装、提权或改系统配置。再经单独授权用InspectState检查四版登记、十表计数、ready和cluster绑定。此时旧prepared且业务库不存在的收据不能再授权Resume；成功bootstrap后的E2E恢复只能在ready、版本与空表预检通过后使用原`-Reuse`，不重新初始化或重复迁移。真实浏览器启动及完整验收本轮均未执行。

原生合成父子进程验证有界EOF等待和无管道模式；虚构子进程验证退出和stdin超时；未完成Task模拟命名管道写入阻塞；模拟数据库验证只读SQL及固定目标；合成身份验证旧目标、权限来源或端口不符时拒绝。既有 DPAPI/ACL、初始化中断、重复初始化、迁移哈希和最终清理/停机验收断言保留。未操作当前现场，CIM身份检查、实际停止、prepared凭据解密和真实数据库核验仍需另行授权实测。
