# 管理员 CloudBase Auth 协议 CLI

## 当前验收范围

阶段 2C-2F：CLI 及离线测试已实现，未连接真实认证服务、未发送邮件、未创建用户。
不导入 PostgreSQL、Firebase、会话仓库或应用运行时，不开放 HTTP 入口。
没有安装 SDK 或新增依赖。它不是公开登录服务，也不提供生产共享限流。

本轮验证：默认及显式 offline 命令均退出 0，外部请求 0；新增 CLI 测试 35 项，
全部离线单元测试 65 文件、1004/1004 通过。Format、Lint、TypeScript 与
`git diff --check` 通过。真实模式没有执行，也未启动 PostgreSQL。

相关文件：

- `scripts/diagnose-cloudbase-auth.ts`：显式 Node 入口、模块解析和隐藏终端输入。
- `scripts/cloudbase-auth-protocol-runner.ts`：配置保护、预算、脱敏及现有适配器编排。
- `tests/unit/cloudbase-auth-protocol-tool.test.ts`：完全模拟的安全回归。
- `package.json`：`diagnose:cloudbase:auth` 命令。

## 认证版本兼容性报告

核对日期：2026-11-22。文档版本不代表目标云端实际配置已验证。

| 项目         | 原生 CloudBase HTTP Auth                                                             | GoTrue 模式                                                                    |
| ------------ | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| 发码/验证    | `/auth/v1/verification`、`/verification/verify`，verification_id、verification_token | SDK `signInWithOtp`/`verifyOtp`，邮箱/手机号、token、type 等；不能沿用原生字段 |
| 注册/登录    | 分别调用 `/auth/v1/signup`、`/signin`                                                | GoTrue 客户端的注册/登录契约；不同会话与认证请求要求                           |
| 身份验证     | 固定环境 introspect，再核对 user/me、client_id、sub、scope、状态                     | 必须独立核实 GoTrue 的可信 Token 验证、项目绑定和身份映射                      |
| 客户端配置   | 原生 client_id，环境网关固定主机                                                     | 官方文档描述 Publishable Key/apikey、GoTrue 客户端                             |
| 本项目兼容性 | 当前适配器与这些文档路径/字段一致，真实环境仍未验证                                  | 当前适配器不兼容，拒绝启用，不能更换字段或信任裸 JWT 来绕过                    |

官方 v4 初始化文档当前标注 Beta、默认 GoTrue，并提供 CloudBase 兼容模式。
不能由 SDK 主版本、上海地域或环境名称推断实际认证后端。
依据：[初始化](https://docs.cloudbase.net/api-reference/webv4/initialization)、
[v4 认证](https://docs.cloudbase.net/api-reference/webv4/authentication)、
[原生登录](https://docs.cloudbase.net/http-api/auth/auth-sign-in)、
[原生注册](https://docs.cloudbase.net/http-api/auth/auth-sign-up)。

当前适配器继续严格要求：签发与 introspection 的 subject 一致、固定 client、用户
scope、ACTIVE 用户且非管理员。目标环境如果返回其他状态，不放宽校验；先核实官方
语义，再考虑独立适配与回归测试。内部 issuer
`cloudbase:ap-shanghai:<环境ID>` 是项目命名空间，不是已验证的 JWT iss。

GoTrue 最小改造范围：独立协议适配器、固定项目配置与 Token 验证、可信身份/期限转换、
对应 HTTP/篡改/跨项目测试及显式部署选择。不修改现有 Firebase，不能静默重绑用户。
本轮未实施该改造。

## 离线运行

在项目根目录使用现有 Node.js 24+ 工具链：

```powershell
pnpm diagnose:cloudbase:auth
# 与默认模式相同
pnpm diagnose:cloudbase:auth --offline
```

两个独立模拟场景分别为 register 和 login，各一次模拟发码、五次模拟 HTTP；没有外部
fetch，不读环境文件。固定邮箱为 example.invalid，Token/验证码也是虚构夹具。
离线成功不代表真实邮箱发送、真实用户状态、Token 刷新或数据库接线通过。

退出码为 0 仅表示所有已选择场景通过，其他结果非零。没有自动重试或自动重发。

## 真实模式保护

真实执行必须等用户另行授权。本轮不要运行下列 live 示例。
配置只在自己打开的 PowerShell 进程中提供，不写入 .env 或系统持久变量。
此工具不需要腾讯云 SecretId/SecretKey、Firebase 私钥或任何 API Key。

```powershell
# 以下均为非秘密配置占位符，需先人工核实；不是云端配置修改命令
$env:MINDTRACE_CB_TEST_ENV_ID = '<独立上海测试环境ID>'
$env:MINDTRACE_CB_TEST_CLIENT_ID = '<测试客户端ID>'
$env:MINDTRACE_CB_PRODUCTION_ENV_IDS = '<已知生产环境ID1>,<已知生产环境ID2>'
$env:MINDTRACE_CB_TEST_REGION = 'ap-shanghai'
$env:MINDTRACE_CB_TEST_PROTOCOL = 'native-auth-v1'
$env:MINDTRACE_CB_ISOLATION_CONFIRMED = 'yes'

# 仅在获得真实邮件/建号授权后执行，测试邮箱与验证码在隐藏提示中输入
pnpm diagnose:cloudbase:auth --live --authorize-live --confirm-cost --confirm-test-mailbox --operation=register --confirm-environment=<独立上海测试环境ID>

# 注册结果已核对、同邮箱至少冷却 60 秒，并获得登录测试授权后再执行
pnpm diagnose:cloudbase:auth --live --authorize-live --confirm-cost --confirm-test-mailbox --operation=login --confirm-environment=<独立上海测试环境ID>
```

拒绝条件：没有全部授权参数、意图缺失/重复、环境确认不匹配、未知参数、生产排除清单
缺失/包含目标、已配置的普通 CloudBase Auth 环境等于目标、NODE_ENV=production，
或检测到 Vercel/CloudBase 部署标识。只接受上海与原生协议。

这些检查依赖可信管理员声明和已知生产清单，不能联网证明云端租户归属、地域或隔离。
不能以伪造测试变量绕过生产排除，也不能把此工具部署为服务。它不提供恶意本机管理员
无法绕过的安全沙箱。生产清单必须完整，仍有疑问时拒绝执行。

目标 URL 仅由固定服务端环境 ID 与 client_id 生成。不接受任意 URL、issuer、UID。
预算 transport 核对完整 HTTPS origin、查询、固定路径、方法和请求顺序；拒绝跳转。

### 执行与日志

- 每次 live 仅 register 或 login，绝不失败后自动切换；只输入一个专用测试邮箱。
- 每次最多一封邮件、五次 HTTP，严格小于两封/十次要求。注册及登录两次合计最多
  两封/十次；跨进程的累计预算仍由管理员审批控制，重复手动启动会有额外费用风险。
- 流程为 send → verify → signup 或 signin → introspect → user/me。
- 默认单操作十秒、总运行十五分钟（含输入等待）。请求结果未知、异常、取消或超时
  立即终止，不重用一次性 proof，不尝试刷新，不补发邮件。
- 输入仅支持普通交互式终端的隐藏 ASCII 测试邮箱/六位码；无 TTY 时不发送。
  不在聊天、命令参数、日志或重定向输入文件中提供邮箱与 OTP。可用 Ctrl+C 取消输入。
- 不保存 Token、邮箱、proof、用户 sub 或响应；不把返回对象打印到控制台。
- 固定前缀：`[MindTrace CloudBase Auth Protocol]`。白名单字段仅有阶段、显式意图、
  成功/失败、请求/发送计数、HTTP 状态、耗时和固定错误类别；setup 拒绝仅固定分类。
- request passed 仅表示 transport 收到非错误 HTTP，不代表 JSON/身份通过；最终
  result passed 才表示现有 schema 和身份检查均通过。
- 不同进程间不持久化 subject，因此两次真实操作不能仅凭都成功证明属于同一 sub；
  管理员需在隔离控制台核对同一测试账户数量及身份归属，不复制用户详情到日志。

## 控制台确认与费用门槛

管理员只读确认下列项目，普通本地检查无法代替：

1. 环境管理：独立测试环境 ID、上海地域、与生产不同；没有可用隔离环境则先暂停。
2. 身份认证：实际原生协议/兼容模式。若界面名称不能证明，向官方支持确认，不靠
   试发邮件猜测。SDK 版本不是云端认证版本证据。
3. 身份认证 → 开发设置：测试 client_id、授权/安全域名和设备/会话限制。
   管理员 CLI 是服务器请求，不依赖浏览器 CORS，但不能因此宣称绕过服务端域名规则。
   本批不启用 Magic Link 或 OAuth 回调，不加通配域名、不更改生产域名。
4. 登录方式：邮箱验证码设置、六位验证码模板、实际发件服务与审批状态。当前关闭时
   不擅自打开；必须另行批准仅测试环境的变更。
5. Token 页面：实际 Access/Refresh 有效期、最大会话数和撤销行为。签发后始终以可信
   expires_in 为准，不把文档示例 7200 秒当成所有环境硬约束。
6. 用量/费用：邮件剩余额度、超额单价、包月/按量费用、是否自动扣费；账号/认证 MAU、
   网关调用、图形验证码及环境资源也可能产生费用。控制台项目名称可能随版本调整。

官方发送说明列出同邮箱 60 秒冷却、同 IP 每小时 10 次，异常可能要求图片验证码。
见 [发送限制](https://docs.cloudbase.net/en/http-api/auth/auth-send-verification)。
CLI 不绕过 captcha_required/429，不自动完成图片验证，也不购买额度。
服务器出口 IP 与用户 IP 不同，应用层共享限流不能替代上游配额。

建议初始审批最多人民币 5 元、两封邮件、一个新测试账号，使用管理员控制的专用测试
邮箱，不填真实姓名/日记等资料。邮箱地址本身仍需隐私保护，不能声称完全无个人信息。
这不是当前已确认的收费报价或硬扣费上限：套餐/邮件服务价格必须人工核对，不明确时
不运行。参考 [官方资源价格](https://cloud.tencent.com/document/product/876/127357)，
不能由“支持基础登录”推断邮件和图形验证码完全免费。

## 后续真实授权、清理和接线

最小授权需要明确：哪个隔离环境、哪个专用邮箱（本地输入）、允许一次注册和一次登录、
最多两封/十次请求、预算以及测试账号清理方式。先完成离线测试，再由用户手动运行。
真实模式即使被代码保护，也不代表本轮已经获得执行许可。

注册接口成功后 introspect/用户检查失败，或注册请求超时，都可能已经留下上游账号；
本机退出不会撤销上游 Token 或删除 CloudBase 用户。停止后人工核对隔离控制台，只按
本轮明确确认的邮箱/账号清理，不猜测、不自动重注册、不删除来源不明用户。
账号删除与会话撤销动作也必须另行授权，并核对调用后状态和最终账单。

当前 CLI 不实现真实 refresh/signout。原生文档说明刷新会立即轮换 Refresh Token，
不可盲目重试，见 [刷新](https://docs.cloudbase.net/http-api/auth/auth-grant-token) 与
[退出](https://docs.cloudbase.net/http-api/auth/auth-sign-out)。真实过期/轮换/撤销尚待
独立实现与验证；本地 Session 撤销不能冒充上游撤销。

真实协议通过之后，才在独立应用测试进程接 PostgreSQL、持久挑战/共享限流、加密凭据
与中国版页面；继续验证 Cookie、CSRF、同意、身份映射、数据库网络及可信代理。
保留现有模拟浏览器基线与 Firebase 默认路径，不启用当前线上中国版登录或 Qwen Demo
的认证依赖。联调通过也不能直接认定具备生产安全运营条件。
