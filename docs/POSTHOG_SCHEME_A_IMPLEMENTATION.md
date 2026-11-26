# PostHog 方案 A 实施报告

结论：PASS WITH BLOCKERS。POSTHOG_ENABLED=false，专用隐私邮箱默认留空，未部署。
新增的是浏览器删除能力凭据、离线核验及模拟删除工作流；没有在线受理后端、数据库集合、真实 API transport、个人 API Key 或真实删除调用。

## 交付

凭据为严格版本化 JSON：kind、version=1、project=364088、region=eu、256 位随机秘密。Web Crypto SHA-256 确定性派生 mtph1\_ 标识；离线 Node 工具复现同一结果，无 UID 关联。
撤回与注销清理本机秘密/标识；本地导出不发网络；重新授权生成新标识。秘密在浏览器存储的暴露面包括同源脚本/XSS，不能称为绝对匿名或加密保险箱。
Web Locks 保护跨标签创建，缺少该能力则不采集。异步摘要或 SDK 加载返回后复查版本/授权；旧工作不能落盘或发送。

专用邮箱变量为 ANALYTICS_DELETION_PRIVACY_EMAIL，空或无效即无申请链接；不回退普通反馈邮箱。
邮箱未配置是硬采集门控，不能只设 POSTHOG_ENABLED=true 绕过。关闭采集后国际版仍可撤回和查看历史删除说明。
页面只打开空白 mailto，不自动附上秘密；人工邮箱天然收到发件地址，这不进入分析或 Firebase，不承诺人工邮件系统“从不处理邮箱”。

优先研究确认官方 Data Deletion API 可按精确事件 UUID 查询选取，因此无需正常采集创建 profile；项目权限、审批与终态核验未获验证。
操作工具默认离线只读，模拟模式需明确 fixture 和精确二次确认；status 永不凭任意字符串宣称已核验完成。真实人工操作与最小工单模板见 POSTHOG_MANUAL_DELETION_RUNBOOK.md。

## 本轮文件清单

新增：src/features/analytics/receipt.ts、deletion.tsx；scripts/analytics-deletion.ts、posthog-deletion.mjs；tests/unit/analytics-receipt.test.ts；docs/POSTHOG_MANUAL_DELETION_RUNBOOK.md、POSTHOG_SCHEME_A_IMPLEMENTATION.md。
修改：src/features/analytics/posthog.ts、events.ts、consent.tsx、server-config.ts；src/app/[locale]/layout.tsx 与 (session)/settings/page.tsx；src/i18n/messages/en.ts、zh-CN.ts；tests/unit/analytics.test.ts、analytics-lifecycle.test.ts；scripts/test-analytics-browser.cjs、test-analytics-runtime.mjs；.env.example、.gitignore；README、架构/隐私/实施计划及此前 PostHog 验收报告。
未修改国内认证、数据库、迁移、Docker、SDK 版本或生产凭据。

## 验证

- 分析单元/工具测试：30 项通过（最终结果以本轮工具输出为准）；覆盖派生一致、非法项目/字段、生成期间取消、mock 异步失败/未知状态、精确确认、默认 dry-run、CLI 子进程与邮箱防注入/缺省关闭。
- TypeScript、全量 lint 与本轮格式检查通过。
- 浏览器：真实 SDK、StrictMode、刷新/语言切换、延迟 import 注销、撤回、重新授权新 ID、秘密诱饵白名单、Blob 导出零网络、延迟 Web Crypto 取消零落盘；专用邮箱无 body/凭据自动附加、无邮箱不显示链接。
- 隔离 Next 构建复用 BUILD_ID 的运行时矩阵通过：开启条件满足为一条访问事件；false、缺省、cn、非 Firebase/Firestore、空 key、空专用邮箱均零请求。所有 PostHog 网络拦截；不是完整 Firebase 业务 E2E。
- 只执行本轮相关单元，没有重跑全仓单元；历史两个 Windows 工具红灯不宣称已修复。
- 没有真实事件删除或实际项目后台验收。CLI 原生 TS 需要 Node 24；现用 Node 24.17.0，出现 module type 性能提示，不包含秘密，不改变整个项目 module type 消除提示。

## 剩余阻断与回滚

专用隐私邮箱、其访问/MFA/保留策略与工单时限未配置/批准；真实项目的 Data Deletion 权限、审批及完成证据契约未核验；正式隐私告知、DPA、IP、GeoIP、保留期及外发权限未完成；完整 Firebase E2E 未执行。继续保持禁用。
旧 UUID 或丢失凭据无法自动补证；共享浏览器删除范围、多授权周期、导出文件独立保管和邮箱备份必须明确告知。服务端关闭不会即时撤销所有旧页面，需本地撤回/注销/硬刷新。

回滚无需迁移：保持 POSTHOG*ENABLED=false 和专用邮箱空，撤销本轮逐块增量，不整体覆盖用户既有改动。
不要回退后重新启用不认识 mtph1* 协议的代码；保留离线凭据核验工具及工单处理能力，直到相关历史数据按政策处理完毕。
撤回清本机存储不等于供应商历史删除；已经导出的文件由用户保管，回滚不能代替删除工单。
