# MindTrace 隐私与数据保护设计

## 1. 原则

- 数据最小化：只收集提供记录、分析、导出、删除和安全信息所需的数据。
- 目的限制：不把日记用于广告、用户画像销售或未经同意的模型训练。
- 用户控制：用户可查看、修改、导出和删除自己的数据。
- 服务端隔离：个人数据访问经过认证、授权和资源所有权检查。
- 默认不记录正文：普通日志、监控和错误报告不包含完整日记或 AI prompt。
- 环境隔离：开发、测试、预发布和生产不共享用户、数据库或密钥。

本文件是工程设计，不替代针对正式运营地区的法律意见和公开隐私政策。

## 2. 数据清单与目的

| 数据类别   | 示例                             | 目的                                                | 是否必需           |
| ---------- | -------------------------------- | --------------------------------------------------- | ------------------ |
| 账户认证   | 邮箱、认证状态                   | 由 Firebase Authentication 用于注册、登录、找回账户 | 必需               |
| 应用账户   | locale、时区、地区、成年确认状态 | 产品准入、日期聚合、界面和安全资源                  | 部分必需           |
| 偏好       | 语言、时区、国家/地区            | 日期聚合、界面和安全资源                            | 时区必需，地区可选 |
| 同意       | 文案版本、接受时间               | 证明用户接受当前边界和处理说明                      | 必需               |
| 日记       | 数值、标签、自由文字             | 记录和个人趋势                                      | 必需               |
| AI 分析    | 反馈、建议、模型元数据           | 提供反馈和审计                                      | 使用 AI 时必需     |
| 建议结果   | 是否尝试、帮助评分               | 形成个人方法档案                                    | 可选               |
| 报告       | 聚合统计和报告内容               | 提供 30 天报告                                      | 使用报告时必需     |
| 安全元数据 | 风险级别、信号代码               | 执行和审查安全策略                                  | 最小化收集         |
| 运营元数据 | 请求 ID、错误代码、延迟          | 稳定性和安全监控                                    | 必需               |

不收集身份证、护照、精确地址、通讯录、麦克风、相册或后台位置。用户可能在自由文字中主动输入敏感信息，界面应提醒不要记录不必要的身份信息。

## 3. 数据流

1. 浏览器向 Firebase Authentication 提交登录凭据。
2. 浏览器将 Firebase ID token 发送给 MindTrace 服务端换取安全会话。
3. 日记通过同源 API 发送到 Cloud Run，并写入当前用户的 Firestore 路径。
4. 阶段 3B 只有在用户接受当前 AI 第三方处理说明后，服务端才可能把最小化输入发送给 Gemini。
5. 服务端先完成确定性安全路由，再使用官方 `@google/genai` 的无状态 `models.generateContent`；响应必须经过本地 strict schema 和内容安全校验，未经验证的输出不得保存或展示。
6. 浏览器只获得当前用户有权查看的数据。

AI 同意独立于日记基础功能。拒绝 AI 不影响日记、历史和趋势；普通反馈 API 在调用 Provider 前返回 `AI_CONSENT_REQUIRED`。同意页面说明第三方处理、发送的数据类别和用途，并说明 Provider 可能依据其条款为滥用监测保留提示词和输出。

阶段 3C 在记录详情页第一次按需生成前读取服务端同意状态。接受和拒绝均保存到版本化服务端记录；拒绝时浏览器不会调用反馈 API。生成结果只保留在当前页面内存中，刷新后消失，不写入浏览器存储。

## 4. 身份与访问控制

- API 从经过验证的服务端会话取得 `uid`，不接受客户端声明的所有者 ID。
- 每个 repository 查询都以该 `uid` 构造固定集合路径。
- 更新使用字段白名单，禁止客户端写入 owner、模型版本、生成时间或权益。
- 邮箱默认只保存在 Firebase Authentication 中，不复制到 `accounts/{uid}`。未来如确有业务需要，必须先完成隐私评审并补充同步、导出、删除和访问控制设计。
- Firestore 客户端规则默认拒绝所有业务数据读写。
- Cloud Run 服务账号仅获得所需 Firestore、Auth、Secret 和任务权限。
- 管理员和开发者默认不能通过产品界面浏览用户日记。
- 生产数据访问需单独的最小权限流程和审计，不使用共享账户。

## 5. 密钥与配置

- Gemini 密钥、任务签名密钥和服务端配置存储在 Secret Manager。
- Cloud Run 使用工作负载身份访问 Firebase/GCP，不提交服务账号 JSON。
- 本地秘密只进入被 Git 忽略的环境文件。
- 提供 `.env.example` 时只包含变量名和虚构占位值。
- 构建时公开变量只能包含 Firebase Web 公共配置和非敏感 UI 配置。
- 日志和错误对象必须对 `authorization`、Cookie、token、key 和 secret 字段脱敏。

## 6. 日志与分析

禁止：

- 日记正文、完整 AI 输入输出和数据导出内容
- 邮箱与正文拼接的错误消息
- 身份令牌、Cookie、API 密钥
- 将生产请求复制到开发工具或测试夹具

允许：

- 随机请求 ID、路由模板、状态码、延迟
- 用户 ID 的短期不可逆运维标识；若非必要则不记录
- schema 错误代码、模型版本、token 数和安全动作代码
- 删除任务状态和不含个人内容的错误代码

产品分析首版仅使用最小化事件，例如“记录创建成功”。不记录自由文字、数值内容或事件标签作为分析属性。

阶段 2 安全审查确认：

- 日记和趋势实现没有普通 `console` 或服务端日志调用；未知异常统一转换为不含原始消息的 `INTERNAL_ERROR`。
- schema 错误只返回允许的字段名和通用错误代码，不回显正文、标签值、所有者字段或完整请求体。
- 趋势查询不读取 `note` 或 `eventTags`，只读取五项数值与 `localDate`。
- E2E 和集成测试只使用 `example.test` 虚构账户、`mindtrace-demo` 虚构项目和明确标注的虚构记录。
- CI 中关闭 Playwright 截图与 trace；失败时只上传测试名称、状态和耗时的净化报告。

阶段 3A 隐私约束：

- Provider 输入只包含五项状态数值、受控标签、最多 1,200 个 Unicode 字符的清理后 note、locale 和非识别性契约字段。
- 不包含 uid、email、姓名、entryId、Cookie、token、IP、精确地址、精确时间戳、账户资料或 Firestore 路径。
- 安全路由在本地检查完整记录；危机、支持和降级响应不调用 Provider。
- 阶段 3A 不持久化反馈。未来 `analyses/{uid}/entryFeedback` 只能保存已验证最终结果和最小化元数据，并必须加入导出和账户删除覆盖。
- 反馈审计事件只包含 decision 和稳定 reason code；默认不记录日记、prompt、Provider 原始输出或原始错误。

阶段 3B 第三方处理约束：

- `@google/genai` 仅存在于 `server-only` 模块，API key 和 model 只从服务端环境读取。
- 使用无状态 `models.generateContent`；不使用 Interactions、chat、previous interaction ID、缓存、后台任务、工具或搜索。
- 缺少 key 或 model 时不发起请求，返回 `PROVIDER_NOT_CONFIGURED`。
- 只有 429、502、503 可重试一次；任何错误响应、SDK 消息和原始输出均不进入用户响应或普通日志。
- 自动化测试只使用注入 client/Fake Provider，不使用真实 key，不连接 Gemini。
- Gemini 对输入输出的保留、滥用监测、区域和训练用途以实际账户层级及届时有效的供应商条款为准；上线前必须再次核验并更新用户文案。

阶段 3C 界面约束：

- 浏览器只接收字段白名单内的最终 `FeedbackResult`，不接收 prompt、原始候选、SDK 错误或内部堆栈。
- reflection 和 suggestions 仅按纯文本展示，不执行 HTML。
- AI 同意弹窗和反馈区域不记录日记正文、标签、请求体或生成内容到控制台。
- 自动化浏览器测试使用虚构用户与拦截响应，不调用真实 Gemini。

## 7. 数据保留

初始保留策略：

- 账户、日记、分析和报告：保留至用户删除对应内容或账户。
- 安全事件元数据：建议短期保留并配置 TTL；具体期限在上线地区确认后决定。
- 完成的删除任务：短期保留状态后 TTL 删除，并尽快移除 `subjectUid`。
- Cloud Logging：使用短期、明确的保留期，不包含正文。
- 备份：若启用，必须记录保留周期、加密方式和删除账户后的最长到期时间。

在备份策略确定前，不得对外承诺“所有副本即时消失”。公开文案应准确说明活动系统删除和受限备份到期机制。

## 8. 数据导出

- 需要近期认证。
- 导出以机器可读 JSON 为主，包含 schema 版本、生成时间和各数据域。
- 可选 CSV 用于日记表格，不丢失 JSON 原始导出能力。
- 文件通过认证响应直接传输，设置 `Cache-Control: no-store`。
- 不把导出文件存入公开对象存储或发送到邮箱。
- 自动化测试验证导出只包含当前用户数据。
- 阶段 2A 新增的 `journals/{uid}/entries/{entryId}` 必须纳入未来 JSON 导出；本阶段不实现导出 API。
- 中国大陆版（PostgreSQL 16 + CloudBase Auth）原始 JSON 导出实现与隔离边界见下文“中国大陆版用户原始数据导出（P1-D）”。

## 9. 单条删除与账户删除

### 单条删除

删除日记时，删除其 AI 反馈、建议结果和关联的最小安全元数据。报告若引用该记录，标记为过期并在下次查看时重新计算或提示重新生成。

### 账户删除

- 要求近期认证和明确二次确认。
- 请求后立即阻止继续使用并撤销会话。
- 后台幂等任务清理所有已知用户数据域，再删除 Firebase Auth 用户。
- 任务可重试并有失败监控。
- 完成后清除任务中的直接用户标识，任务文档按 TTL 删除。
- 不以“停用”代替删除。

删除范围至少包括：

- `accounts/{uid}` 及同意子集合
- `journals/{uid}` 及全部记录
- `analyses/{uid}` 及反馈和建议结果
- `reports/{uid}` 及报告
- `safetyEvents/{uid}` 及事件元数据
- `entitlements/{uid}`
- Firebase Authentication 用户
- 未来新增集合必须加入删除清单和自动化测试

阶段 2A 新增的 `journals/{uid}/entries/{entryId}` 已列入上述 `journals/{uid}` 删除范围；本阶段只实现单条日记删除，不实现账户删除 worker。

## 10. 开发与测试数据

- 只使用匿名、虚构人物和虚构日记。
- fixture 文本应明确标注为测试内容，不复制公开论坛或真实案例。
- 常规 CI 使用 AI fake adapter 和 SDK mock，不设置 `GEMINI_API_KEY`，不把测试日记发送到真实 Gemini。
- E2E 每个测试创建隔离用户并在结束时清理。
- Firebase Emulator 在每个 CI job 结束时销毁全部虚构测试数据；当前测试不连接真实 Firebase 项目。
- 禁止将生产数据库导出到本地排障。
- 截图、录屏和错误报告不得展示真实日记。

## 11. 第三方与供应商

上线前为 Firebase、Google Cloud 和 Gemini 建立供应商清单，确认：

- 数据处理条款和角色
- 数据存储和处理区域
- 模型输入是否用于供应商训练
- 默认和可配置保留期限
- 子处理者
- 安全事件通知机制
- 删除与导出支持

任何新分析、错误追踪或支付供应商都需要先完成数据流和最小化评审。

## 11.1 阶段 5A MVP 演示隐私说明

阶段 5A 只调整总览页、导航、空状态和演示文案，不新增个人数据字段、业务集合、第三方处理方或日志内容。总览页不会读取日记正文，也不会触发 AI Provider。

演示流程使用 Firebase Emulator、Fake Provider、SDK mock 和虚构 `example.test` 用户数据。真实 Gemini 需要手动配置并单独验证；默认本地检查、E2E 和 CI 不运行真实 Gemini 请求，不读取 `.env.local`，不需要真实 API Key。

AI 反馈、AI 计划建议和 AI 长期洞察继续保持独立 AI 数据处理同意。拒绝 AI 同意后，基础日记、历史、趋势、长期摘要和手动计划仍可使用；生成 AI 草稿前才会验证 AI 同意。AI 草稿不会自动创建计划，也不会替用户做决定。

## 12. 用户界面要求

- 同意页使用易读中文分别说明产品边界、隐私和 AI 处理。
- 设置页提供时区、地区、数据导出和删除账户入口。
- 删除账户不使用误导性按钮或人为阻碍。
- AI 内容明确标识为 AI 生成或规则模板。
- 公开安全页面不要求 Cookie 同意或付费。
- 敏感页面默认避免被共享缓存，必要时使用 `no-store`。

## 13. 上线前隐私检查

- 数据地图与实际代码、集合和第三方调用一致
- Firestore 规则为默认拒绝并有 Emulator 测试
- API 跨用户访问测试全部通过
- 日志扫描未发现日记、token 或密钥
- 导出内容完整且只属于当前用户
- 删除任务覆盖全部集合并验证 Auth 删除
- Secret Manager 和服务账号权限最小化
- 隐私、同意、备份和保留文案经过法律审阅

## 14. 阶段 4A 长期摘要与行动计划隐私说明

阶段 4A 的长期摘要为确定性按需计算，不调用真实 Gemini，不发送第三方 AI Provider，不保存完整 prompt 或 Gemini 原始输出。摘要查询只读取当前用户 `journals/{uid}/entries` 中的 `localDate`、五项数值和受控标签，不读取或复制完整日记正文。

摘要窗口使用当前账户 IANA 时区生成最近 7/14/30 个本地日期，但记录归属仍以保存时的 `localDate` 为准。缺失日期保留为空，不伪造为 0。窗口内无记录时返回 `insufficient_data`。

行动计划只保存用户明确创建或更新的手动计划和行动项，路径为 `plans/{uid}/items/{planId}` 和 `plans/{uid}/items/{planId}/actions/{actionId}`。阶段 4A 不让 AI 自动创建计划；未来如增加 AI 建议计划，必须经过用户确认后才保存，并更新本隐私说明。

未来 JSON 导出和账户删除必须覆盖 `plans/{uid}` 及全部行动项。长期摘要当前不持久化；如果未来新增 `longTermSummaries/{uid}`，也必须加入导出、删除 worker 和自动化覆盖测试。本阶段不实现导出或账户删除。

## 15. 阶段 4B-1 AI 计划建议草稿隐私说明

阶段 4B-1 的计划建议草稿是可选 AI 功能。用户拒绝 AI 数据处理说明后，日记、历史、趋势、长期摘要和手动计划仍可正常使用；生成草稿前服务端会再次验证当前 AI 数据处理说明已接受。

Provider 输入只使用长期摘要中的低风险聚合字段：窗口、记录数、五项平均值、常见标签、非识别性模式和缺失日期。服务端不会向 Provider 发送完整日记正文、完整历史条目、uid、email、Cookie、token、IP、账户资料或 Firestore 路径。

草稿保存在 `analyses/{uid}/planSuggestions/{suggestionId}`，仅包含通过本地 strict schema 和安全校验后的草稿字段。系统不保存完整 AI prompt、Gemini 原始输出、Provider 原始错误或未验证输出。输出不合规时丢弃并返回安全降级。

用户点击“保存为计划”前，AI 不会自动创建正式计划。确认保存后，服务端通过计划服务创建 `plans/{uid}/items/{planId}` 和行动项，并把草稿标记为 `accepted`。忽略草稿只把状态标记为 `dismissed`。

未来 JSON 导出和账户删除必须覆盖 `analyses/{uid}/planSuggestions`。阶段 4B-1 本身不实现导出、账户删除、真实 Gemini 计划建议 smoke test、完整 AI 长报告、支付、部署或聊天陪伴。

## 16. 阶段 4C-1 AI 长期洞察草稿隐私说明

阶段 4C-1 的长期洞察草稿是可选 AI 功能。拒绝 AI 数据处理说明后，日记、历史、趋势、长期摘要和手动计划仍可使用；生成洞察前服务端会再次验证当前 AI 数据处理说明已接受。

Provider 输入只使用长期摘要中的低风险聚合字段：`summaryWindow`、`startDate`、`endDate`、`entryCount`、五项平均值、常见标签、非识别性模式和缺失日期。服务端不会向 Provider 发送完整日记正文、完整历史记录、uid、email、Cookie、token、IP、Firestore 路径、完整账户资料、完整 prompt 或 Gemini 原始输出。

通过本地 schema 与安全校验后的洞察草稿保存到 `analyses/{uid}/longTermInsights/{insightId}`。草稿不包含完整日记正文、完整 prompt、Provider 原始错误或未验证模型输出。保存洞察只改变草稿状态为 `saved`，不会自动创建行动计划。

未来 JSON 导出和账户删除必须覆盖 `analyses/{uid}/longTermInsights`。阶段 4C-1 不实现导出、账户删除、真实 Gemini 长期洞察 smoke test、PDF 报告、付费、部署或聊天陪伴。

## PostHog 国际版 V1 独立可选分析

处理方为 PostHog EU Cloud，项目 364088；浏览器只向 EU 接收地址发送
`website_visited`、`signup_completed`、`journal_created`。
用途为基础使用量与转化统计；与基础隐私同意、AI 同意分离，默认关闭，拒绝不影响产品。
公开界面常驻“可选使用情况分析与隐私说明”，Settings 提供同栏链接。
用户允许后才加载和初始化 SDK。不补发同意前的业务事件。

属性仅有浏览器随机 UUID（不关联 Firebase 用户）、固定的禁止画像和禁止 GeoIP 标记。
无 identify/alias，无正文、标题、情绪、日记 ID、邮箱、UID、页面 URL、referrer、设备或广告属性。
接收方在网络层仍可见 IP；`$geoip_disable` 不等于网络匿名。
禁止 Replay、页面自动采集、异常、性能、热图、survey、日志及 flags 请求。

本地存储 `mindtrace.analytics.v1` 为版本化浏览器决定；
`mindtrace.analytics.id.v1` 为同意后随机标识；sessionStorage 中 visit 标记仅用于当前标签页去重。
撤回或注销清除标识和 visit 标记，中止待完成请求，不保存事件队列、不重试。
保留拒绝决定以防刷新后重新启用；可通过清除浏览器站点数据删除本地决定。
同意不是账户级同步；共享浏览器用户注销后必须重新选择。
已送达事件不因撤回自动删除。V1 无服务器集合、API 或数据库变更；
现有账户导出/删除不包含第三方浏览器事件，不能按 UID 定位该类事件。
上线前必须确认 PostHog DPA、子处理者、保留期限、删除/访问请求处理办法及适用的跨境安排。
这些事项未完成前不得将本实现视为可上线隐私政策。

### PostHog V1 阻断项修复补充

仅 POSTHOG_ENABLED=true 加 global/Firebase/Firestore/有效公开 key 才挂载，缺省关闭；.env.example 明确 false。
注销先使分析版本与内存会话失效，取消待完成 SDK 初始化，不依赖停止回调已就绪。
旧标签页不会因服务端环境变化即时停止，需撤回/注销/硬刷新；未引入远程 kill endpoint。
本次不新增 API 或数据集合。历史删除只提交设计，新增受理存储和导出/删除责任须批准后再实现。
验收为 PASS WITH BLOCKERS，完整 Firebase E2E、删除流程及后台隐私设置仍阻止上线。
详见 docs/POSTHOG_V1_REMEDIATION.md 和 docs/POSTHOG_DELETION_DESIGN.md。

### PostHog 方案 A 人工删除

浏览器同意后生成 256 位删除秘密，按版本/EU 项目域 SHA-256 派生 ID；仅 ID 发给 PostHog。原秘密本地保存，可自愿导出，撤回/注销清理；导出文件自行保管。
不关联 Firebase UID，不新增在线 API 或集合；无凭据不能根据账户恢复历史标识。共享浏览器和每次新授权的范围分别告知。
ANALYTICS_DELETION_PRIVACY_EMAIL 默认空，与普通反馈邮箱分离。未配置显示“历史分析数据删除申请暂未开放”，保持采集硬关闭；撤回不受影响。
邮箱链接不自动提交或附上秘密，人工邮箱会收到发件地址/自愿附件，需独立最小权限、工单保留和清理政策；不得写普通日志、报表或分析。
方案 A 的人工受理记录不在应用数据库，仍属于受限运营数据，需记录处理、保留和删除责任。
详细凭据格式、离线工具、模拟预览和工单见 docs/POSTHOG_MANUAL_DELETION_RUNBOOK.md；交付与阻断见 docs/POSTHOG_SCHEME_A_IMPLEMENTATION.md。继续 POSTHOG_ENABLED=false。

## 中国大陆版账户删除（P1-C，本地隔离已验 / 待云端实测）

- **双版本严格隔离**：P1-C 仅适用于中国大陆版（CloudBase Auth + PostgreSQL 16），不改动国际版 Firebase Authentication / Firestore 账户删除边界，也不覆盖国际版 PostHog 匿名浏览器事件（PostHog 当前保持 `POSTHOG_ENABLED=false`）。
- **冻结与冷静期**：用户经服务端近期认证窗口与二次确认提交删除申请后，账户立即冻结为 `deletion_requested`，同时在数据库同一事务内撤销全部 `mindtrace_auth.sessions`、物理删除 `mindtrace_auth.session_credentials`、使在途 AI 反馈失效，并由 HTTP 层立即清除会话 Cookie；30 天冷静期内且尚未被 Worker 领取前，仅允许经重新认证后通过受控函数取消。
- **物理级联覆盖与最小完成审计**：到期后经上游 CloudBase 身份删除与只读复核确认已不存在，再执行本地物理删除，覆盖 `mindtrace.accounts`、`auth_identities`、`product_consents`、`ai_processing_consents`、`journal_entries`、`mindtrace_feedback.entries`、`mindtrace_auth.sessions` 及 `session_credentials` 全部 8 张关联表；`mindtrace_deletion.tasks` 仅保留脱敏状态与时间审计且 `app_user_id` 置空，不保存邮箱、`subject`、日记正文、Token、密文或原始错误文本。
- **上线前阻断项**：非生产 CloudBase 隔离环境的 `DeleteUsers` / `DescribeUserList` 真实协议实测（Step 6B）、Keyed-HMAC tombstone（默认不启用）与完成审计记录 TTL 的产品/法务拍板均尚未完成，详见 `docs/CHINA_ACCOUNT_DELETION_DESIGN.md` §9–§10。

## 中国大陆版用户原始数据导出（P1-D）

- **双版本严格隔离**：P1-D 仅适用于中国大陆版（CloudBase Auth + PostgreSQL 16），通过 `POST /api/cn/account/export` 提供认证后的机器可读 JSON 下载，不改动国际版 Firestore 导出边界，也不包含国际版 PostHog 匿名浏览器事件（`POSTHOG_ENABLED=false`）。
- **认证、同源与状态门禁**：导出接口强制要求同源校验（Origin / `Sec-Fetch-Site`）、有效服务端会话、CSRF 校验与近期认证窗口（默认 300 秒内）；`deletion_requested` 冻结账户返回 `403 ACCOUNT_NOT_ACTIVE`，不存在账户返回 `404 ACCOUNT_NOT_FOUND`。
- **导出数据范围与最小字段白名单**：导出文档（`schemaVersion: 1`、`format: "json"`、`region: "china_mainland"`）覆盖当前用户的账户资料（`mindtrace.accounts`）、产品与 AI 处理同意记录（`mindtrace.product_consents`、`mindtrace.ai_processing_consents`）、日记记录（`mindtrace.journal_entries`）及仅限 `state = 'succeeded'` 的单条 AI 反馈结果（`mindtrace_feedback.entries`）。
- **数据库最小权限与跨用户隔离**：迁移 `0006_account_export_readonly.up.sql` 仅向 `mindtrace_app` 授予 `mindtrace_feedback.entries` 的 7 个必要列只读 `SELECT` 权限，显式排除 `operation_id`、`created_at` 及全部写权限，并启用 `FORCE ROW LEVEL SECURITY` 策略 `export_feedback_select`（限定 `app_user_id = mindtrace.current_app_user_id() AND state = 'succeeded'`）；导出仓储在 `REPEATABLE READ` 事务内通过 `mindtrace.set_local_user` 绑定服务端会话用户。
- **敏感字段禁止与无缓存传输**：序列化阶段执行严格 Schema 校验、反馈元数据白名单净化（仅保留 `sourceType`/`modelVersion`/`promptVersion`/`safetyPolicyVersion`）与禁用键名递归拦截（禁止输出 `app_user_id`、`subject`、`email`、`token`、`cookie`、`prompt`、`rawOutput`、`operation_id` 等内部/敏感字段）；响应直接以 `Content-Disposition: attachment` 传输，设置 `Cache-Control: private, no-store`、`Vary: Cookie`、`Pragma: no-cache`、`X-Content-Type-Options: nosniff`，不写入对象存储、不发邮件、不记入普通日志。

## 中国大陆版生产运行态与启动自检隐私边界（P1-E）

- **凭据域严格隔离**：Web 运行态不读取也不持有删除 Worker 的 `MINDTRACE_PG_DELETION_WORKER_*` 与腾讯云 `CLOUDBASE_CAM_SECRET_*` 凭据；独立删除 Worker 不持有 Web 会话/挑战/HMAC 密钥或 Qwen API Key。
- **脱敏自检与结构化日志**：`scripts/check-china-web-runtime.ts`、`src/server/china-runtime/web-runtime.ts` 与 `scripts/run-china-deletion-worker.ts` 仅输出脱敏运维摘要（如运行环境、Origin、PG 主机/端口/库名/TLS 开关、密钥版本号、代理模式、AI 反馈开关/模型名与错误字段代码），严禁在日志、自检输出或异常消息中回显数据库密码、32 字节密钥、CAM 密钥、Qwen API Key、Cookie、Token 或日记正文。
- **受信任代理与网络边界**：客户端 IP 解析强制要求显式配置受信任代理策略（`single-header` 白名单或 `forwarded-for` 固定跳数），拒绝盲信未声明的代理头；生产环境强制 HTTPS `APP_ORIGIN`（禁止回环地址）及 PostgreSQL TLS。
- **第三方分析硬关闭**：中国大陆版运行态配置校验强制要求 `POSTHOG_ENABLED=false` 且 `POSTHOG_PROJECT_KEY` 为空，未完成独立合规与删除闭环验收前禁止启用。
