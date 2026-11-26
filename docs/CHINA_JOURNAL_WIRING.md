# 中国版独立日记接线与本地验收

## 状态与隔离边界

仅接入已实现的 PostgreSQL JournalRepository，不启用生产中国版登录，不依赖真实
CloudBase Auth。没有修改 Firebase/Firestore 运行路径、Qwen Demo、历史 migration
或环境文件。普通部署的中国版日记页面/API 仍返回 404；必须由封闭本地测试进程
显式安装已验证的中国版认证运行时和日记依赖。

## 原调用链审查

| 功能            | 现有耦合                                                                          | 本阶段处理                                                            |
| --------------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Today/历史/编辑 | journal-api 固定 `/api/v1/entries`；通用表单遇准入错误跳 Firebase 登录/onboarding | 原文件不变；新增中国版薄表单和独立地址                                |
| 日记服务        | requireProductDataAccess 接收 Firebase UID；Firestore Timestamp、旧 repository    | 不复用该服务；共享业务 schema、日期工具和领域 DTO                     |
| 趋势/统计       | trends-service 从 Firestore 最小字段查询；日期与聚合算法可独立复用                | 不切换现有趋势；PostgreSQL 已有最小字段方法，本轮不新增趋势页面或计算 |
| PostgreSQL      | 可信 UserScope、事务级上下文、所有者过滤/RLS、原子 revision、v3 keyset            | 直接使用现有实现，不修改 SQL/契约/旧游标                              |

通用 JournalEntryForm 内置旧跳转，不能原样挂载中国版。新表单复用 ScoreField、
form-state、标签 ID、计数规则和既有中文消息；其余 UI 是薄适配，不引入 Firebase
API 或 AI 反馈组件。

## 页面与 API

页面继承现有中国版隔离布局，而不是 `[locale]/(product)`：

- `/cn/auth/today`：创建日记。
- `/cn/auth/history`：空状态、列表、分页。
- `/cn/auth/entries/[entryId]`：查看、修改和确认删除。
- 中国版已完成基础同意的导航增加今日/历史入口；退出仍在现有个人入口中可达。

新增 `POST /api/cn/journal/{create,list,get,update,delete}`。这是独立传输适配，不替换
或改变现有 `/api/v1` URL、HTTP 方法、响应及客户端。读操作也使用 POST，沿用
中国版对所有数据读取执行 Origin/CSRF 检查的边界，避免降低读取安全要求。

| action | 严格请求 JSON                               | 响应 data                    |
| ------ | ------------------------------------------- | ---------------------------- |
| create | 现有 CreateJournalEntryInput                | `{entry: JournalEntry}`，201 |
| list   | `{limit?, cursor?}`，limit 1–50             | `{entries, nextCursor}`      |
| get    | `{entryId}`                                 | `{entry: JournalEntry}`      |
| update | `{entryId, input: UpdateJournalEntryInput}` | `{entry: JournalEntry}`      |
| delete | `{entryId}`                                 | `{deleted: true}`            |

保留原字段及 entry/list/deleted 响应包裹；DTO 不包含 appUserId、身份映射或凭据。
所有成功与失败响应均 no-store。不存在和属于他人的资源均为同一 404。
输入/游标错误 400，未认证 401，缺少基础同意 403，未知数据库故障 503。
无 Cookie/错误 CSRF 在身份读取之前即被拒绝，返回 400。无内部错误正文、路径或 SQL 参数。

## 数据语义

- 所有者只来自现有 China Session access；再读该所有者账户，使用服务端账户时区。
  浏览器不能提供 uid、ownerId、appUserId、revision 或日期快照。
- 仅要求基础准入，不要求 AI 同意；页面不生成 AI 反馈，也不保存 AI 记录。
- 评分、睡眠、标签数量与去重、5000 Unicode code-point 正文限制不变。
  标签仍必选 1–5 个，没有擅自改为可选。PostgreSQL 不支持 NUL/未配对代理项，明确拒绝，
  不修补或截断正文。最大请求体 64KiB，五秒读取期限，可容纳 5000 个转义代理对。
- 创建及显式修改 occurredAt 时复用现有时区/localDate 计算。普通字段修改不重算快照。
- 输入仍接受原有毫秒 ISO 格式。存储精确时间按秒/纳秒传递；输出先转换整秒，再拼接
  小数，不把亚毫秒值交给 Date 丢失。毫秒对齐返回原来的三位格式，否则返回九位。
- 浏览器日期控件仍是既有的本机日期语义，修改正文时若日期控件未变，则省略 occurredAt，
  防止一分钟控件把既存秒/纳秒静默覆盖。显示时间不是新的精确时间编辑器。
- revision 由数据库触发器原子递增，不接收 expectedRevision。v3 PostgreSQL keyset
  排序、limit+1、精确时间与用户范围校验不变；所有者指纹不充当授权。
- 成功授权后开始的在途操作没有新增与账户删除的跨事务串行化保证；本轮不宣称覆盖
  删除与全部业务请求间的严格原子截止。已删除/撤销/到期状态下的新请求必须拒绝。

可信注入服务与 Next Route Handler 可能属于不同编译副本。Origin/CSRF 校验失败
在边界转换为本地固定错误；认证拒绝和游标错误仅识别固定服务端错误代码，而不依赖
跨副本 `instanceof`，也不返回原始异常消息。未知错误一律安全失败。

## 删除、导出与未迁移数据域

没有新表或新隐式存储。单日记删除仅操作该所有者的 PostgreSQL 行及已存在的本地
外键级联关系。Firestore 的反馈、计划、AI 分析尚未迁移，既不写入，也不跨库删除。
不导入旧用户数据，不合并相同邮箱，不声称已经覆盖那些依赖域的迁移/清理。

中国版完整账号删除、用户导出和保留期清理仍未接入；将来须覆盖账户、身份、两类同意、
日记以及独立认证存储。当前 deletion_requested 保护不是完整账号删除功能。
不得以旧 Firestore 导出/删除流程已经存在为由宣称 PostgreSQL 自动获得覆盖。

## 离线与浏览器验证

本轮已执行：新增日记单元测试 36 项及浏览器工具断言 1 项；全部离线测试
66 文件、1041/1041 通过。Format、Lint、TypeScript、CJS 语法及差异检查通过。
0001/0002/0003 up migration 校验和与既有值一致。

实际独立 Next 构建与无数据库 HTTPS/Chromium 探测通过 10 个命名阶段，证据为
`.tmp/china-browser-c609c47a-3257-47b7-bbcb-df908fc43b5e.json`。
包括已编译日记页面未登录跳转、日记 API 在任何数据库调用前拒绝错误 CSRF，
以及原有安装/卸载边界。该次不是完整 CRUD E2E，也不是完整国际版生产构建。
HTTPS 已正常关闭，当前 9443/55432 无监听、无 PostgreSQL PID 文件。
本轮未启动 PostgreSQL、未创建数据库夹具，因此不报告本轮真实数据库清理已验证。

离线入口：`pnpm test:unit`。新增 China journal 测试覆盖字段验证、时区跨日、正文
Unicode 边界、纳秒序列化、普通修改日期保留、分页查询转发、可信范围、CSRF/Origin、
所有者伪造、准入失败、统一 404、数据库异常脱敏及默认关闭。
这些 mock repository 测试不替代真实 RLS、触发器或 PostgreSQL 游标测试。

沿用统一交互入口，在自己打开的普通 PowerShell 中执行：

```powershell
powershell.exe -NoProfile -File "D:\Projects\AI-Mood-Journal\scripts\run-postgres-session-local.ps1" -AuthorizeLocalDatabase -ChinaBrowser
```

仅六个现有本地测试密码，隐藏输入，不重置、不输出、不保存。启动前仍校验固定 D 盘
实例、127.0.0.1:55432/mindtrace_schema_test、迁移文件和登记哈希、九表为空与角色权限。
不应用 migration、不访问云端。真实 CloudBase Provider 仍为注入模拟对象。

`run-china-browser.cjs --probe` 是无数据库的实际编译模块/HTTPS 探测，不请求密码。
完整模式在原有认证浏览器流程后执行独立 `china-journal-browser-scenarios.cjs`，准备了：

1. 未登录保护和首次空历史。
2. 无 AI 同意的表单创建/详情及 390px 布局。
3. 既有纳秒时间夹具上的文本编辑，日期与精度不变。
4. 跨日日期修改、Unicode 与严格字段验证。
5. 真实 keyset 两页、历史加载更多且无重复。
6. 两个并行 HTTP 修改与 revision +2；不因此声称观察到真实数据库锁等待。
7. 未同意用户拒绝，第二用户读/改/删及他人游标拒绝。
8. CSRF/Origin/Firebase Cookie 隔离。
9. 测试进程注入的数据库不可用错误及浏览器错误状态；不是物理断网测试。
10. 将本轮捕获会话的时间整体移到过去的过期夹具，验证拒绝；不修改系统时钟。
11. 账户删除保护。
12. 浏览器删除及其他已捕获日记的逐条清理，撤销后旧会话不可读。

纳秒、故障和到期夹具仅有本地测试进程函数入口，不可经请求参数/HTTP 开启。
到期夹具使用管理员连接，仅对已捕获所有者与 session_id 修改本轮虚构会话时间，
保持 CHECK 相对关系；不借此扩大业务角色权限或修改认证 SQL。

成功后先通过当前用户接口清空本轮日记，再执行原有归属确认及九表空断言；失败保留
现场和脱敏证据，不清理来源不明数据。最后关闭 HTTPS、连接池并正常停止其启动的
PostgreSQL。证据继续使用 `.tmp/china-browser-<UUID>.json` 与启动器 lifecycle.json。

本阶段完整真实 PostgreSQL 浏览器流程仍需用户交互密码后执行；不得把编译、离线
单元测试或无数据库探测称为已经完成真实 CRUD 浏览器验收。会话时间夹具/真实刷新、
崩溃恢复、云端协议/邮件、生产代理、生产数据库以及导出/账号删除各有独立验收边界。

## 下一阶段建议

先完成本轮真实本地浏览器报告核验，再复用纯聚合函数接中国版确定性趋势/摘要；随后
单独评审未迁移的分析/计划域、导出/删除及真实 CloudBase 协议，不把它们接回 Firestore。
