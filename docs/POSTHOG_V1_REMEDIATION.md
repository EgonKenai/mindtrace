> 当前方案 A 已本地实现，仍为 PASS WITH BLOCKERS、保持禁用。以 [方案 A 实施报告](POSTHOG_SCHEME_A_IMPLEMENTATION.md) 和 [人工规程](POSTHOG_MANUAL_DELETION_RUNBOOK.md) 为准。现采用浏览器随机秘密的单向派生凭据，无签发后端；下文关于尚未实现或服务端签名的内容是历史设计，不代表当前交付。专用隐私邮箱未配置时不开放申请，也不允许开启采集。

# PostHog V1 阻断项修复报告

日期：2026-11-23。结论：**PASS WITH BLOCKERS**（本轮代码修复验收通过，仍不允许上线）。
默认 POSTHOG_ENABLED=false；未修改真实环境变量/凭据，未部署、推送、迁移、连接生产库或调用真实删除 API。
本报告覆盖此前 FAIL 中两个代码缺陷；完整 Firebase E2E、后台设置与历史删除落地仍为上线阻断项。

## 代码修复

1. stopAnalytics 不再依赖 SDK 已注册回调：注销入口先使生命周期版本失效、将内存会话设为停止、断开事件入口，再尽力保存 denied、清除随机 ID/visit 标记并取消在途请求。存储写入失败也不会恢复采集。
2. 用户明确允许且成功写入浏览器决定后才恢复内存会话，并再次递增版本。旧 import 即使在快速重新允许后返回也不能复用新授权。
3. startAnalytics 在 await SDK 前后、同步初始化后和最终发送白名单处检查版本、内存会话、当前挂载授权与同意状态。组件的 generation 使 Strict Mode、重挂载、快速决定和卸载时的旧工作失效。不缓冲、不补发旧事件。
4. 市场条件来自服务端解析后的挂载授权：仅精确 POSTHOG_ENABLED=true、显式 APP_MARKET=global、Firebase/Firestore 选择条件及合法公开 key 共同通过。locale/URL 不参与市场判断；不修改国内后端。
5. SDK 所有自动采集关闭与最终三事件/三属性白名单保持。SDK before_send 始终返回 null，自有 fetch 无重试队列；已发出的请求只能中止客户端等待，不能追溯删除第三方已接收事件。

服务端授权是当前页面收到的配置快照，客户端异步边界检查其是否仍属于有效挂载，**不等于每次发送实时读取服务端环境变量**。
注销定义为客户端 LogoutButton 开始调用 stopAnalytics 的时刻；未实现服务端 session 自然过期实时推送或跨设备远程注销通知。

## 真正的关闭路径与旧页面边界

- 缺省、false、空值、TRUE、1 都关闭；仅小写字符串 true 可开启。
- POSTHOG_PROJECT_KEY 仍由服务端读取并传入公共客户端 prop，不新增 NEXT_PUBLIC 变量；公开 key 不等于私密个人 API key。
- 同一隔离 Next 生产构建在七组运行时环境中启动，BUILD_ID 全程不变，证明服务端 gate 没有把开关或 key 固化为该构建的常量。
- 实际环境关闭需由另行获授权的负责人设置 false 并让应用进程读取新环境。新页面不挂载。**旧页面可能继续发送**，直至本地撤回、注销、组件卸载或硬刷新；普通共享 layout 导航不保证刷新授权。
- 全客户端即时关闭本轮未实现。可选方案 A：同源无缓存配置租约/轮询，失联默认关；新增 endpoint、生命周期和负载监控，约每活跃标签页每 30 秒一次请求，最多约 30 秒窗口，不是即时。
- 可选方案 B：同源服务端分析代理在每个事件转发前检查开关；能在服务器侧拒绝关闭后的新转发，但增加后端吞吐、限流、运维和 IP 数据流责任，不能撤销已转发事件。需单独批准；当前不新增该后端。

## 测试证据

- 分析单元：19/19（配置开关/隔离 12 项，生命周期 7 项）。延迟 loader 使用显式 Promise gate，覆盖立即注销、卸载、市场/挂载失效、快速重新允许、存储失败、最终发送边界与在途 AbortSignal。
- `node scripts/test-analytics-browser.cjs`：通过。实际 SDK 分块被网络 route 阻塞，注销或快速允许/撤回并卸载后才释放，均无新增请求；原有 StrictMode、刷新、语言切换、三事件精确白名单和敏感诱饵回归保持通过。
- `node scripts/test-analytics-runtime.mjs`：通过。隔离 Next 16.2.9 应用使用实际配置/组件源码编译一次，七次 `next start` 复用同一 BUILD_ID；已有 granted 浏览器下，true/global/firebase/firestore/虚构 key 为 1 条访问请求，false、缺省开关、cn、cloudbase、postgres、空 key 各为 0。
- 上述是最小 Next 分析集成测试，**不是完整 MindTrace/Firebase 业务 E2E 或整个仓库生产构建**。测试目录没有真实 env 文件；服务端环境采用允许名单，未导入 Firebase/Admin/数据库。PostHog 外网全部被浏览器拦截，不实际接收。
- 沙箱内本机回环返回 EACCES，运行时矩阵获本地测试执行权限后通过。脚本仅启动/停止自己的 Next 子进程；端口冲突直接失败，不杀未知服务。
- TypeScript `tsc --noEmit`：通过；全量 `pnpm lint`：通过；本轮代码及文档 Prettier 检查通过。
- 最终全量单元测试：1229 通过、2 失败，共 1231 项，78 个文件通过、1 个失败；Windows 两项既有 ACL/命名管道失败仍未改动，不归因于分析 SDK。

正常执行运行时脚本会重新构建；--reuse 仅供诊断已构建产物，不应替代最终源码重建验证。

## 历史删除设计（未实现）

见 [待批准的删除设计](POSTHOG_DELETION_DESIGN.md)：建议使用服务端生成随机 ID 与签名删除凭据，不绑定 Firebase UID；撤回立即执行，保存凭据/历史删除另行选择；受理、幂等工单、有限审计、查询凭据、失败重试和最终完成核验分开设计。
若走官方无 profile 删除路径，临时 profile 只用于已验证且批准的删除任务，不属于正常分析；个人 API key 只能在受控管理环境。此额外管理操作与新后端必须先批准。
本轮没有新增 endpoint、集合、密钥或供应商调用，不能声称历史删除功能已具备。

## 修改文件（仅本轮增量）

- src/features/analytics/events.ts、posthog.ts、consent.tsx、server-config.ts
- tests/unit/analytics.test.ts、analytics-lifecycle.test.ts（新增）
- scripts/test-analytics-browser.cjs、test-analytics-runtime.mjs（新增）
- .env.example（明确 false）
- README.md、docs/ARCHITECTURE.md、PRIVACY.md、IMPLEMENTATION_PLAN.md
- docs/POSTHOG_V1_IMPLEMENTATION.md、POSTHOG_V1_PRELAUNCH_ACCEPTANCE.md
- docs/POSTHOG_DELETION_DESIGN.md、POSTHOG_V1_REMEDIATION.md（新增）

未改国内认证/后端、数据库、迁移、Docker、SDK 版本或真实凭据。

## 遗留阻断项与人工事项

1. 删除设计待批准、实现并以非生产数据演练；用户丢失 ID/凭据后无法按账户恢复历史 ID 的限制必须写入告知。
2. Firebase Emulator 注册/产品同意/日记成功与失败分支的完整业务 E2E 未执行；此前最小方案仍适用，禁止真实日记和生产连接。
3. 负责人在 EU 项目 364088 核验公开 Token 归属、签署有效 DPA/子处理者与跨境条款、启用 Discard client IP data、单独禁用 GeoIP enrichment、确定事件保留期/清理及备份延迟、最小项目/成员/API key 权限、MFA/共享链接/外发 destinations 与 transformations。均未登录核验。
4. 完成隐私告知正式版本，不能将待确认文案作为上线政策。

非阻断但需记录：旧标签页不是实时远程 kill；统计故障会丢事件；SDK 升级需重跑白名单与网络回归；独立 Windows 工具红灯若发布流水线要求全绿仍需另外解决。

## 回滚

默认 false 保持。后续实际关闭用 POSTHOG_ENABLED=false 或空 key，加应用进程配置重载与页面硬刷新；不更改 APP_MARKET 或国内后端以达到关闭目的。
无需数据库回滚。代码回滚只撤销本轮列出的分析/测试/文档增量；涉及有既有改动的文件应逐块处理，不整体 git reset。
即使回退代码也保持分析禁用，避免重新暴露旧注销竞态。清站点数据只处理本机，不能替代历史事件删除。
