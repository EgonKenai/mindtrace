# 日记浏览器 E2E：剩余四个本地测试口令修复

## 本次证据

实际目录为项目内 `.tmp/postgres-auth-launch-37360653a1f342c8a8d63162d19379fe`。
lifecycle 证明 app 密码重置退出 0、即时验证退出 0，完整测试执行 0 次、数据库停止。
最终 diagnosis 为 postgres/app passed，identity/gateway/worker/public 均 failed/28P01。
日志有初始 app 失败及随后四个失败、正常停机；不能将旧 app 失败当作重置仍未成功。

密码提示仍来自统一有序映射，Node 验证器按同名变量读取；目标仍为
127.0.0.1:55432/mindtrace_schema_test，未发现变量或目标错位。
未读取历史密码文件、凭据内容或进程秘密。

## 唯一运行命令

在本人打开的普通 PowerShell 中执行，不在聊天发送密码：

```powershell
powershell.exe -NoProfile -File "D:\Projects\AI-Mood-Journal\scripts\run-postgres-session-local.ps1" -AuthorizeLocalDatabase -ChinaBrowser -RepairFailedRemainingPasswords
```

不要同时使用 RepairFailedAppPassword。新模式禁止重置 postgres 和已通过的 app；
若其中任一账号这次不能通过，立即停止。app 请填写上次刚设置并验证通过的新口令。

先输入六个当前口令，全部隐藏。诊断只对本轮明确返回 28P01 的以下角色提供修复：

- mindtrace_local_identity_test → mindtrace_identity
- mindtrace_local_auth_gateway_test → mindtrace_auth_gateway
- mindtrace_local_auth_worker_test → mindtrace_auth_worker
- mindtrace_local_public_test → 无角色成员关系

每个失败角色都必须输入 `RESET <完整角色名>` 逐项确认，再在 psql 隐藏提示中输入
新口令两次，最后隐藏重输一次供 Node 驱动立即验证。可以选择相同的本机测试口令，
但仍需逐个输入；不通过文件、命令行参数、源码或持久环境变量共享口令，也不复用
生产凭据。已通过的角色不会提供重置，未尝试或非 28P01 错误不能触发修复。

## 保护与后续流程

每项修改都在独立 psql 事务内，先复用已验证的本地实例、三项迁移登记、九表为空、
互斥锁和 app 最小权限检查，再执行精确目标角色的非特权、成员关系、所有权、跨库
依赖与 SCRAM HBA 检查。仅固定四角色允许进入 `\password`；不创建角色、不改成员、
不扩权、不修改历史 migration。没有空表或安全条件时不删除数据来继续。

修改成功后立即仅验证该账号；失败时停止，不再改第二次，也不恢复或猜测旧口令。
四项完成后重新验证全部六个登录，全部 passed 才执行一次原中国版认证与日记浏览器
流程，retries=0、原有断言不变。成功按原规则清理本轮虚构数据，失败保留现场。
finally 停止其启动的 PostgreSQL，检查端口/PID，清除本次进程中的临时密码变量。

psql 成功后若重新输入用于验证的口令不一致，数据库密码已经改变，工具不会自动
回滚密码。停止后按脱敏证据核对，而不是反复尝试或重置其他账号。

新证据保留 `login-before-remaining-repair.json`、每角色的
`reset-verification-<角色>.json`、最终 `login-diagnosis.json` / `login-verification.json`。
lifecycle 分别记录已修改、已验证角色及实际测试阶段；历史证据不删除。

本轮仅开发和离线模拟，未启动或连接 PostgreSQL、未修改真实密码。新增组合的真实
SQL/psql 行为尚待上述用户交互验证，不能把模拟测试宣称为真实重置成功。
