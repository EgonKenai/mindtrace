# MindTrace 实施计划

## 1. 计划约束

- 本计划最多六个开发阶段。
- 每个阶段完成后运行格式检查、严格类型检查、单元测试和该阶段相关的集成/E2E 测试。
- 未通过验收标准不得把阶段标记完成。
- 首版采用模块化单体，不增加社区、私聊、公开动态或咨询师市场。
- 规划阶段不安装依赖、不生成业务代码。
- 具体依赖版本在阶段 1 查询官方维护状态后锁定。

## 2. 阶段 1：工程基础、身份和同意

### 目标

建立可在 Windows 本地运行的 Next.js 严格 TypeScript 工程、环境配置、Firebase Emulator、简体中文国际化骨架、身份会话和首次同意流程。

### 工作范围

- Next.js、TypeScript strict、格式化、lint 和测试工具
- Firebase Auth 邮箱注册、登录、退出
- ID token 换取安全会话 Cookie；会话创建不依赖成年确认或同意状态
- `accounts` 和版本化 `consents`
- `[locale]` 路由与 `zh-CN` 消息目录
- 公共产品边界页和安全资源页骨架
- `.env.example`、`.gitignore` 和 Windows README
- CI 基础检查

### 验收标准

- Windows 按 README 可启动 Web、Auth Emulator 和 Firestore Emulator。
- `npm run format:check`、`npm run lint`、`npm run typecheck`、`npm test` 均通过。
- TypeScript 开启 strict，生产代码没有未说明的 `any`。
- 用户可注册、登录、退出；服务端验证有效 ID token 后即可创建会话，无效和过期 token 被拒绝。
- 会话创建接口不读取或要求成年确认、同意记录，因此新用户不会被阻止进入 onboarding。
- 已登录但未完成成年确认或当前版本同意的用户可访问 onboarding、设置、产品边界和安全页面。
- 未完成成年确认或当前版本同意的用户不能访问日记、趋势、AI 反馈和报告等个人页面或 API。
- 成年确认和同意记录包含各文案版本、语言和服务端时间。
- 未登录用户可访问产品边界和安全资源页。
- 仓库不包含真实密钥、服务账号 JSON 或真实日记。

## 3. 阶段 2：日记、历史和 7 天趋势

### 目标

完成不依赖 AI 的核心记录体验。

### 工作范围

- 每日记录表单和服务端 schema
- 日记创建、读取、编辑、删除
- 历史列表、详情和基础筛选/分页
- 最近 7 天趋势聚合和图表
- 用户时区与本地日期处理
- 受控生活事件标签

### 验收标准

- 合法记录可创建；越界数值、非法标签、超长文本和错误日期均由服务端拒绝。
- 同一天可创建多条记录，7 天趋势按用户时区稳定聚合。
- 历史默认按发生时间倒序，并支持打开单条详情。
- 编辑递增 `revision`；删除清理该记录已有的关联占位数据。
- 用户 A 不能通过猜测 ID 读取、编辑或删除用户 B 的记录。
- Firestore 客户端直接读写业务集合被安全规则拒绝。
- 桌面和移动视口下表单、历史和趋势无文本溢出或控件重叠。
- 单元、Emulator 集成和关键 E2E 测试通过。

### 阶段 2A：日记数据模型、服务端验证和 API

阶段 2A 只实现后端数据模型、服务端 schema、Firestore repository、service 和 `/api/v1/entries` API；不实现页面、趋势图、Gemini、AI 反馈、支付、报告、导出或账户删除。

已采用的实现细节：

- 日记正文和结构化字段保存在 `journals/{uid}/entries/{entryId}`，`uid` 始终来自服务端会话验证，不接受客户端 owner 字段。
- 生活事件标签首版为受控 ID，最多 5 个且不允许重复；中文展示名位于 `src/i18n/messages/zh-CN.ts`。
- `GET /api/v1/entries` 使用稳定游标分页，默认按 `occurredAt desc` 排序，版本 2 游标包含 `occurredAt`、`createdAt`、`entryId` 和当前用户作用域指纹；跨用户和畸形游标被拒绝。
- `POST`、`PATCH`、`DELETE` 执行同源 Origin/CSRF 防护；所有响应使用字段白名单。
- 不存在和不属于当前用户的 `entryId` 都返回同一 `NOT_FOUND` 错误，不泄露其他用户资源是否存在。
- 当前阶段新增集合 `journals/{uid}/entries` 已加入未来导出和账户删除覆盖要求；本阶段不实现导出和账户删除。

### 阶段 2B：记录、历史、详情编辑和删除页面

阶段 2B 实现 `/[locale]/today`、`/[locale]/history` 和 `/[locale]/entries/[entryId]`，复用阶段 2A 的 schema、字段定义和 API。

已采用的实现细节：

- 创建和编辑共用 `JournalEntryForm` 及字段组件；客户端校验使用共享 Zod schema，服务端仍是最终权威。
- 历史页面按 `occurredAt` 倒序加载，每页 10 条并使用 `nextCursor` 追加，不做全量读取。
- 详情页面使用统一的安全错误处理；不存在和无权访问均展示相同的不可用状态。
- 删除使用键盘可取消的原生确认对话框，确认后调用现有 DELETE API 并返回历史页面。
- 所有中文界面文本和标签名称来自 `zh-CN` locale 消息结构；浏览器不直接访问 Firestore。
- E2E 使用 Firebase Emulator 和完全虚构的数据，覆盖桌面 CRUD、未登录拦截和 360px 手机创建流程，Playwright 不启用失败重试。

### 阶段 2C：最近 7 天趋势和时区边界

阶段 2C 实现 `/[locale]/trends` 和 `GET /api/v1/trends?days=7`，继续复用阶段 2A 的日记数据与产品准入，不新增趋势数据副本或客户端 Firestore 访问。

已采用的实现细节：

- 最近日期窗口以账户当前 IANA 时区中的本地“今天”为终点，使用日期日历运算生成连续 7 个 `YYYY-MM-DD`，不直接减去 UTC 24 小时。
- 记录按保存时的 `localDate` 分组；账户时区变化不会重新解释旧记录的日期归属。
- 同一天的全部记录对五项数值分别取算术平均值，最多保留两位小数，并返回当天记录数。
- 缺失日期返回 `null` 指标和 0 条记录，不伪造数值 0。
- 趋势 repository 查询限定在当前用户和 7 日本地日期范围，只读取聚合所需字段，不读取日记正文。
- 页面包含加载、空、失败与重试状态；五项可视化同时显示文字数值，并提供完整可访问数据表。
- 单元、Firebase Emulator 集成和 E2E 覆盖跨午夜、DST、时区变化、同日多条、缺失日及 360px、768px、1280px 视口。

### 阶段 2D：安全审查、完整回归、CI 和验收收尾

阶段 2D 不增加产品功能，只审查和收紧阶段 2A、2B、2C 的授权、验证、分页、聚合、页面回归与 CI。

已采用的实现细节：

- 日记和趋势 API 的会话、当前版本同意、跨用户隔离、Origin、schema、字段白名单和安全错误格式由单元、Emulator 集成及 E2E 共同验证。
- 分页游标升级为严格版本化、用户作用域绑定格式；游标仍只承载排序键，不包含正文、标签或账户资料。
- E2E 覆盖同日第二条记录、12 条历史分页、编辑 revision、删除后历史与趋势同步、缺失日、跨用户 ID、未登录/未同意和 360px 手机 CRUD。
- GitHub Actions 保留 `quality`、`integration`，新增独立 `e2e` job；三个 job 均不登录 Firebase、不使用真实项目、Gemini、服务账号或密钥。
- CI E2E 使用 Java 21、Firebase Emulator、Playwright Chromium 和虚构数据；失败报告不包含截图、trace、正文或请求体。
- 阶段 2 详细验收依据记录在 `docs/PHASE_2_REVIEW.md`。

## 4. 阶段 3：AI 反馈、安全检测和建议闭环

### 目标

在不影响记录可靠性的前提下，提供可审计的简短 AI 反馈，并完成建议效果反馈闭环。

### 工作范围

- Gemini 服务端 adapter 与测试 fake adapter
- 确定性风险规则、独立安全分类器和风险决策引擎
- 普通反馈结构化生成与后置校验
- 受控危机响应和普通失败降级
- `entryFeedback`、`suggestionOutcomes` 和最小化 `safetyEvents`
- 编辑后的分析过期与重新生成

### 验收标准

- Gemini 密钥只在服务端读取，客户端 bundle 和网络请求中不存在密钥。
- 保存记录在 AI 超时、拒绝或不可用时仍成功。
- 安全分类和普通生成是两个独立步骤；高风险时不调用或不展示普通建议。
- 高风险、否定句、历史叙述、中英文混写和 prompt injection 回归集通过既定阈值。
- 普通反馈最多一个建议，包含不确定性表达，不含诊断、药物、因果或依赖语言。
- 不合规或无效 AI 输出从不直接展示，改用审核过的降级文案。
- 每条结果保存来源类型、生成时间、模型、prompt 和安全策略版本。
- 用户可标记建议是否尝试及 1 到 5 的帮助程度。
- 普通日志和错误追踪中不出现完整日记或完整 AI prompt。

### 阶段 3A：安全基础、领域契约与模拟 Provider

阶段 3A 已实现：

- 版本 `1` 的 `FeedbackResult`、策略决定和稳定 reason code schema；
- 中文与基础英文的确定性规则组合、否定/历史/引用语境处理，以及 fail-closed 路由；
- 固定、本地化的危机、支持和 Provider 降级响应；
- 最多 1,200 个 Unicode 字符的 note Provider 输入，且不含任何账户或资源标识；
- `AiFeedbackProvider` 抽象、AbortSignal、可配置有限超时和测试专用 Fake Provider；
- 本地输出 schema 与诊断、药物、因果、依赖、绝对保证、电话号码、HTML、敏感原文复现校验；
- `POST /api/v1/entries/[entryId]/feedback`，复用会话、当前同意、用户路径、Origin 和安全错误处理；
- `AiFeedbackRepository` 持久化接口与安全数据形状，但本阶段不写入反馈副本。

阶段 3A 明确不调用 Gemini，不实现 AI 页面、建议效果、真实模型安全分类器或反馈持久化。

### 阶段 3B：真实 Gemini Provider 接入与服务端安全验证

阶段 3B 已实现：

- 官方 `@google/genai` 2.10.0，仅由 `server-only` Gemini adapter 导入；
- 服务端 `GEMINI_API_KEY` 和 `GEMINI_MODEL` 配置，缺一时继续安全降级；
- AI feedback、AI plan suggestion 和 AI long-term insight 共用同一 server-only Gemini adapter 和服务端环境配置；
- 无状态 `models.generateContent`、AbortSignal、默认 30 秒且可有限配置的 service 超时和 429/502/503 一次有界重试；
- 严格 JSON response schema、保守生成参数和四类 `BLOCK_LOW_AND_ABOVE` safety settings；
- blocked、空候选、malformed JSON、SDK 异常及本地 schema/content policy 失败的统一安全降级；
- AI 第三方处理同意版本 `2026-06-25-v2`，与日记基础准入分离；
- `POST /api/v1/account/ai-consent` 更新接受/拒绝决定，`GET /api/v1/account` 返回当前 AI 同意状态；
- SDK mock/Fake Provider 测试，不在本地常规检查或 CI 调用真实 Gemini。

阶段 3B 不实现最终反馈页面、独立模型安全分类器、反馈持久化、建议结果闭环或阶段 3C。真实 key、真实请求和预发布人工抽样仍是上线前受控验证事项。

### 阶段 3C：独立同意界面、反馈界面与本地验收

阶段 3C 已实现：

- `/zh-CN/entries/[entryId]` 的按需 AI 反馈区域；
- 第一次生成前读取服务端 AI 同意状态，并通过独立原生对话框接受或拒绝；
- 拒绝 AI 后不调用反馈 API，日记、历史和趋势继续可用；
- 正常、crisis、supportive、safe fallback、Provider 未配置、超时、限流和通用失败展示；
- reflection、suggestions 和 disclaimer 仅按纯文本渲染，并始终显示非医疗边界；
- 请求进行中禁用重复提交，结果只存在当前页面内存；
- Fake Provider、SDK mock 和浏览器网络拦截测试，不使用真实 key 或真实 Gemini 请求；
- 360px、768px、1280px 响应式与可访问状态回归。

阶段 3C 不实现反馈持久化、建议结果闭环、独立模型安全分类器、支付、报告、导出或账户删除。真实 Gemini 冒烟测试尚未验证。

## 5. 阶段 4：30 天报告、测试权益和 Billing 接口

### 目标

完成第一版付费能力，但不接入真实支付。

### 工作范围

- `BillingProvider` 接口和 `TestBillingProvider`
- `featureFlags` 与 `entitlements`
- 30 天确定性统计聚合
- 报告结构化生成、安全校验和幂等任务
- 报告页面、数据不足状态和个人应对卡片

### 验收标准

- 关闭功能开关时，所有用户均不能从 API 生成报告。
- 无有效权益时，即使直接调用 API 也返回明确的无权限结果。
- 测试账户可通过受控 fixture 或管理脚本获得权益，不需要真实付款。
- 少于 14 个记录日时返回 `insufficient_data`，不生成强推断。
- 报告统计仅使用当前用户最近 30 个本地日期的数据。
- 相关性由服务端计算并标记样本数，文案明确相关性不等于因果。
- 报告包含规定章节，三个目标均为低风险，个人应对卡片不冒充危机计划。
- 相同周期重复请求幂等，不创建重复报告。
- Billing adapter 可被未来真实 provider 替换，报告 service 不依赖测试实现细节。

## 6. 阶段 5：导出、永久删除和隐私加固

### 阶段 5A：MVP 体验打磨与演示准备

阶段 5A 在不新增后端能力的前提下，完成 MVP 信息架构、总览页、演示路径、中文状态文案、轻量 UI 统一和 E2E 演示回归。

本阶段已定义的范围：

- `/zh-CN` 成为登录且完成基础同意后的总览页，展示“记录今天、历史、趋势、长期摘要、计划、AI 可选草稿”的演示顺序。
- 主导航新增“总览”入口，保留 today、history、trends、long-term、plans、settings 和公开安全页面。
- 空状态、错误状态和 AI 安全提示强调下一步行动，例如先记录几天日记、AI 仅供反思参考、AI 不自动保存计划。
- README 增加 demo flow，说明测试数据、Fake Provider/SDK mock、真实 Gemini 手动配置和默认不运行真实请求。
- E2E 增加 MVP demo path：基础 onboarding、创建虚构日记、进入 today/history/trends/long-term/plans、创建手动计划、看到 AI 入口和未 AI 同意提示、360px 手机流程，以及 360px/768px/1280px 无整页横向溢出。

本阶段明确不做：真实 Gemini 长报告 smoke test、PDF 报告、付费订阅、部署、邮件通知、聊天陪伴、医疗诊断、自动危机干预、自动创建计划、新数据库大迁移或阶段 5B/5C/6。

### 阶段 5B：演示材料、作品集说明和提交准备

阶段 5B 只整理项目展示材料和提交说明，不新增业务功能、API、数据结构、付费、部署或真实 Gemini 调用。

本阶段已定义的范围：

- 优化 `README.md`，让第一次打开项目的人能快速理解产品定位、核心功能、技术栈、AI 安全边界、本地运行、测试、MVP 演示路径、当前阶段和后续路线图。
- 新增 `docs/PROJECT_OVERVIEW.md`，作为 GitHub、作品集、Hackathon 或 XPRIZE 提交时的一页式项目说明。
- 新增 `docs/DEMO_GUIDE.md`，记录本地启动、注册/登录、基础同意、日记、历史、趋势、长期摘要、手动计划、AI 入口、安全说明和 Fake Provider/真实 Gemini 区别。
- 新增 `docs/PORTFOLIO_NOTES.md`，用于求职或面试时说明个人 MVP 定位、负责模块、技术栈、难点、测试与 CI、安全隐私设计和后续优化。
- 更新 `docs/PHASE_5_REVIEW.md`，记录阶段 5B 已完成项、尚未验证项和明确不适用范围。

本阶段明确不做：部署、付费、PDF 报告、真实 Gemini 批量调用、账号删除、邮件通知、医疗诊断、自动危机干预或新的产品功能。

### 阶段 5C：最终演示检查与提交包装

阶段 5C 只完成最终演示检查、提交摘要和作品集包装，不新增业务功能、API、数据结构、付费、部署、真实 Gemini 调用或医疗能力。

本阶段已定义的范围：

- 新增 `docs/FINAL_DEMO_CHECKLIST.md`，覆盖本地运行前检查、环境依赖、开发服务器、注册/同意、日记、趋势、长期摘要、手动计划、AI 入口、隐私安全说明、360px 移动端检查、常见评审问题和当前未完成事项。
- 新增 `docs/SUBMISSION_SUMMARY.md`，用于 Hackathon、XPRIZE 风格提交、GitHub 项目展示和作品集摘要，说明项目名称、目标用户、核心功能、AI 使用方式、安全边界、隐私设计、技术栈、测试与 CI、当前完成度和路线图。
- 更新 `docs/PORTFOLIO_NOTES.md`，加入中英文 3 行版本、中英文简历 bullet、60 秒面试讲解稿、技术亮点讲解稿和 AI 安全设计讲解稿。
- 最终校对 `README.md` 与展示材料链接，确保不声称已部署、已商业化、具备医疗诊断能力或默认运行真实 Gemini。
- 更新 `docs/PHASE_5_REVIEW.md`，记录阶段 5C 验收、未验证项和不适用范围。

本阶段明确不做：部署、付费、PDF 报告、真实 Gemini 批量调用、账号删除、邮件通知、医疗诊断、自动危机干预、新的大功能开发或阶段 6。

### 阶段 6A：Demo assets / 截图录屏素材准备

阶段 6A 只准备展示素材计划和提交草稿，不新增业务功能、API、数据结构、付费、部署、真实 Gemini 调用或医疗能力。

本阶段已定义的范围：

- 新增 `docs/SCREENSHOT_PLAN.md`，列出登录/注册、onboarding、总览、今日记录、历史、趋势、长期摘要、手动计划、AI 入口、安全说明和 360px/768px/1280px 视口的手动截图建议、文件名、尺寸、测试数据需求与隐私注意事项。
- 新增 `docs/VIDEO_SCRIPT.md`，提供 30 秒、90 秒和 3 分钟录屏脚本，中英文旁白稿，以及哪些 AI 功能只展示入口、不运行真实 Gemini。
- 新增 `docs/HACKATHON_SUBMISSION_DRAFT.md`，提供英文为主的提交材料草稿，覆盖 problem、solution、target users、AI usage、privacy/safety、tech stack、testing、MVP status 和 roadmap。
- 更新 `README.md`、`docs/PROJECT_OVERVIEW.md` 和 `docs/PORTFOLIO_NOTES.md`，加入截图/视频占位路径、demo assets 链接、作品集短句和面试回答要点。
- 新增 `assets/README.md`、`assets/screenshots/README.md` 和 `assets/video/README.md`，说明这些目录仅用于后续手动放置经过隐私检查的真实截图和录屏。
- 新增 `docs/PHASE_6_REVIEW.md`，记录阶段 6A 已完成项、尚未验证项和不适用范围。

本阶段明确不做：部署、付费、PDF 报告、真实 Gemini 批量调用、账号删除、邮件通知、医疗诊断、自动危机干预、真实截图生成、真实视频录制、新的大功能开发或阶段 6B。

### 目标

完成用户数据控制和可验证的账户生命周期。

### 工作范围

- JSON 原始数据导出和可选 CSV
- 近期认证
- 单条记录完整级联删除
- Cloud Tasks 驱动的幂等账户删除
- 日志脱敏、TTL、缓存头和最小权限审查
- 虚构 fixtures 与数据泄漏测试

### 验收标准

- 导出要求近期认证，并只包含当前用户账户、同意、日记、分析、结果和报告。
- 导出响应使用 `no-store`，服务器不留下公开临时文件。
- 删除账户后立即失去产品访问；可重试 worker 清理所有已知数据域和 Auth 用户。
- 删除任务中途失败后重试可完成，不产生恢复账户或孤儿数据。
- 新增集合必须通过“删除覆盖清单”测试，否则 CI 失败。
- 日志扫描测试不发现日记原文、token、Cookie、API key 或完整 AI prompt。
- 开发、测试、预发布和生产配置明确隔离。
- 隐私页和设置页准确说明导出、删除、AI 处理和已知备份限制。

## 7. 阶段 6：发布质量、可观测性和 Cloud Run 部署

### 目标

完成上线前的安全、质量、无障碍、性能和部署验证。

### 工作范围

- Cloud Run、Secret Manager、Cloud Tasks 和服务账号配置
- 预发布/生产环境隔离
- 结构化监控、告警和成本保护
- 全量 E2E、移动端、无障碍和错误恢复测试
- 安全与隐私上线检查
- 运维手册和回滚说明

### 验收标准

- 预发布环境可从干净仓库构建和部署，密钥不进入镜像或客户端。
- 健康检查、AI 超时、任务重试和错误降级可观测。
- API 错误率、AI 失败率、删除失败、任务积压和异常安全分支有告警。
- 关键用户路径在主流桌面和移动视口通过 E2E。
- 键盘操作、表单标签、焦点、对比度和错误提示通过基础无障碍检查。
- 跨用户访问、CSRF、会话固定、输入注入和速率限制检查通过。
- 生产使用独立 GCP/Firebase 项目和最小权限服务账号。
- 产品边界、危机资源、隐私文案和安全阈值已完成所需专业/法律审阅。
- 发布清单、回滚步骤、数据删除故障处理和模型回归流程有文档。

## 8. 预计页面

路由以 `/{locale}` 开头，首版 locale 为 `zh-CN`。

| 路由                        | 页面                           | 访问                 |
| --------------------------- | ------------------------------ | -------------------- |
| `/zh-CN`                    | 根据会话跳转到今日记录或登录   | 公开                 |
| `/zh-CN/login`              | 登录                           | 公开                 |
| `/zh-CN/register`           | 注册与成年确认入口             | 公开                 |
| `/zh-CN/onboarding/consent` | 成年确认、隐私和产品边界       | 已登录，不要求已同意 |
| `/zh-CN/today`              | 创建记录                       | 已同意               |
| `/zh-CN/history`            | 历史记录列表                   | 已同意               |
| `/zh-CN/entries/[entryId]`  | 详情、编辑、删除、按需 AI 反馈 | 所有者               |
| `/zh-CN/trends`             | 最近 7 天趋势                  | 已同意               |
| `/zh-CN/reports/30-day`     | 30 天报告与数据不足状态        | 已同意且有权益       |
| `/zh-CN/settings`           | 语言、时区、地区、账户设置     | 已登录               |
| `/zh-CN/settings/data`      | 导出和永久删除                 | 近期认证             |
| `/zh-CN/product-boundary`   | 产品能力和非医疗声明           | 公开                 |
| `/zh-CN/safety`             | 危机与安全资源                 | 公开且免费           |

## 9. 预计 API

所有个人 API 使用 `/api/v1`，从会话取得 `uid`。

| 方法与路径                                  | 用途                                          |
| ------------------------------------------- | --------------------------------------------- |
| `POST /api/v1/auth/session`                 | 只验证 ID token 并换取会话 Cookie，不检查同意 |
| `DELETE /api/v1/auth/session`               | 登出并清除会话                                |
| `GET /api/v1/account`                       | 当前账户和偏好                                |
| `PATCH /api/v1/account`                     | 修改允许的偏好                                |
| `POST /api/v1/account/consents`             | 接受当前版本文案                              |
| `POST /api/v1/account/ai-consent`           | 独立接受或拒绝当前 AI 第三方处理说明          |
| `GET /api/v1/entries`                       | 分页读取历史                                  |
| `POST /api/v1/entries`                      | 创建记录（阶段 2A 不创建 AI 分析占位）        |
| `GET /api/v1/entries/[entryId]`             | 获取记录详情                                  |
| `PATCH /api/v1/entries/[entryId]`           | 编辑自己的记录                                |
| `DELETE /api/v1/entries/[entryId]`          | 删除记录及关联数据                            |
| `POST /api/v1/entries/[entryId]/feedback`   | 阶段 3A 安全路由与反馈骨架；当前不持久化      |
| `PUT /api/v1/feedback/[feedbackId]/outcome` | 更新建议尝试结果                              |
| `GET /api/v1/trends?days=7`                 | 获取受控趋势聚合                              |
| `GET /api/v1/reports/30-day`                | 获取当前周期报告状态/内容                     |
| `POST /api/v1/reports/30-day`               | 检查权益并幂等生成报告                        |
| `GET /api/v1/account/export?format=json`    | 下载原始数据                                  |
| `POST /api/v1/account/deletion`             | 近期认证后请求永久删除                        |
| `POST /api/internal/tasks/delete-account`   | Cloud Tasks 调用的删除 worker                 |
| `POST /api/internal/tasks/generate-report`  | 可选的报告生成 worker                         |
| `GET /api/public/safety-resources`          | 获取公开地区安全资源                          |

内部任务端点必须校验 Cloud Tasks/OIDC 身份，不能只依赖不可见 URL。

## 10. 预计 Firestore 集合

| 集合路径                                        | 数据域             |
| ----------------------------------------------- | ------------------ |
| `accounts/{uid}`                                | 账户偏好和状态     |
| `accounts/{uid}/consents/{consentId}`           | 版本化同意         |
| `journals/{uid}/entries/{entryId}`              | 原始记录           |
| `analyses/{uid}/entryFeedback/{feedbackId}`     | AI 反馈            |
| `analyses/{uid}/suggestionOutcomes/{outcomeId}` | 建议执行与效果     |
| `reports/{uid}/monthly/{reportId}`              | 30 天报告          |
| `entitlements/{uid}`                            | 测试或未来付费权益 |
| `featureFlags/{flagKey}`                        | 全局功能开关       |
| `safetyEvents/{uid}/events/{eventId}`           | 最小化安全审计     |
| `deletionJobs/{jobId}`                          | 可重试删除任务     |
| `publicConfig/safetyResources` 或受控子集合     | 公开安全资源配置   |

## 11. 关键测试矩阵

| 范围 | 必测场景                                        |
| ---- | ----------------------------------------------- |
| 认证 | 过期 token、伪造 uid、退出、近期认证            |
| 授权 | 跨用户读写删、直接 Firestore 访问、内部任务伪造 |
| 验证 | 数值边界、超长文本、非法标签、未知字段          |
| 日期 | 时区切换、夏令时、同日多条、7/30 天边界         |
| AI   | 超时、无效 JSON、违规语言、过期 revision、幂等  |
| 安全 | 高风险、否定语境、引用、混合语言、检测器冲突    |
| 报告 | 数据不足、无权益、开关关闭、重复请求、样本阈值  |
| 隐私 | 日志泄漏、导出越权、删除遗漏、fixture 真实性    |
| UI   | 移动端、键盘、错误状态、加载状态、无 AI 状态    |

## 12. 关键风险登记

| 风险                                      | 影响                                     | 当前缓解措施                                                | 上线门槛                     |
| ----------------------------------------- | ---------------------------------------- | ----------------------------------------------------------- | ---------------------------- |
| 高风险内容漏检或误检                      | 可能延误安全信息，或不必要地中断普通体验 | 规则扫描、独立分类器、保守决策、受控模板、回归语料          | 专业审阅阈值、文案和测试结果 |
| AI 输出诊断、药物或因果语言               | 对用户造成误导或伤害                     | 严格 prompt、结构 schema、后置策略校验、失败丢弃            | 安全回归集和人工抽样通过     |
| 用户对 AI 形成过度依赖                    | 偏离记录工具定位                         | 非聊天式短反馈、单一建议、边界常驻、禁止依赖语言            | UX 与文案审阅通过            |
| 日记正文进入日志或第三方工具              | 高敏感数据泄露                           | 默认不记录正文、日志字段白名单、泄漏扫描测试                | 预发布日志抽查无正文和密钥   |
| Admin SDK 绕过 Firestore Rules 后发生越权 | 跨用户数据暴露或修改                     | 固定用户路径、service 授权、deny-all 客户端规则、跨用户测试 | 全部授权测试通过             |
| Gemini 数据处理区域或条款不符合上线要求   | 无法在目标地区合规运营                   | 最小化输入、版本化同意、供应商评审、环境隔离                | 首发地区和供应商条款明确     |
| 危机资源过期或地区不匹配                  | 用户获得不可用信息                       | 地区化配置、核验日期、责任人和通用紧急服务提示              | 首发地区资源已核验           |
| 小样本相关性被误读为结论                  | 报告误导用户                             | 14 天门槛、样本数展示、确定性统计、非因果文案               | 报告统计与文案审阅通过       |
| AI 延迟、配额或成本失控                   | 记录流程变慢或服务不可用                 | 记录与 AI 解耦、超时降级、速率限制、用量监控                | 压测、预算告警和降级演练通过 |
| 删除任务部分失败或遗漏新集合              | 用户数据残留                             | 幂等 Cloud Task、固定删除清单、集合覆盖测试、失败告警       | 端到端删除和重试测试通过     |
| 时区和夏令时导致趋势错误                  | 日、7 天和 30 天统计不可信               | IANA 时区、保存时区快照、本地日期键、边界测试               | 日期测试矩阵通过             |
| 正式运营地区规则不明确                    | 隐私、成年确认和产品声明不适用           | 暂不锁定地区特定承诺，保留配置和版本化文案                  | 法律审阅和首发地区决策完成   |

## 13. 非阻塞决策与待确认项

已采用的合理假设：

- 邮箱密码为首版登录方式。
- 同一天允许多次记录。
- 30 天报告至少需要 14 个记录日。
- 国家/地区由用户选择，不使用精确定位。
- AI 反馈默认开启，并在首次同意时清楚说明第三方处理。
- 首版导出 JSON，CSV 视阶段 5 工作量增加。
- 账户删除使用 Cloud Tasks 保证可重试。

上线前需要确认但当前不阻塞：

- 首发国家/地区和成年年龄文案
- 数据驻留、备份保留和供应商条款
- 危机资源清单及复核责任人
- 安全阈值与文案的专业审阅方式
- 真实支付供应商、价格和退款规则
- 是否允许用户关闭 AI 并继续只做手动记录

## 14. 阶段 4A：长期摘要与行动计划基础结构

阶段 4A 已建立确定性的 7/14/30 天长期摘要、手动行动计划和最小可验证 UI。本阶段不调用真实 Gemini，不实现完整 AI 长报告、AI 自动创建计划、30 天 PDF、付费订阅、部署、邮件通知、聊天陪伴、医疗诊断或自动危机干预。

已实现：

- `GET /api/v1/long-term/summary?window=7|14|30`：从服务端会话取得 `uid`，复用产品准入，按当前账户时区生成窗口，按记录保存时的 `localDate` 聚合。窗口内无记录时返回 `insufficient_data`；平均值为 `null`，缺失日期不显示为 0。
- `GET/POST/PATCH/DELETE /api/v1/plans` 和行动项 API：计划保存在 `plans/{uid}/items/{planId}`，行动项保存在 `plans/{uid}/items/{planId}/actions/{actionId}`。请求体不接受 `uid`、`ownerId`、`createdAt`、`updatedAt` 或其他服务端字段。
- `/zh-CN/long-term`：7/14/30 天切换、数据不足状态、平均值、常见标签、简短非诊断性模式和缺失日期表。
- `/zh-CN/plans`：查看计划列表、创建手动计划、修改状态、添加行动项和标记完成。
- Firestore rules 继续 deny-by-default，Emulator rules 测试覆盖 `longTermSummaries`、`plans` 和行动项直连拒绝。

摘要当前按需计算，不持久化副本；repository 不读取日记正文，摘要不保存完整 prompt 或 Gemini 原始输出。行动计划当前只支持用户手动创建，未来若加入 AI 建议计划，必须先经过独立安全评审和用户确认后才可保存。

阶段 4A 新增页面：

- `/zh-CN/long-term`
- `/zh-CN/plans`

阶段 4A 新增 API：

- `GET /api/v1/long-term/summary?window=7|14|30`
- `GET /api/v1/plans`
- `POST /api/v1/plans`
- `PATCH /api/v1/plans/[planId]`
- `DELETE /api/v1/plans/[planId]`
- `POST /api/v1/plans/[planId]/actions`
- `PATCH /api/v1/plans/[planId]/actions/[actionId]`

阶段 4A 新增集合覆盖：

- `plans/{uid}/items/{planId}`
- `plans/{uid}/items/{planId}/actions/{actionId}`
- `longTermSummaries/{uid}` 仅作为未来可能持久化的规则覆盖路径；当前摘要不持久化。

### 阶段 4B-1：AI 辅助计划建议草稿

阶段 4B-1 已建立基于 4A 长期摘要的 AI 计划建议草稿能力，但不实现完整 AI 长报告、AI 自动创建计划、真实 Gemini 计划建议 smoke test、支付、部署、聊天陪伴、医疗诊断或阶段 4C/5/6。

已实现：

- `POST /api/v1/plans/suggestions`：生成计划建议草稿。服务端从 session 取得 uid，复用产品准入和 AI 独立同意；数据不足、未同意或安全路由阻断时 Provider 调用数为 0。
- `GET /api/v1/plans/suggestions`：列出当前用户自己的草稿。
- `POST /api/v1/plans/suggestions/[suggestionId]/accept`：用户确认后把 `draft` 草稿保存为 `sourceType: "ai_suggested"` 的正式计划和行动项。
- `POST /api/v1/plans/suggestions/[suggestionId]/dismiss`：用户忽略自己的草稿。
- `/zh-CN/plans` 最小 UI：生成草稿、AI 同意缺失、数据不足、安全降级、保存为计划和忽略建议。
- `analyses/{uid}/planSuggestions/{suggestionId}`：保存通过本地 strict schema 和安全校验后的草稿，不保存完整日记正文、完整 prompt 或 Gemini 原始输出。

Provider 输入最小化为长期摘要统计字段、常见标签、非识别性模式和缺失日期；不得包含 uid、email、Cookie、token、IP、Firestore 路径、完整日记正文或完整历史条目。Provider 输出必须使用低风险、非诊断性措辞；不合规输出整体丢弃并返回安全降级。

### 阶段 4C-1：AI 长期洞察报告草稿

阶段 4C-1 建立基于 7/14/30 天长期摘要的 AI 长期洞察草稿能力，但不实现完整 AI 长报告、PDF、付费、部署、聊天陪伴、医疗诊断、自动危机干预或自动创建计划。

已实现：

- `POST /api/v1/long-term/insights`：生成长期洞察草稿。服务端从 session 获取 uid，复用产品准入、AI 独立同意、长期摘要、Provider 超时、strict schema 和输出安全校验。数据不足、未 AI 同意或高风险安全路由均不会调用 Provider。
- `GET /api/v1/long-term/insights`：列出当前用户自己的洞察草稿。
- `GET /api/v1/long-term/insights/[insightId]`：读取当前用户自己的洞察草稿。
- `POST /api/v1/long-term/insights/[insightId]/save`：只把 `draft` 洞察标记为 `saved`，不自动创建计划。
- `POST /api/v1/long-term/insights/[insightId]/dismiss`：只把 `draft` 洞察标记为 `dismissed`。
- `/zh-CN/long-term` 最小 UI：生成、AI 同意缺失、数据不足、安全降级、保存、忽略和历史列表。
- `analyses/{uid}/longTermInsights/{insightId}`：保存通过本地校验后的草稿结构，不保存完整日记正文、完整 prompt、Gemini 原始输出或 Provider 原始错误。

Provider 输入最小化为长期摘要聚合字段：窗口、日期范围、记录数、五项平均值、常见标签、非识别性模式和缺失日期；不得包含完整 note、完整历史记录、uid、email、Cookie、token、IP、Firestore 路径或完整账户资料。自动化测试仅使用 Fake Provider 和浏览器 mock，不运行真实 Gemini。

## 验收补充：国际版 PostHog V1（本地待审核）

独立分析同意默认关闭；仅显式 global + Firebase/Firestore + 有效公开 key 时挂载。
事件和属性在最终发送边界重建白名单；无历史补发、账户关联或自动采集。
已执行本地类型、分析单元、真实 SDK + React StrictMode 浏览器拦截回归。
全量测试中既有 Windows 工具测试失败和上线前供应商确认项见 POSTHOG_V1_IMPLEMENTATION.md。
本阶段不连接生产库、不迁移、不推送、不创建 PR、不部署。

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
