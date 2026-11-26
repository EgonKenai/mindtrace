> 当前方案 A 已本地实现，仍为 PASS WITH BLOCKERS、保持禁用。以 [方案 A 实施报告](POSTHOG_SCHEME_A_IMPLEMENTATION.md) 和 [人工规程](POSTHOG_MANUAL_DELETION_RUNBOOK.md) 为准。现采用浏览器随机秘密的单向派生凭据，无签发后端；下文关于尚未实现或服务端签名的内容是历史设计，不代表当前交付。专用隐私邮箱未配置时不开放申请，也不允许开启采集。

> 最新状态（2026-11-23）：**PASS WITH BLOCKERS**，保持禁用，不部署。注销初始化竞态和 POSTHOG_ENABLED 开关已修复；最新测试、边界及回滚以 [修复报告](POSTHOG_V1_REMEDIATION.md) 为准。删除流程仅提交 [待批准设计](POSTHOG_DELETION_DESIGN.md)，未扩展后端。下文保留修复前验收历史，旧 FAIL/开关无效/注销竞态描述不代表当前代码状态。

# PostHog V1 本地实施报告

状态：代码已实现，未上线。2026-11-23 上线前验收结论：**FAIL**，保持关闭。Project 364088 / EU Cloud。

最新证据与人工核验清单见 [上线前验收报告](POSTHOG_V1_PRELAUNCH_ACCEPTANCE.md)。
本轮仅检查、本地测试和文档更新，未修复产品代码。发现 POSTHOG_ENABLED=false 不生效、SDK 初始化期间注销存在竞态；匿名历史删除缺少用户可用的标识/受理方案。
完整 lint 本轮已通过；下文旧 lint 错误仅为首轮历史记录。
公开 Project API key 尚未提供，`.env.example` 仅为空占位；不会把 Project ID 当成 key。
没有读取真实环境文件或连接生产数据库，没有迁移、线上变量修改、推送、PR 或部署。
当前工作区原本有大量国内版改动；本次保留它们。
此前只读预检报告未在仓库找到，本次以批准消息为实施依据。

## 行为与数据流

- 服务端 `analyticsConfig` 仅在 APP_MARKET=global、AUTH_PROVIDER 为 firebase（缺省值）、DATA_BACKEND 为 firestore（缺省值）、公开 key 合法时返回配置。locale/URL 不参与市场推断。国内路由没有挂载组件。
- Locale layout 常驻独立分析隐私说明和同等按钮，Settings 链接直接定位该栏。默认关闭，不影响产品/AI 同意和安全资源。
- 允许后动态加载 posthog-js 1.453.2；配置经安装版本真实类型编译验证，参考官方 https://posthog.com/docs/libraries/js/reference 及本地 SDK 类型、remote-config 和 capture 源码。
- 使用 before_send 最终边界丢弃所有 SDK 发送，受控 fetch 仅重建三个事件和 distinct_id、$process_person_profile=false、$geoip_disable=true。不接受调用方属性。API key 是传输所需公开项目凭据。
- SDK 所有自动采集、Replay、异常、性能、热图、dead clicks、survey、conversations、product tours、web experiments、外部依赖、flags、工具栏指标关闭；person_profiles=never。无日志采集调用。
- opt_in_capturing({captureEventName:false})，无第四种 opt-in 事件。SDK 无发送/重试队列；fetch 不重试、不带 Cookie、无 Referer，无业务数据日志。
- website_visited 每标签页同意期间仅一次；刷新、Strict Mode 和语言重新挂载不重复。撤回清除 visit 标记后重新允许只记录当前新访问，不补发业务事件。
- 注册在 Firebase 注册及服务端会话成功后记录一次；日记仅 POST 成功解析后记录一次，编辑/读取不记录。按钮提交状态和成功调用位置防止渲染重复事件。服务端若实际创建多条记录，每条成功均算独立创建；未新增业务幂等协议。
- SDK 初始化完成后的正常注销先撤销本浏览器允许决定、停止捕获并清除随机标识（初始化期间注销存在竞态，见最新验收）；重新登录需重新选择。撤回立即关闭内存发送入口、中止待完成请求、清除标识与去重存储；保留拒绝决定。跨标签页通过 storage 事件同步。
- SDK 网络/加载错误吞掉，不影响业务。存储不可用时默认不初始化。第三方已收到请求不能用 AbortController 追溯撤销。

## 本次修改文件清单

新增：

- src/features/analytics/server-config.ts
- src/features/analytics/events.ts
- src/features/analytics/posthog.ts
- src/features/analytics/consent.tsx
- tests/unit/analytics.test.ts
- scripts/test-analytics-browser.cjs
- docs/POSTHOG_V1_IMPLEMENTATION.md

增量修改（包含既有改动的文件只增补本功能）：

- src/app/[locale]/layout.tsx
- src/app/[locale]/(session)/settings/page.tsx
- src/features/auth/components/auth-form.tsx
- src/features/auth/components/logout-button.tsx
- src/features/journal/journal-api.ts
- src/i18n/messages/en.ts、zh-CN.ts
- package.json、pnpm-lock.yaml、pnpm-workspace.yaml（新增 SDK、锁文件与禁止 core-js 安装脚本；未运行该脚本）
- .env.example、README.md
- docs/ARCHITECTURE.md、PRIVACY.md、IMPLEMENTATION_PLAN.md

未改国内认证、数据库、迁移或 Docker 文件。SDK 安装引起锁文件传递依赖解析更新，审核应检查锁文件差异。

## 本地验证结果

- TypeScript strict `tsc --noEmit`：通过。
- 新增分析单元测试：7/7 通过，包含缺省关闭、国内市场、错误后端、无效 key、正常配置、故障隔离与 SDK 配置。
- 本次代码 ESLint：通过；本次代码 Prettier：通过。
- 全量 `pnpm test`：1210 通过 / 2 失败；76 个测试文件通过 / 1 失败。失败位于未修改的 postgres-v2-tools.test.ts：V2_ACL_REJECTED、OFFLINE_PIPE_TIMEOUT，涉及 Windows 本地 ACL/DPAPI/命名管道。
- 全量 `pnpm lint`：现有 tests/fixtures/v2-process-child.cjs 第 2 行 require 被禁止；本次未修改该 fixture。
- `node scripts/test-analytics-browser.cjs`：通过。本机 Chrome、真实 SDK、React StrictMode，所有网络由 Playwright 拦截，无请求发到 PostHog；覆盖未同意、拒绝、撤回、三个白名单事件、未知事件拦截、敏感 URL/DOM 诱饵、属性精确白名单、语言重挂载、刷新、重新同意、注销和随机标识清理。
- 浏览器脚本使用匿名虚构 key 和数据，不访问 Firebase。国内禁挂载由服务端门控测试验证；未运行完整国内认证应用和 Firebase Emulator 注册/日记 E2E。注册/日记成功事件位置经过代码检查，浏览器验证了同一发送入口。
- 未运行真实项目接收测试、Firebase 集成测试或生产构建/部署，不宣称已在 PostHog 控制台收到事件。

## 审核与遗留事项

1. 需要 EU 项目公开 Project API key（phc\_...）。不能使用私密个人 key；不得将 Project ID 当作 key。当前保持禁用。
2. 上线前确认 PostHog DPA、子处理者、保留期限、数据访问/删除请求处理及跨境安排。界面明确提示这些事项待确认；本地说明不是完成法律审核的政策。
3. 随机浏览器标识不等于匿名；网络接收方仍见 IP。geoip_disable 只禁止位置解析。已接收第三方事件不随账户导出/删除自动处理；无 UID 关联，因此不能按账户定位。无新增数据库集合。
4. 本地决定不是服务端账户同意审计；共享浏览器通过注销清除允许决定避免复用。不提供跨设备同步。
5. 受控 transport 是定制发送边界，后续升级 SDK 必须重跑网络测试；网络故障事件直接丢弃，不保证统计完整。
6. 全量测试和 lint 仍有上述既有阻塞；完整注册/创建与国内页面端到端回归仍是上线前检查项。

## 回滚

无需数据库回滚。POSTHOG_ENABLED=false 当前无效。首先移除/留空 POSTHOG_PROJECT_KEY，并让应用进程重新读取环境，可使新请求服务端不挂载组件（不改变 APP_MARKET 或认证配置）。
当前已打开的页面需重新加载才能接收服务端禁用决定；已加载客户端可立即在同意栏撤回。
代码回滚仅移除本报告列出的新增文件和各文件中的 analytics 增量、posthog-js 依赖及对应锁文件/构建策略增量。
不得 `git reset --hard` 或整体还原包含国内版未提交改动的文件。SDK 无持久化事件队列；浏览器决定/标识可通过清除站点数据移除。

## 最新验收覆盖旧结论

以 POSTHOG_V1_PRELAUNCH_ACCEPTANCE.md 为准：首轮 7/7 与浏览器 PASS 不包含初始化注销竞态、false 总开关或完整 Firebase 业务闭环。Windows 两项失败本轮可独立复现，与分析执行路径无关；当前全量 lint 已通过。匿名模式历史删除并非不可实现，但现产品缺少清除浏览器 ID 后定位历史事件的可操作方案；不能承诺撤回或账户删除自动清除 PostHog。
