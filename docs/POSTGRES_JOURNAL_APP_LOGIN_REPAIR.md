# 本地日记 E2E：app 登录失败与受保护修复

## 本轮只读结论

实际证据路径是项目内 `.tmp/postgres-auth-launch-557b1a3ed8ad4b1d81e715a47c3693da`，
不是项目旁的 `AI-Mood-Journal.tmp`。

`lifecycle.json`：Started=true、TestsExecuted=0、TestExitCode=null、LoginExitCode=1、
Stopped=true。`login-verification.json`：postgres passed，app failed/28P01，其余四个
非特权登录 not_attempted。匹配的 PostgreSQL 日志仅有一条 app 密码认证失败，无其他
ERROR/FATAL/PANIC，并记录正常停机。相邻无数据库浏览器 probe 记录 passed/closed。

因此当前已观察到的阻断在密码认证预检，不是日记用例失败。不能据此声称其他四个
密码正确、九表当前为空、迁移登记/实际角色权限正确或完整日记 E2E 已通过。
登录验证器只有只读角色/目标/HBA 查询，本轮没有执行日记或认证夹具写入。

## 密码映射核对

两个启动器均复用 `Get-MindTraceAuthPasswordRoles` 的有序映射，Node 登录验证器按
变量名读取，不按用户输入的未命名数组猜测密码位置：

| 提示顺序 | 登录                              | 进程变量                           |
| -------- | --------------------------------- | ---------------------------------- |
| 1        | postgres                          | MINDTRACE_PG_TEST_ADMIN_PASSWORD   |
| 2        | mindtrace_local_app_test          | MINDTRACE_PG_APP_PASSWORD          |
| 3        | mindtrace_local_identity_test     | MINDTRACE_PG_IDENTITY_PASSWORD     |
| 4        | mindtrace_local_auth_gateway_test | MINDTRACE_PG_AUTH_GATEWAY_PASSWORD |
| 5        | mindtrace_local_auth_worker_test  | MINDTRACE_PG_AUTH_WORKER_PASSWORD  |
| 6        | mindtrace_local_public_test       | MINDTRACE_PG_PUBLIC_PASSWORD       |

未发现映射、提示顺序或目标错位。28P01 证明本次提供的认证未被接受，不证明能从日志
恢复正确口令；不读取密码文件、旧进程环境或历史明文来寻找密码。

## 唯一交互入口

### 确认提示离线自检（先执行）

最新确认失败的原因是旧脚本只接受完整短语 `RESET mindtrace_local_app_test`，
而输入 `RESET` 会抛出 `System.Management.Automation.RuntimeException`，
错误标识为 `LOCAL_APP_REPAIR_DECLINED`；启动器未将其列入安全错误分类，
因此显示为 `LOCAL_TOOL_EXCEPTION`。历史证据没有保存输入或异常类型，
上述具体分支由用户报告的输入和离线复现确认，而非恢复历史输入。

现在统一要求准确输入 `RESET`，并在提示前明确唯一目标角色。
错误或空输入记为 `LOCAL_APP_REPAIR_DECLINED`，取消记为
`LOCAL_APP_REPAIR_CANCELLED`；其他异常不被确认函数吞掉。

```powershell
powershell.exe -NoProfile -File "D:\Projects\AI-Mood-Journal\scripts\postgres-session-app-repair.ps1" -TestConfirmationOnly
```

该入口只测试同一个确认函数，不读取密码、创建证据目录、启动服务或连接数据库。
输入 `RESET` 后应显示 `APP_REPAIR_CONFIRMATION_PASSED_NO_DATABASE`。
必须先在自己的终端通过此交互检查，再使用下方已有完整入口；本次未执行真实修复或 E2E。

本轮只开发与离线测试，未启动 PostgreSQL、未改动任何真实密码。下一次本地真实执行
由用户在自己打开的普通 PowerShell 中运行：

```powershell
powershell.exe -NoProfile -File "D:\Projects\AI-Mood-Journal\scripts\run-postgres-session-local.ps1" -AuthorizeLocalDatabase -ChinaBrowser -RepairFailedAppPassword
```

不要将密码发送到聊天，也不要写入命令行、脚本或普通日志。仍需本人输入六个当前
口令；先运行无数据库 HTTPS probe，然后启动固定本地实例并诊断登录。
没有修复开关时，默认仍是失败即停，不提供密码修改。

## 修复开关的限制与顺序

1. 固定 D 盘 PostgreSQL 16.16 数据目录、127.0.0.1:55432/mindtrace_schema_test。
   所有原有路径、端口、迁移文件哈希、历史测试角色来源保护不变。
2. 初始登录诊断按原顺序进行。管理员/app 任一失败先停；剩余四个账号仅在 28P01 时
   继续诊断下一账号，以便集中报告，不重试、不重置它们。
3. 只有本次新报告严格符合管理员 passed、app failed/28P01、其他四个未尝试，才提供
   修复。不是仅凭历史结果允许修改，也不能通过参数选择任意角色。
4. 必须本人明确输入 `RESET`；其他输入立即停止，唯一修改目标仍固定为 app 测试角色。
5. psql 使用显式固定本地参数、-X、-w、ON_ERROR_STOP、SQLSTATE 简洁错误输出。
   同一事务内先验证真实实例/管理员、三项迁移登记、九表为空、app 非特权及精确
   mindtrace_app 成员关系、无异常所有权/跨库依赖、SCRAM HBA 和测试互斥锁。
   不符合条件便停止，不删除数据、改角色或修 migration。
6. 只有上述检查通过才执行固定 `\password mindtrace_local_app_test`。新口令在原终端
   隐藏输入两次；PowerShell 不构造密码 SQL、不传明文参数、不写密码文件。
   然后还需隐藏重输一次新 app 口令，仅供本进程中的 Node 驱动立即验证。
7. app 验证失败立即停，不恢复旧密码、不再次重置或猜测。psql 成功修改后，如果第三次
   输入有误，数据库密码仍是 psql 刚设置的值；不会自动恢复。
8. app 验证通过后，重新检查全部六个账号；对其余四个的 28P01 集中报告，不自动修改。
   任意未通过都不能运行浏览器测试。全部通过后只运行一次既有完整浏览器流程。
9. 原有日记断言、Cookie/CSRF、RLS、清理和失败保留现场的规则不变。
10. finally 正常停止其启动的本地 PostgreSQL，核对 PID/端口，移除本次进程中的
    密码与临时 PG 环境变量；不修改 Windows 用户级/系统级环境变量。

建议使用不复用生产凭据的非空强测试口令，跨 Windows 原生终端/Node 时优先使用
可准确输入的 ASCII 字符。不要为运行脚本更改系统安全策略或使用管理员提升；若命令
受策略阻止或终端无法隐藏输入，则停止并报告。

## 脱敏证据与仍可能阻断的事项

- `login-before-app-repair.json` 保留本次初始 28P01 结果，不删除历史目录。
- `app-reset-verification.json` 是重置后的即时单账号真实验证结果。
- `login-diagnosis.json`/`login-verification.json` 是最终六账号诊断结果。
- lifecycle 记录初始/最终登录退出码、确认/修改完成标记、准备阶段和测试执行次数。
- 只修改指定 app 密码；postgres、identity、gateway、worker、PUBLIC 密码不改，
  不创建角色、不修改成员关系、不授予权限、不修改历史 migration。

仍可能遇到：其他四个密码失败、非密码连接错误、异常角色/成员关系、非空测试表、
迁移不一致、当前未知的 SQL 或日记浏览器断言错误。出现这些情况停止保留证据，不能
放宽权限、重建数据库、忽略断言或假称尚未运行的检查已经通过。

新增 helper 的 SQL/psql 组合本轮仅做静态检查，未在真实 PostgreSQL 运行；PowerShell
工作流测试使用模拟 Read-Host、模拟原生命令与虚构内存口令，不是一次真实密码重置。
