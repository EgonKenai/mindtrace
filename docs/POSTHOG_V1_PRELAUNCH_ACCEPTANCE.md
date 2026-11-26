> 当前方案 A 已本地实现，仍为 PASS WITH BLOCKERS、保持禁用。以 [方案 A 实施报告](POSTHOG_SCHEME_A_IMPLEMENTATION.md) 和 [人工规程](POSTHOG_MANUAL_DELETION_RUNBOOK.md) 为准。现采用浏览器随机秘密的单向派生凭据，无签发后端；下文关于尚未实现或服务端签名的内容是历史设计，不代表当前交付。专用隐私邮箱未配置时不开放申请，也不允许开启采集。

> 最新状态（2026-11-23）：**PASS WITH BLOCKERS**，保持禁用，不部署。注销初始化竞态和 POSTHOG_ENABLED 开关已修复；最新测试、边界及回滚以 [修复报告](POSTHOG_V1_REMEDIATION.md) 为准。删除流程仅提交 [待批准设计](POSTHOG_DELETION_DESIGN.md)，未扩展后端。下文保留修复前验收历史，旧 FAIL/开关无效/注销竞态描述不代表当前代码状态。

# MindTrace PostHog V1 上线前验收

日期：2026-11-23。结论：**FAIL**。保持关闭，不部署。
本轮只读检查、离线/本地测试和文档更新；未修改产品代码、真实凭据或线上配置。
未访问 PostHog 项目后台、Firebase 生产环境、数据库或真实用户日记。

## 1. 验证记录

| 检查                             | 本轮结果                             | 判断                                           |
| -------------------------------- | ------------------------------------ | ---------------------------------------------- |
| 分析单元测试                     | 7/7 通过                             | 现有覆盖通过，未覆盖关闭开关和初始化竞态       |
| Windows V2 工具单测              | 12/14 通过；ACL 与 pipe 两项失败     | 与 PostHog 执行路径无关                        |
| 原浏览器网络脚本                 | 通过                                 | Chrome + 实际 SDK + StrictMode；全部网络被拦截 |
| 新增临时竞态探针                 | 注销后决定仍为 granted，多 1 次请求  | 上线阻断                                       |
| 环境开关探针                     | POSTHOG_ENABLED=false 时 mounts=true | 上线阻断                                       |
| 国内市场/空 key/错误数据后端探针 | mounts=false                         | 门控函数通过                                   |
| TypeScript                       | tsc --noEmit 通过                    | 通过                                           |
| 全量 lint                        | pnpm lint 通过                       | 旧 fixture 错误本轮已不存在                    |

本轮只定向重跑两个测试文件，共 19 通过、2 失败；未重新声称全量 1212 测试全部运行。
上轮全量结果仍为 1210 通过、2 失败。
命令：`pnpm exec vitest run --config vitest.config.ts tests/unit/analytics.test.ts tests/unit/postgres-v2-tools.test.ts`、
`node scripts/test-analytics-browser.cjs`、`pnpm exec tsc --noEmit`、`pnpm lint`。
Vitest 使用工作区 `.tmp` 作为 TEMP/TMP，避开沙箱外临时目录 rename 限制。
额外探针位于被忽略的 `.tmp/analytics-prelaunch-race.cjs`，由现有网络脚本临时派生，不是业务代码。

### Windows 测试与旧 lint 的归因

`tests/unit/postgres-v2-tools.test.ts` 独立执行仍触发：

- `real ACL and DPAPI rejection paths use synthetic data only`：失败于 `scripts/postgres-v2-security.ps1` 的 Assert-V2PrivateAcl，错误 `V2_ACL_REJECTED`。尚未走完后续故障注入断言。
- `real Windows CurrentUser DPAPI roundtrip and native CRT password-pipe transport, synthetic memory only`：到命名管道等待连接阶段超时，`OFFLINE_PIPE_TIMEOUT`。不是 PostHog 网络请求失败。

两项使用合成数据、PowerShell、Windows ACL/DPAPI/msvcrt 管道，不导入分析封装或 SDK，未连接数据库。
本轮未改上述测试或安全脚本。可以确认不是 PostHog 功能路径回归；尚未证明具体 Windows 底层根因，也不据此忽略全仓 CI 红灯。
这些文件目前为未跟踪工作区文件，不能用“相对 Git HEAD 无 diff”证明其历史；归因依据为依赖和独立复现。

当前 `tests/fixtures/v2-process-child.cjs` 无 require，定向 ESLint 与全量 lint 都通过。
旧报告的第 2 行 require 错误是历史快照，不再作为当前阻断项；本轮没有修复此 fixture。

## 2. Token、构建与关闭路径

实际名称是 `POSTHOG_PROJECT_KEY`，不是 POSTHOG*PROJECT_TOKEN，也不是 NEXT_PUBLIC_POSTHOG_KEY。
`src/features/analytics/server-config.ts` 直接从服务端 `process.env` 读取，要求 phc* 加字母数字格式；格式检查不证明 token 属于项目 364088。
`.env.example` 只是占位文档，不会自动提供部署配置。无需在聊天中提交真实 Token。

本地或后续获批的环境配置由负责人取得 EU 项目公开 phc* token 后自行填写；个人 phx* key、项目 secret key 均不得填写。
Next 配置没有把该变量放进 `next.config.ts env`，也没有 NEXT_PUBLIC 编译替换。
Locale layout 调用 `headers()`，当前源码路径按请求动态渲染；从源码判断应读取运行时服务端环境，并通过 React prop 传给浏览器。
因此公开 key 在允许前也可能出现在 HTML/RSC 中，这是公开凭据传递，不是提前初始化 SDK。
本轮未做生产构建；同一构建产物切换运行时环境后的行为仍需隔离构建验收，不能声称已实测。
Firebase NEXT_PUBLIC 配置则是客户端构建变量，最小 E2E 必须同时固定构建和运行配置。

**POSTHOG_ENABLED 当前完全未被读取。** 用虚构 key 调用实际编译的配置函数：

| 输入（其余为 global/firebase/firestore + 合法虚构 key） | 是否挂载             |
| ------------------------------------------------------- | -------------------- |
| POSTHOG_ENABLED=false                                   | true：不符合关闭预期 |
| 空 POSTHOG_PROJECT_KEY                                  | false                |
| APP_MARKET=cn                                           | false                |
| DATA_BACKEND=postgres                                   | false                |

只有 APP_MARKET 显式 global 可通过；AUTH_PROVIDER/DATA_BACKEND 缺省值分别为 firebase/firestore。
这验证的是后端选择配置，不代表实际 Firebase 凭据或数据库连接已经健康检查。
Locale/URL 不作为市场来源；`/cn/auth` 布局没有组件。国内实际整页网络验收仍列入 E2E。

### 实际回滚操作说明（本轮不执行）

1. 目前有效的服务端关闭办法是清空/移除 POSTHOG_PROJECT_KEY；不能依靠 POSTHOG_ENABLED=false。
2. 在之后获授权的环境操作中让应用进程重新读取配置（通常重启/新版本实例），验证新请求 HTML/RSC 不再挂载组件。不是浏览器在线热开关。
3. 已打开的标签页必须硬刷新；共享 locale layout 在普通客户端导航时可能被复用。旧页面可立即手动撤回。现实现没有远程强制停止旧页面的能力。
4. 代码回滚仅撤销分析增量及对应依赖，不整体 reset 有国内版未提交改动的文件；无数据库回滚。
5. 关掉挂载不会自动删除浏览器旧决定或第三方历史事件；本地撤回/清除站点数据与历史删除是不同操作。

## 3. 同意、网络与生命周期复核

正常路径通过：独立同意、默认关闭、相同样式允许/拒绝按钮、Settings 定位撤回入口。
SDK 在同意后才动态导入，加载完成前的事件不缓冲。三种允许事件为 website_visited、signup_completed、journal_created。
SDK before_send 返回 null；自有 fetch 重建 payload，只发公开 api_key、event 和三项属性：
distinct_id、$process_person_profile=false、$geoip_disable=true。无 UID、邮箱、日记 ID/内容、URL 或默认 SDK 页面/设备属性。
fetch omit credentials/no-referrer，无重试；撤回中止在途请求并清除 ID、visit 去重标记，保留拒绝决定。
SDK 自动采集、pageview/pageleave、Replay、heatmaps、dead clicks、异常、性能、survey、console recording、外部扩展和 flags 均关闭。
`opt_in_capturing({captureEventName:false})` 不产生第四种事件；本地包 remote-config 实现也尊重 advanced_disable_flags。

原浏览器脚本验证了初始化完成后的撤回、注销、刷新和语言重挂载，并对出站属性键做精确断言。
它是编译组件的隔离 harness，不是完整 Next/Firebase 页面 E2E；不能把其 PASS 扩大为全部业务通过。
也没有验证 PostHog 服务端入库后是否被项目 transformations/destinations 再次添加属性。

**新增竞态失败：** 在同一浏览器执行任务中点击 Allow 后立即调用实际 `stopAnalytics()`（LogoutButton 使用的同一入口），
SDK 动态 import 尚未完成，connectAnalytics 的 stop 尚未注册。
结果 `mindtrace.analytics.v1` 仍为 granted，稍后出现一条 website_visited 请求。
应使注销无论 SDK 是否就绪都能同步撤回允许、使初始化失效并清理标识，再增加延迟 import/重复点击/跨标签页测试。
本轮权限不含产品修改，所以仅报告，不静默修复。

现有网络脚本不覆盖：初始化中的注销、持续阻塞请求的 abort 完成状态、全部跨标签页竞态、禁用后旧页面、真实后端失败与业务成功组合。
以上应进入后续修复和验收；不能把“无 SDK 重试队列”当成所有网络生命周期均已证明。

## 4. person_profiles=never 的历史删除可操作性

官方说明：无 person 的事件不能直接用 person 删除工具清除。可对已知 distinct_id 临时建立 profile，再发起带事件删除的批量删除并检查异步完成状态；也可联系支持按事件条件删除。
[官方数据存储与删除说明](https://posthog.com/docs/privacy/data-storage#deleting-events-without-a-person-profile)。

本项目的问题是 **标识可取得性**：随机 ID 只留在浏览器；撤回/注销会删除，重新同意又生成新 ID；无账户关联、历史 ID 清单、用户可用的删除编号或请求入口。
因此不能仅凭 UID/邮箱覆盖该用户全部历史事件，不能承诺账户删除自动覆盖 PostHog。
`never` 降低了画像处理，但不使事件不可识别，也不自动满足删除请求。

上线前应选定并审阅最小方案：允许用户在清除前取得不关联账户的删除编号/凭据并建立受理流程，或获得供应商对无 profile 的精确事件删除能力与授权流程确认。
不能为此悄悄加入 identify/alias 或 UID 映射；若走官方临时 profile 路径，会产生额外管理事件，必须作为单独审批的数据权利操作，不能放进三事件前端白名单。
删除权限只能在受控管理端；公开 phc\_ token 不能执行删除。执行后核查队列状态和最终事件查询结果，记录处理工单而不记录日记。
本轮未创建 profile、发送额外事件或执行任何删除。

## 5. 必须人工确认的 PostHog 后台项目

本轮未登录后台，以下全部为 **未验证**；请保留设置名称、值、责任人和核验日期，不需要把 Token 发到聊天。

| 项目       | 负责人需要确认的内容                                                                                                                                                 |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 项目/区域  | eu.posthog.com 中项目 364088；复制其公开 phc\_ token；EU 接收地址和环境隔离正确                                                                                      |
| DPA        | Legal 中完成有效 DPA 签署并保存签署版本；审阅处理主体、子处理者和适用跨境条款；仅阅读公开 DPA 不算签署                                                               |
| IP         | Project → IP data capture configuration → Discard client IP data 启用；确认事件不存原始 IP，并确认供应商网络/安全日志处理；SDK ip:false 不控制自有 fetch 的网络源 IP |
| GeoIP      | 禁用 GeoIP transformation/enrichment；用虚构测试事件核查没有国家/城市等位置字段，不能用“discard IP”替代 GeoIP 禁用                                                   |
| 保留期     | 根据实际套餐确认可设事件期限、清理周期、备份与删除延迟；明确具体天数及对外说明，不采用推测默认值                                                                     |
| 权限       | 组织/项目最小权限，项目默认访问按实际套餐尽量限制；核对管理员、成员、个人 API key scope、共享链接和 MFA/SSO 可用策略                                                 |
| 外发与扩展 | 核对 transformations、destinations、exports、录屏、survey 和 flags 后台配置，避免服务端扩展或转发敏感数据；当前前端禁用仍保留                                        |
| 删除能力   | 书面确认项目的无 profile 删除途径、授权人员与完成核验方式；用专门测试项目演练，不删除生产数据                                                                        |

[官方隐私/DPA说明](https://posthog.com/docs/privacy)、[官方访问控制说明](https://posthog.com/docs/settings/access-control)。
官方 IP discard 会阻止事件存原始 IP，但 transformations 仍可能先使用它，故上表将 IP 和 GeoIP 分开。
事件保留有异步清理和备份延迟，不能对外承诺到期即时物理删除。

## 6. Firebase 业务 E2E 最小方案（未执行）

### 隔离准备

- 复用 tests/e2e/helpers.ts 的注册/产品同意能力、journal.spec.ts 的创建流程和 scripts/run-e2e.mjs 的 Auth/Firestore Emulator 启动方式。
- 使用 demo 项目 mindtrace-demo；Auth 127.0.0.1:9099、Firestore 127.0.0.1:8080，Next 127.0.0.1:3000；检查端口占用进程确为本轮 emulator，不能误连未知监听者。
- 独立无真实 `.env*` 的临时工作副本，清理继承的生产服务账号/Google/Firebase/AI 凭据。现 runner 继承 process.env 且 Next 会加载本地 env，所以不能在未经隔离的现工作区直接运行并称为生产隔离。
- 显式 APP_MARKET=global、AUTH_PROVIDER=firebase、DATA_BACKEND=firestore、FIREBASE_PROJECT_ID=NEXT_PUBLIC_FIREBASE_PROJECT_ID=mindtrace-demo，NEXT_PUBLIC_USE_FIREBASE_EMULATORS=true、两个 emulator host 与 APP_ORIGIN 均锁定本机。
- 分析用 phc_fictional，不用真实 Token；所有 PostHog/外部请求用 Playwright context route 拦截并记录域名/方法/白名单断言。Node 服务端同时用出站防火墙或网络 guard 仅允许本机 emulator，浏览器拦截不保护服务端。
- AI fake/fallback，不设真实 AI key、不接受 AI 可选同意、不点生成；若依赖缺失则先报告准备项，不自动连接云端。
- 虚构 example.test 账户和明显虚构的日记/邮箱/URL 诱饵；trace/截图关闭，测试日志只输出结果与事件名，不输出业务正文或完整请求。
- 该 runner 固定 demo 项目但未固定 APP_MARKET/AUTH_PROVIDER/DATA_BACKEND，测试启动器必须显式给定；新增分析 spec 需先就绪，不能只运行既有 journal.spec 就称为分析验收。

### 最小场景与硬断言

| 场景       | 业务断言                                                         | 分析断言                                                                                                      |
| ---------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| 默认/拒绝  | 注册、产品同意、创建日记可成功                                   | SDK 未初始化，所有 PostHog 域名零请求；同意后不补发此前注册/日记                                              |
| 同意后注册 | Firebase 注册 + session POST 成功                                | website_visited 与 signup_completed 各一次；失败/已有邮箱/登录不算 signup                                     |
| 同意后创建 | POST /entries 为 201，返回条目可读取                             | journal_created 一次；校验失败/401/403/500/编辑/删除/读取零新增                                               |
| 生命周期   | 刷新、语言切换、StrictMode、重复点击                             | 无额外访问/重复业务事件；SDK 未就绪时立即注销也零后续请求                                                     |
| 撤回       | Settings 与公共同意栏均可拒绝                                    | 新捕获停止；在途 abort、无重试/补发，ID 与 visit 清除；重新允许用新 ID                                        |
| 多标签页   | 一个标签页撤回/注销                                              | 其他标签页停止，异步加载竞态也不恢复允许                                                                      |
| 网络失败   | 模拟 PostHog 拒绝连接/超时                                       | 注册/日记保持成功；无敏感错误日志或队列重试                                                                   |
| 服务端开关 | 相同构建产物在空 key / false / cn / 非 Firebase/Firestore 下启动 | 新页面不挂载且零请求；false 用例预计当前失败，修复前不能打勾                                                  |
| 国内页面   | 明确 cn 市场的 locale 公共页及 /cn/auth 页面                     | 无分析组件、SDK 初始化或 PostHog 网络，不因切换 en 开启                                                       |
| 白名单     | 每次真实业务成功后检查传输                                       | 只允许三事件、三属性及传输必需公开 key；诱饵/默认属性/identify/alias/$opt_in/pageview/replay/flags 全部不存在 |

每项需以请求捕获和响应状态证明，不仅检查 UI 文案。直接 API 建数据可用于准备，不能替代浏览器表单的事件触发验收。
全程不发请求到项目 364088。若以后需验证实际入库或删除演练，应另行批准非生产测试项目，并使用虚构数据。
结束只清理该 demo emulator 与虚构数据，关闭本轮子进程；不得清理未知数据库或杀死不属于本轮的服务。

## 7. 放行条件

**上线阻断项**：POSTHOG_ENABLED=false 无效；初始化期间注销竞态；匿名历史删除受理/标识方案缺失；后台 DPA/IP/GeoIP/保留期/权限未核验与政策未定稿；Firebase 全业务/市场隔离 E2E 和同构建运行时关闭验收缺证据。
公开 Token 的准确项目归属由负责人本地配置后核验，不要求在聊天中提供。

**PostHog 专项非阻断项**：两个独立 Windows 工具测试（全仓发布流水线若要求全绿仍需单独修复/审批）；当前已通过的旧 lint；公开 key 可见；网络故障丢事件造成统计不完整；SDK 升级必须复测。
无上线批准、代码推送或部署动作。本轮未授权修复产品代码，FAIL 保持至上述硬性失败和验收缺口关闭。
