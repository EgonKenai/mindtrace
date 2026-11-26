# PostHog 方案 A 人工删除操作规程

版本：2026-11-23。仅本地工具与模拟验收已实现。POSTHOG_ENABLED=false，专用隐私邮箱留空。
本轮没有真实 PostHog 请求、数据删除、生产连接、迁移、推送或部署。

## 凭据协议与生命周期

JSON 严格格式：kind="mindtrace-posthog-deletion"，version=1，project="364088"，region="eu"，secret 为 64 位小写十六进制。
secret 来自浏览器 Web Crypto getRandomValues 的 32 字节（256 bit），不是 Firebase UID、邮箱或日记派生。

派生定义（UTF-8，无换行，大小写严格）：

`distinct_id = "mtph1_" + lowercase_hex(SHA256("mindtrace:posthog:eu:364088:deletion:v1:" + secret))`

这是一份持有者删除能力凭据，不是签名证书、实名认证或自然人身份。得知派生 ID 不能直接得到秘密；泄漏秘密可使第三方申请删除。
只把派生 ID 发到 PostHog；secret 不传给 SDK、URL、日志、错误报告或分析属性。
本地 localStorage 保存 receipt.v1 和 id.v1，Web Locks 串行创建，防止多标签首次初始化冲突。
不支持 Web Locks 的浏览器默认不采集，不以不安全的并发回退替代。损坏存储导致分析失败关闭，不回显秘密。

同意前不生成凭据、不初始化 SDK；摘要计算返回后再次检查授权/版本/挂载，失效工作不落盘。
刷新/重挂载复用当前凭据；撤回/注销清除当前凭据和 ID，下次允许创建新凭据。
可选导出用本地 Blob 下载，不发网络；下载文件不随撤回自动删除，用户自行保管或删除。
用户无需下载才能撤回。每个浏览器/每个重新授权周期的凭据分别覆盖一个标识；共享浏览器可能包含多人事件。
旧 UUID 不能补出秘密；凭据遗失后不按邮箱/IP/日记猜测身份。无法定位的工单须如实说明，不能标记已删除。

## 专用邮箱与用户入口

仅使用服务端 `ANALYTICS_DELETION_PRIVACY_EMAIL`，默认空；绝不回退到普通反馈邮箱。
未配置时显示“历史分析数据删除申请暂未开放”，服务端分析 gate 也不允许挂载采集模块，即使 POSTHOG_ENABLED=true。
配置的是负责人自行取得并审核的真实专用邮箱，本轮不填任何地址。
Settings 分别链接撤回和历史删除说明；国际市场在采集关闭时仍提供删除说明、可用凭据导出及撤回按钮。国内路由不新增入口。
链接仅 mailto:地址，无 subject/body/秘密/标识；用户自己决定是否附上文件，不自动上传或发邮件。

不要要求用户在公开页面、GitHub、普通反馈渠道或日志提交凭据。建议主题只写“历史分析删除申请”，不含秘密或 ID。
邮箱收件天然包含发件地址和用户主动附上的凭据，这属于独立人工工单处理数据，不进入 Firebase 账户、分析事件或普通日志。
必须确认邮箱供应商访问、MFA、保留/备份政策；清理附件不能保证邮箱备份即时消失。

## 离线工具：默认 dry-run，无真实网络模式

要求 Node 24（项目当前验证为 24.17.0，原生 TypeScript 类型擦除）和已安装依赖。

`node scripts/posthog-deletion.mjs --receipt <本机凭据文件路径>`

只输出派生 ID、项目、精确 HogQL 和人工确认文本，不输出秘密。凭据最大 2 KiB、严格 schema，不允许额外 UID/email 字段或其他项目。
真实凭据放受控工作目录，不提交仓库；默认导出文件名已加入 gitignore，但不能靠忽略规则保护任意重命名文件。
工具没有 fetch、真实 API URL、API Key 环境变量读取或 --execute；传入未支持参数直接失败。

模拟工单：本机 fixture 为 `{"count":3,"statuses":["pending","failed"]}`。

`node scripts/posthog-deletion.mjs --receipt <路径> --mock-fixture <模拟JSON路径>`

仍只预览；第二步加入 `--confirm "DELETE 364088 <刚派生的完整ID>"` 才会模拟提交与查询。
禁止通配、SQL 输入、默认批量、零匹配自动提交；所有 query 都由验证后的单个派生 ID 重建。
模拟 transport 的响应均为本机对象，不发真实请求。未知、failed、pending、draft、甚至 completed 文本都不自动宣称核验完成。

## 真实人工操作（本轮未执行，后续需另行授权及项目核验）

1. 受理后创建随机工单号，确认请求范围是该浏览器标识全部历史事件；若仍在采集，请用户先撤回，禁止复用待删 ID。
2. 在受控机器离线验证凭据并派生 ID。不要把截图/UUID/登录状态当作秘密持有证明；不索取日记或身份证件。
3. 核对 EU 项目 364088 和精确条件，记录脱敏范围/事件数；使用供应商预览。二次确认“项目+完整ID+范围+数量”，再提交。少量个人运营至少分两步执行，不能一次点击全选。
4. 优先 Data Deletion API：其官方接口接受一列事件 UUID 的 HogQL，可按事件 distinct_id 精确选取，无需先创建 person。项目是否开放仍需后台/供应商确认。
5. 公开接口形状：POST /api/projects/364088/data_deletion_requests/preview/；POST 同目录提交 query 与固定 submission_id；GET /api/projects/364088/data_deletion_requests/{id}/ 查询。管理域为 eu.posthog.com，不是摄取域。最小 scope：预览/提交 data_deletion:write，查询 data_deletion:read（write 包含 read）。私密 key 只在受控操作环境，绝不放浏览器、源码、命令行实参或报告。
6. 官方参考提供了请求接口，但没有充分定义全部终态与最终核验契约；先确认组织 feature access、审批要求和可验证完成标准。draft/202/排队不算完成。状态已完成后还应核查同一精确 ID 的剩余事件和供应商证明；记录备份/外发副本边界，不承诺即时物理清空。
7. 若精确事件删除未开放，先联系供应商支持。只有另行确认必要性后才走独立删除操作的临时 profile 路径：受控管理环境为已验证 ID 临时创建 profile，确认处理，再删除 person 及事件、查询异步状态；正常浏览器仍 never，无 identify/alias。该工具不实现自动 profile 回退，不会偷偷生成第四种分析事件。
8. 权限错误、超时、未知状态或长期 pending 标记“需复核”。超时后先按 submission_id 查询已有请求，不盲目重新提交；无确认不得重复生成 profile。
9. 只有供应商完成状态与精确范围核验均满足才人工关闭工单。删除原始秘密、附件和临时材料按批准期限执行，保留最小审计记录；如无法执行清理，记录例外并升级，不隐瞒。

[官方精确事件删除 API](https://posthog.com/docs/api/data-deletion-requests)、[官方权限](https://posthog.com/docs/api/scopes)、[匿名事件与备份删除边界](https://posthog.com/docs/privacy/data-storage)。
此处是官方接口能力与人工流程说明，不代表项目 364088 权限/能力已经验证。

## 最小工单模板

- 工单号：随机非标识性编号
- 接收时间、处理责任人、当前状态：received / verified / previewed / submitted / verifying / completed / needs_review / unable_to_locate
- 联系方式：仅引用受限专用邮箱线程，不复制到普通报表
- 凭据核验：协议版本、项目、核验时间；不粘贴 secret 或完整原始文件
- 删除范围：完整派生 ID 仅在受控操作附件，普通记录使用有限指纹
- 预览数量、核对人与二次确认时间
- submission_id、供应商 request_id、有限错误码及下一次复查日期
- 完成证据：供应商状态/核验引用、精确剩余事件检查时间、备份/外发例外
- 告知时间、附件与秘密清理时间、最小审计保留截止日期

处理时限、附件/审计保留期限和供应商备份承诺须在上线前批准，不在本轮编造天数。
