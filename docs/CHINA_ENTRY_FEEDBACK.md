# 中国版 AI 日记反馈（2D-2，本地实施）

## 隔离与调用

- `POST /api/cn/feedback/read` 和 `/generate` 的严格请求体仅允许 `{entryId}`。
- 默认部署及未安装 feedback 服务的本地运行时返回 404，不读取 Firebase；服务通过构造函数注入 journal、反馈 repository、Provider 和 `flow.service.authorize(handle,true)`。
- 详情页按 entryId/revision 重新挂载反馈组件，先读取；只有 absent 时允许用户明确生成。不会因打开页面自动调用模型。
- `createChinaFeedbackProvider` 强制 `maxAttempts:1`；本阶段测试只注入模拟对象，不调用此真实 Provider 的 HTTP。共享 Qwen、海外和 Demo 实现未修改。
- 输入沿用 1200 Unicode 字符最小化、完整正文的本地安全路由、严格输出 schema、安全校验；危险输出丢弃，页面仅显示固定失败说明。模板安全重定向不调用模型。

## 数据与权限

0004 新建 NOLOGIN/NOBYPASSRLS 的 `mindtrace_feedback_owner`、独立 schema 和 entries 表。业务角色仅有受控函数执行权，无反馈表直接权限；身份角色没有访问权。执行者为锁行获得账户/日记有限列 UPDATE 及 SELECT、日记外键 REFERENCES 权，不授予任何登录角色。历史 migration 不变。

受控函数固定 pg_catalog 搜索路径，撤销 PUBLIC EXECUTE；使用当前事务的可信服务器用户上下文。上下文不是身份认证，调用者必须由服务端 Session 解析所有者；数据库业务凭据不暴露浏览器。

唯一键 `(app_user_id,entry_id,revision)` 和唯一 operation UUID 防止重复生成。账户→日记→反馈锁顺序；claim、dispatch、complete 均为独立短事务。HTTP 无数据库锁。claim/dispatch 提交未知则不发起 HTTP；complete 提交未知仅用相同操作 ID 读回确认，不重新调用 HTTP。

新生成必须满足 active、成年确认、当前基础和 AI 同意、当前 revision；读取也应用此门禁。账户和日记的既有删除通过外键级联清理。旧 revision 保存但不可读取，不改变正文或 revision。

AI 同意写入触发器将所有 claimed/dispatched 标记 uncertain，阻止撤回再同意的 ABA 恢复提交。既有 AccountRepository 持有账户锁后更新同意，与生成锁顺序一致。此保证针对既有受控同意写入路径；不允许绕过 Repository 从任意管理员脚本修改同意并声称具有相同保证。

## 隐私与保留

核对 docs/PRIVACY.md 第 7 节：分析结果保留至删除对应内容或账户，未承诺撤回同意即删除。故撤回时停止展示、禁止新派发及在途提交，不立即清空历史结果，也不新增永久保留政策。保留已验证最终结果和必要模型/提示词/策略版本元数据；不保存 Prompt、正文副本、raw Provider 输出。上游已派发请求无法由数据库撤回保证取消。

未来导出必须覆盖 entries；数据库实体删除已有级联，但账户删除 worker 和用户导出 UI 尚未接入，本阶段不得声称已可用。

## 验证及未完成验收

### 0004 已登记后的失败定位与只读状态核验

运行 `183ac8e2aa8e495589e36847aa806b24` 已有迁移成功登记证据，浏览器 39/40 命名检查通过，唯一失败的数据库子测试未记录首组目录断言通过。不要再执行 0004、down 或将该库视为空库。失败时未运行全局夹具清理。

原诊断问题：数据库子测试只有整组通过后才追加 events，catch 又统一丢弃原始错误及阶段，因此首组失败只剩空数组。现对连接创建/借用、各目录查询、每个原有断言和后续数据行为记录固定阶段；断言编号为固定阶段＋方法＋组内序号（diagnosticVersion=1）。失败时记录脱敏 expected/actual、固定错误类别及白名单 SQLSTATE，不记录 error.message、stack、SQL/参数、用户 ID、正文、反馈、密码或密文。原断言和安全条件不变。事务回滚/连接释放失败另记录 resourceCleanup，不覆盖先前的主失败证据。启动器将 SESSION_SUITE_FAILED_REVIEW_EVIDENCE 直接分类，不再降为 LOCAL_TOOL_EXCEPTION。

本轮只准备以下独立只读命令，未实际执行：

```powershell
powershell.exe -NoProfile -File "D:\Projects\AI-Mood-Journal\scripts\run-postgres-session-local.ps1" -AuthorizeLocalDatabase -InspectFeedbackState -FeedbackFixtureRun eb18fb37-725e-4bf8-8554-a497b155750d
```

该入口仅隐藏输入 postgres 现有密码，复用固定实例启停，强制 BEGIN READ ONLY；不执行迁移、GRANT、删除、密码修复或浏览器测试。`feedback-state-inspection.json` 记录四版登记、对象/函数/索引/约束/角色、RLS、函数搜索路径、PUBLIC/五种登录的有效权限、十表计数。搜索路径之外的函数 GUC 不读取；认证秘密列、正文和反馈文本均不读取。

`mode=readonly_state` 与旧的回滚检查严格区分。`state_inspection_complete_review_required` 仅代表核验流程完成且登记哈希一致，不代表权限或约束已验收通过，也不能用作重新运行迁移的前置证据。查询失败则保存已完成部分和安全错误，不将缺失字段视为正常。

候选夹具计数使用本次浏览器证据的 run、固定模拟 issuer/provider 和该 run 专属 subject 前缀进行数据库内筛选，不输出身份值或数据正文。它只是候选归属线索，不是清理授权。verification_challenges/rate_limit_buckets 无直接账户归属，原内存清理白名单未持久化，不能仅凭全表数量将其归到本轮。

### 后续清理方案（只设计，不执行）

1. 先读取新的目录/计数证据，区分真实 schema/权限差异与测试假设；真实结构问题只提出 0005 增量方案，不改已登记的 0004。
2. 候选数据非零时，逐项核对浏览器 run、模拟 issuer/provider、身份关联、时间范围与日志创建轨迹；必要时单独授权生成受保护的精确对象白名单，不在聊天/普通日志公开身份或令牌。
3. 独立授权清理前必须有明确的预期数量、固定本地库、迁移哈希、独占测试锁和事务内归属复检。任何对象无法确认、白名单数量不符或存在范围外数据，整批停止。
4. 仅对确认的本轮账户/日记及关联反馈使用其明确主键清理，依赖既有外键；挑战和限流桶若无法重建可靠白名单，不执行清理，不用全表 DELETE/TRUNCATE 或虚构前缀代替归属证明。
5. 清理后在同一受控流程复核十表数量及 Schema 仍完整，再正常停库。本轮没有增加或执行破坏性清理工具。

在独立只读结果出来之前，失败的具体断言、真实权限差异和残留数量仍未知。不得为了过测试调整索引数量断言、PUBLIC 权限或 RLS；只有真实目录证据证明测试假设错误时，才保留等价安全保证地修正测试。

离线测试使用内存 repository 和模拟 Provider；SQL 静态断言不是实际 RLS、锁等待或数据库约束验证。

真实测试必须单独授权。本轮已扩展现有启动器的独立 `-FeedbackBrowser` 模式，正常模式仍只认可三版本，不自动开启反馈。禁止与密码初始化/修复或其他验收模式混用，不改写历史迁移。

## 统一验收入口（本轮仅准备，未执行）

### 42501 修复及重试前只读关卡

2026-11-23 静态修复：原 SQL 在 `SET LOCAL ROLE mindtrace_owner` 下尝试向自身授予另一个角色所有的 schema/table 权限。现在保持 `mindtrace_feedback_owner` 执行这两条既有 GRANT 及其表的 policy，再切换回 `mindtrace_owner` 创建自身 schema 的触发器函数；授权集合不变，不新增成员关系，不提高登录角色权限。

- 原 0004 up SHA-256：`87b44cada12bfae6a6701183f3a467cd0425dff9416040e46393c0078fb3a69a`
- 修复后：`f7c24deba075a1051554493f59e75c967e01da9cf60d33173d281329b58f2300`
- 0001/0002/0003 保持原始哈希。down 未修改：新对象删除会一并去除其 ACL；对既有表的 SELECT、UPDATE 列、REFERENCES 列、类型/函数/schema USAGE 均有显式撤销，然后删除专用角色，无 DROP OWNED/CASCADE 批量删除。

当前第一次只读核验只运行下列命令（本轮未执行）：

```powershell
powershell.exe -NoProfile -File "D:\Projects\AI-Mood-Journal\scripts\run-postgres-session-local.ps1" -AuthorizeLocalDatabase -InspectFeedbackStorage
```

仅提示输入现有 postgres 密码（隐藏输入），复用既有路径、端口、角色来源和历史文件哈希预检、启停流程。不提示其他五个密码、不重置密码、不运行浏览器、不执行迁移。数据库查询强制处于 `BEGIN READ ONLY`，只允许 SELECT、局部 statement_timeout 与 ROLLBACK。

`feedback-inspection.json` 记录固定目标、前三版登记、是否存在版本 4、反馈 schema 的关系/索引/类型/函数及对象所有者、相关角色属性、反馈新增的既有表 policy/trigger/function 与专用角色依赖、九表计数。不会读取日记、反馈结果、会话秘密或角色密码。若目录异常/登记不符/表非空/专用角色残留，输出 `review_required`，不自动修复。检查只能覆盖已知 0004 对象及依赖，不是对数据库任意历史变更的全量审计。

仅在前三版一致、没有版本 4、反馈 schema/角色/跨 schema 对象及依赖均不存在、九表为空且相关基础角色无异常权限时，报告 `complete_rollback_confirmed`。该结论必须来自未来实际查询，本轮离线成功不能证明真实回滚状态。

下一次迁移需另行授权，并向原验收入口提供 `-FeedbackBrowser -ApplyFeedbackMigration -FeedbackInspectionRun <只读核验的32位run ID>`。启动器会核对该次只读结果、新版 up 哈希、正常停机生命周期和零测试次数；缺失或失败立即拒绝。实际迁移前仍实时重查状态，不能仅信任旧证据。若已登记的是旧版 0004 或发现部分残留，停止评审，不覆写登记、不直接运行 down、不直接重跑。

使用既有六个密码的隐藏输入；任何认证失败都停止，不重置密码。额外要求本人准确输入 `APPLY 0004`。启动器只启停既有 D 盘实例，127.0.0.1:55432/mindtrace_schema_test，不改服务、PATH 或持久环境。

`postgres-feedback-migration.cjs` 检查四份 SQL 的固定 SHA-256、真实实例/管理员、九张空表、五个非特权角色及其精确成员关系、前三个登记版本。0004 不存在时还要求反馈 Schema 和对象所有者角色不存在；所有门禁通过才尝试一次。已登记且哈希一致、反馈表为空则不重复执行。存在不匹配、残留或不确定提交结果时停止，禁止自动重试及 down。

迁移后浏览器子进程明确继承反馈测试授权，在同一受控进程用真实 PostgreSQL Repository、模拟 Qwen 安装反馈服务。沿用 loopback HTTPS、临时证书、网络阻断和模拟 CloudBase；不读取生产环境配置。正常日记及趋势测试保持原样，再运行专用反馈用例。

实际数据库用例准备覆盖表/索引/约束/函数权限、无上下文拒绝、五种非特权登录直接访问拒绝、操作 UUID 不可抢用、两条真实业务连接竞争和 pg_blocking_pids 观察（限时 2 秒）、事务后上下文清除、超大结果 SQL CHECK 失败及回滚、旧 revision 失效、撤回/重新同意失效、日记及带有真实关联行的虚构账户删除级联。任何用例失败保留夹具证据，不自动重试或清除来源不明的数据。

浏览器用例准备覆盖无 AI 同意拒绝、有同意生成、刷新后读取、重复请求不重复调用、修改后旧结果不可见、撤回后读取和生成拒绝、模拟 Provider 故障、第二个已验证且同意 AI 的用户跨用户拒绝、日记删除后读取拒绝。

脱敏证据：原启动器目录中的 `feedback-migration.json`、`lifecycle.json` 和 `events.jsonl`；`.tmp/china-browser-<UUID>.json` 记录命名浏览器步骤与服务关闭；`.tmp/china-feedback-database-<UUID>.json` 逐项记录数据库断言和实际锁等待标记。不记录验证码、邮箱、正文、模型内容、密码或 SQL 参数。启动器负责 finally 停机；停机失败返回非零，不得把浏览器通过视作全部验收完成。

随后 SQL 冒烟入口（本轮未执行，密码仅 psql -W 隐藏交互）：

```powershell
powershell.exe -NoProfile -File "D:\Projects\AI-Mood-Journal\scripts\test-postgres-feedback.ps1" -AuthorizeLocalDatabase
```

入口不启动/停止数据库、不应用 migration、不重置密码。SQL 守卫验证固定目标、迁移 4 哈希、十张表为空，虚构夹具全在一个事务中 ROLLBACK；包含非特权 session authorization 权限、顺序唯一抢占、撤回/重新同意及级联删除。不是双连接竞争证据，失败时不自动重试；调用者必须在外层既有受保护启停流程中确保最终停止。

仍未验证：上述全部真实 SQL、驱动和浏览器断言尚未执行；未知提交的行为只有离线模拟证据，未注入真实 TCP 断连/进程崩溃；多实例及真实 CloudBase/Qwen 协议不在范围内。离线故障测试覆盖哈希/角色/非空/目标/版本/已有 Schema、数据库失败、不确定迁移、证据写入失败和连接部分借出后的释放；停机失败、浏览器清理失败目前只检查原有失败关闭分支，未真实触发系统故障。不能声称操作系统故障恢复已通过。

本阶段未执行 migration、真实 SQL 或浏览器验收，不能用于生产开放。
