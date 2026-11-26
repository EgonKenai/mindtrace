# 2C-2F: CloudBase Auth 隔离联调准备

## 1. 本轮边界与结论

本轮仅核验本地脱敏证据、检查源码、查阅官方文档和制定联调操作方案。
没有调用真实认证接口、发送邮件、创建 CloudBase 用户、连接数据库、读取密钥、
启用认证、购买资源或修改部署配置。Firebase、Qwen Demo 和历史 migration 不变。

本地模拟应用链路已经通过；真实 CloudBase 协议尚未验证。当前不能把
`AUTH_PROVIDER=cloudbase` 当作启用线上中国版登录的完整操作。
`local-runtime.ts` 仍要求测试进程显式安装运行时，普通部署默认关闭。

## 2. 本地浏览器证据验收

- 启动证据：`.tmp/postgres-auth-launch-144b596b284d45b7ab8a2b459e7536de/`。
- `login-verification.json`：六个固定本地登录全部 passed，无 SQLSTATE 错误。
- `lifecycle.json`：TestsExecuted=1、TestExitCode=0、Failure=null、Stopped=true。
- 浏览器证据：`.tmp/china-browser-191442c1-cbe2-470e-b7ae-8375a6554939.json`。
- probe=false、passed=true、retries=0、realCloudBaseCalls=0。
- 25 个命名阶段均 passed，无 failed 或 not_covered 记录；其中包含构建、启动与清理，
  不等同于 25 个独立 Playwright Test 用例。

逐组实际检查：

| 组别          | 已执行且通过的断言                                                                                                                                   |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| 入口与运行时  | 默认 Firebase 下页面/API 关闭；实际编译页面/API 与安装器诊断标识及 PID 一致；卸载运行时后即使开关仍开启也拒绝                                        |
| 注册与登录    | 未登录重定向；模拟邮箱注册进入独立 onboarding；基础同意后进入中国版 overview；已有用户登录；两种意图不相互回退                                       |
| 同意与 Cookie | AI 默认未勾选、不阻塞基础准入；预登录和会话 Cookie 为 Secure/HttpOnly/Strict；JS 不可读；390px 主页面无整页横向溢出                                  |
| 防滥用        | Origin/CSRF 错误拒绝；已消费挑战重放拒绝；错误码仅前五次调用上游并持久计数；第六次发送受限                                                           |
| 身份隔离      | 两用户 appUserId 不同、同意状态独立；提交他人 appUserId 被拒绝；中国 Cookie 被原 Firebase entries API 拒绝；伪造 Firebase 名称 Cookie 不认证中国页面 |
| 撤销与删除    | deletion_requested 后页面/API 拒绝；退出后捕获的旧会话不能读取或续期                                                                                 |
| 收尾          | 归属检查后清理本轮记录，九表空断言通过；浏览器/HTTPS 关闭；PostgreSQL 正常停止                                                                       |

数据库日志 `session-local-144b596b284d45b7ab8a2b459e7536de.log` 有正常停机标记。
只读系统检查确认 9443/55432 无监听、postmaster.pid 不存在。
本轮没有再次启动数据库来验证空表；空表结论来自已通过的实际清理断言。

证据限制：启动器未保存浏览器子报告 UUID 的显式关联字段，本轮依据匹配的完成时间、
相邻 probe、full-mode 标记与退出码关联。没有真实 CloudBase 调用、真实 Firebase
签名 Cookie、上游刷新/撤销、完整多页面 console 审计或锁等待证据。
报告没有 skipped 标记，但这不代表上述未实现的场景已覆盖。

## 3. 必须人工确认的云端事实

仅靠本地文件无法确定上海环境的实际认证后端、当前套餐或邮件配额。
后续由管理员只读查看控制台并记录以下非秘密信息；不要提供 SecretId、SecretKey、
私钥、API Key、Token、邮箱验证码或用户列表截图。

1. 目标为独立测试环境，地域确认为上海 `ap-shanghai`；不能使用线上 Demo 环境替代隔离环境。
2. 实际环境 ID 与认证模式：原生 CloudBase Auth HTTP，还是 GoTrue。
3. 是否支持本适配器的 `/auth/v1/*` 接口；环境创建日期或 JS SDK 版本不能单独证明这一点。
4. 身份认证 → 开发设置中的 client_id，固定绑定该测试环境；不要默认为生产环境的 ID。
5. 邮箱验证码方式是否可用、开启状态、发件服务、模板审批与实际投递配置。
6. 开发设置的授权/安全域名、客户端允许的域名规则以及当前套餐是否允许受控本地测试来源。
7. 邮件额度、使用量、超额计价、是否自动扣费，图形验证码、MAU、网关与环境资源费用。
8. 有无不自动升级/不超额计费的控制。预算告警不等于硬性费用上限。

本轮不执行上述控制台变更。若只能通过升级套餐或创建付费环境实现隔离，先单独授权。

### 协议版本是首要关卡

官方 v4 初始化文档将 v4 标为 Beta，默认认证为 GoTrue，同时描述了 CloudBase
兼容模式。v3/v4 的认证方法与会话格式不能直接混用。本项目未安装这些客户端 SDK，
现有 HTTP 适配器针对原生 CloudBase 协议；不因文档更新擅自迁移到 GoTrue。
见 [v4 初始化](https://docs.cloudbase.net/api-reference/webv4/initialization) 和
[版本迁移说明](https://docs.cloudbase.net/api-reference/webv4/migration)。

若测试环境只有 GoTrue，不发送验证码来试探兼容性。先设计独立适配器，继续保留现有
CloudBase 与 Firebase 身份命名空间，不自动重绑旧 appUserId。

## 4. 原生 HTTP 协议与代码一致性

固定目标为 `https://<已确认测试环境ID>.api.tcloudbasegateway.com`，client_id 由
可信服务端配置加入查询参数。以下接口仅描述未来获授权后的操作，不在本轮执行。

| 操作     | 官方路径和最小输入                                                      | 当前实现                                                                                                                   |
| -------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| 发码     | POST `/auth/v1/verification`，email、target=ANY                         | 已实现，丢弃 is_user，不向浏览器枚举账户                                                                                   |
| 验码     | POST `/auth/v1/verification/verify`，verification_id、verification_code | 已实现，读取 verification_token、expires_in                                                                                |
| 显式注册 | POST `/auth/v1/signup`，email、verification_token                       | 已实现，不能失败后转登录                                                                                                   |
| 显式登录 | POST `/auth/v1/signin`，verification_token                              | 已实现，不能失败后转注册                                                                                                   |
| 验证身份 | GET `/auth/v1/token/introspect`，Bearer access token                    | 已实现，检查 client_id、sub、用户 scope                                                                                    |
| 查询用户 | GET `/auth/v1/user/me`，Bearer access token                             | 已实现，要求 sub 一致，允许缺省/ACTIVE/DEFAULT 状态及缺省/null/generalUser 类型，严格拒绝 PENDING/BLOCKED 与非普通用户类型 |
| 刷新     | POST `/auth/v1/token`，grant_type=refresh_token、refresh_token          | 只有接口契约/模拟协调器，没有真实 HTTP 生命周期实现                                                                        |
| 上游登出 | POST `/auth/v1/user/signout`，Bearer access token                       | 未接入；应用本地撤销不能等同上游撤销                                                                                       |

依据：[发送](https://docs.cloudbase.net/http-api/auth/auth-send-verification)、
[验证](https://docs.cloudbase.net/http-api/auth/auth-verify-verification)、
[注册](https://docs.cloudbase.net/http-api/auth/auth-sign-up)、
[登录](https://docs.cloudbase.net/http-api/auth/auth-sign-in)、
[Token 检查](https://docs.cloudbase.net/http-api/auth/auth-token-introspect)、
[用户信息](https://docs.cloudbase.net/http-api/auth/user-me)。

其他必须保持的边界：

- issuer 为项目定义的稳定命名空间 `cloudbase:ap-shanghai:<环境ID>`，不是已经核实的
  JWT iss 或 OIDC discovery URL。不能拿未验证 JWT 的 iss/sub 直接创建映射。
- `sub` 必须由该固定环境的 introspection 与用户信息交叉确认；账户映射始终使用
  `(provider, issuer, subject)`，不按邮箱或裸 UID 合并。
- 适配器的用户状态、scope 包含 user、internal_user_type 等约束经隔离测试环境实测确认：
  原生 `/auth/v1/user/me` 在正常注册/登录用户上可能缺省 `status` 字段（前置 `token/introspect` 已校验通过）。
  当前适配器允许 `status` 缺省或为 `ACTIVE`/`DEFAULT`，允许 `internal_user_type` 缺省/`null`/`generalUser`，
  同时仍严格要求 `profile.sub === inspection.sub`，并明确拒绝 `PENDING`/`BLOCKED` 与任何非 `generalUser` 用户类型。
- 当前不传 x-device-id；官方将其列为可选，涉及设备/登录数量规则，须核对环境设置。
  如需增加，使用服务端绑定的随机测试设备标识，不能使用硬件指纹或授权主体替代。
- 只使用六位验证码，不传 email_redirect_to，因此不启用 Magic Link。不要导入
  SDK 默认的 URL hash Token 恢复流程或浏览器 Token 持久化。
- 当前 transport 禁止重定向、限制 JSON 大小/类型；操作默认 10 秒、可取消、不自动重试。
  配置校验只能绑定目标字符串，不能离线证明环境实际地域或上游身份服务版本。

### Token 生命周期

Access Token 有效期以可信签发响应的 expires_in 为准；文档示例为 7200 秒，不能据此
硬编码所有环境。当前适配器接受 1 至 86400 秒，响应超界安全拒绝。
官方描述 Refresh Token 默认 31 天、刷新即轮换旧 Token；实际策略仍需环境确认。
本项目继续将上游 Token 限于服务端内存或 AES-GCM 加密存储，不采用客户端存储建议。
刷新超时、结果未知时不得自动重用旧 Refresh Token；应用会话续期不等于上游刷新。
见 [刷新协议](https://docs.cloudbase.net/http-api/auth/auth-grant-token) 与
[登出协议](https://docs.cloudbase.net/http-api/auth/auth-sign-out)。

## 5. 邮件、防滥用与费用预算

官方文档列出同邮箱 60 秒发送间隔、同 IP 每小时最多 10 次及 captcha_required
挑战。服务端调用会共享出口 IP，不能把浏览器用户 IP 当成 CloudBase 实际看到的 IP。
见 [发送频率说明](https://docs.cloudbase.net/en/http-api/auth/auth-send-verification)。

当前 PostgreSQL 实现：每小时地址发送 5、验证 20、登录 10；分操作网络 30、客户端 200、
环境 500；挑战准入另有网络 30、环境 500。每挑战最多五次错误码尝试。
这些不是上游配额，也不是隔离联调的费用控制；现有实现没有单邮箱 60 秒间隔、
真实图片验证码交互或上游出口 IP 配额协调。遇到 captcha_required/429 必须停止，
不重发、不伪造验证码、不自动购买服务。

当前公开计价资料不足以确认本账号邮件免费额度与每封费用，必须按实际环境账单核对，
不能宣称免费。基础认证支持情况可参考
[官方资源点价格文档](https://cloud.tencent.com/document/product/876/127357)，
它不能替代实际邮件服务/套餐账单。

建议首批审批预算：最多 1 个专用测试账户、1 个管理员控制的专用测试邮箱，分别用于
显式注册与后续显式登录；最多发送 2 封邮件，间隔至少 60 秒，无自动重试。
邮箱不能使用 .invalid 或虚构的第三方地址；不得使用已有生产用户邮箱。测试邮箱地址
仍是需保护的联系信息，不写入 Git/普通日志，账号资料不含姓名、日记等用户数据。

建议人工批准人民币 5 元总预算上限；这是审批额度，不是已实现的云计费硬限制。
价格、套餐或硬限额不明确时不开始；不得为满足测试擅自开通付费资源。

## 6. 受控测试入口与安全日志方案

第一步先做管理员本机的协议级 CLI，而不是在 CloudBase Demo 或公开 API 上增加入口。
复用 `CloudBaseHttpAuthAdapter` + 注入式 transport，不重写 HTTP 协议。
当前 `run-china-browser.cjs` 的网络白名单与模拟 Provider 必须保持不变，不能把该脚本
改成可随环境变量联网的生产认证后门。

独立 CLI 现已实现，默认模拟 transport，真实模式本轮未执行。实际认证模式、环境与费用
仍待管理员确认。可执行命令及安全配置见
[管理员协议 CLI](CLOUDBASE_AUTH_PROTOCOL_CLI.md)。以下为设计边界；实际实现更严格，
每次真实运行只允许一种显式意图、一个邮箱、一次发送、五次 HTTP，不自动接续另一个意图：

1. 默认离线，真实模式同时要求显式 live 授权、环境 ID 二次确认、原生协议确认及邮件预算。
2. 仅读取批准的非秘密部署配置；该用户认证协议不需要读取 Firebase 私钥或腾讯云
   SecretId/SecretKey，更不能使用 client_credentials 超级管理员模式。
3. 仅允许固定环境 HTTPS 主机及上述六个初始验证路径，禁止 URL 输入、跳转和自动重试。
4. 本地隐藏输入测试邮箱和两次真实 OTP，Token/verification_id/proof 只留进程内存；
   不写浏览器、临时正文、数据库或公开响应。无 HTTP 监听入口。
5. 注册 5 次 HTTP 请求，登录 5 次，初始批次最多 10 次请求、2 次发送。
   每次身份操作由 send、verify、signup/signin、introspect、user/me 组成。
   失败或结果未知立即停止，不自动开始下一轮。总运行期限建议 15 分钟，单操作 10 秒。
6. 验证登录身份与注册身份相同只输出布尔值，不输出 sub、邮箱或 Token 哈希。
   不用进程内限额冒充生产共享限流；CLI 是封闭单操作者的一次性硬预算工具。
7. 固定日志前缀建议 `[MindTrace CloudBase Auth Protocol]`；仅输出随机运行 ID、
   固定阶段、请求序号、允许的 HTTP 状态、耗时、固定错误类别和验证结果布尔值。
   不直接传入异常对象、error_description、URL 查询、请求/响应正文或头信息。
8. 退出码：0 仅全流程和身份检查通过；非零表示配置未确认、限额、取消、超时、协议
   拒绝或验证失败。未知注册结果应人工核对测试环境账户，不自动重注册或删除账户。

初始批次不调用真实 refresh/signout，因为 HTTP 生命周期尚未实现。后续另行实现、
离线验证并授权最多一次刷新、一次登出及状态复查；不得将当前本地 logout 当作替代。
测试结束后本机销毁内存引用，云端账户/Token 清理需要另外授权，不能承诺进程退出即
删除 CloudBase 用户或撤销上游 Token。

## 7. 获授权后的实际操作顺序

1. 管理员完成第 3 节非秘密配置核对，确认独立上海测试环境、原生协议、客户端和费用。
2. 对开启测试环境邮箱方式、配置模板、最多两封邮件、一个测试账号及清理方式单独授权。
   若没有隔离环境，不在生产 Demo 环境上直接进行本步骤。
3. 先运行已实现 CLI 的默认离线模式；复核白名单、日志脱敏、硬预算和无自动重试。
4. 单独授权真实执行。邮箱由管理员控制，在自己打开的终端隐藏输入，不在聊天提供。
5. 发送第一封 → 隐藏输入 OTP → verify → 显式 signup → introspect → user/me；
   检查期限、client、subject 一致性、scope 与状态。任何未知响应即停止。
6. 满足上游冷却后发送第二封 → 新 OTP → verify → 显式 signin → 同样身份检查，
   验证是同一认证身份。不用已消费的 verification_token 复用登录。
7. 只保存固定脱敏结果。核对账单与用户数量；按授权清理测试账号，不自动删除未知用户。
8. 后续独立验证真实刷新轮换、过期、上游退出与撤销。单独批准额外请求数量。

## 8. 协议通过后再接应用

协议级通过只能证明指定环境/客户端的真实认证与邮件基本兼容，不证明 PostgreSQL、
Cookie、网页跳转、CloudBase 到数据库网络或生产安全代理已完成。

接线顺序：

1. 保留已通过的全模拟浏览器基线；先补齐真实上游生命周期与错误码的离线回归。
2. 获授权后在独立应用测试进程中组合真实 Provider 与专用 PostgreSQL，依然禁止
   线上默认开启；注册结果必须验证后映射，应用开户失败不重用一次性 proof。
3. 复测真实新用户/重复登录、同意、加密凭据、撤销、CSRF、Cookie、身份隔离与失败恢复。
4. 境内数据库与 CloudBase 间 TLS、最小权限、凭据管理、备份恢复另行验证；本地 PG
   通过不代表线上数据库已可用，也不授权购买或部署数据库。
5. 完成可信代理/来源规则、验证码防滥用、密钥轮换、监控和费用门槛评审后，才设计
   生产运行时加载器。不能部署当前 Node 测试注册器或降低 Secure/Origin/RLS。
6. 中国版页面继续只使用中国版 Cookie、身份映射及同意接口；Firebase 部署独立且
   认证失败不回退。现有 Qwen 公共 Demo 不参与认证联调，也不消耗其次数。

本轮结果：具备准备受控真实协议测试的本地基础；尚不具备直接开启线上中国版认证的条件。
