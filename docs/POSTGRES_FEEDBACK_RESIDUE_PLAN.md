# 2D-2 残留归属、清理设计及恢复策略

## 当前结论与边界

已知 0001–0004 登记一致。旧证据对八个可关联账户的数据域计数为 5/5/5/5/1/7/2/0（总计31），挑战16、限流桶32 无 run 归属。本轮只开发工具、内存模拟事务测试及文档，没有连接数据库、执行删除、迁移或重建。

31 条记录目前不能自动升级为已授权删除白名单。已有统计匹配模拟 provider/issuer/run 前缀，但旧浏览器运行仅在进程内保存创建清单，没有留存独立的完整主键创建收据。外键一致性证明当前关联关系，不独立证明这些对象由原测试创建。

## 完整主键与外键只读核验

复用原启动器，下一次由用户单独执行：

```powershell
powershell.exe -NoProfile -File "D:\Projects\AI-Mood-Journal\scripts\run-postgres-session-local.ps1" -AuthorizeLocalDatabase -InspectFeedbackKeys -FeedbackFixtureRun eb18fb37-725e-4bf8-8554-a497b155750d
```

只隐藏输入现有 postgres 密码；固定原 D 盘数据目录、127.0.0.1:55432/mindtrace_schema_test；沿用四版哈希、只读事务与 finally 正常停机。不会启动浏览器、重置密码或调用云端。结果文件为本次启动器证据目录中的 `feedback-key-inspection.json`。

在已有只读目录和十表计数上，读取以下键图，精确键只在内存核验，不输出完整值或保存到普通日志：

| 数据域                 | 主键                            | 归属/关联核验                                                                      |
| ---------------------- | ------------------------------- | ---------------------------------------------------------------------------------- |
| accounts               | app_user_id                     | 五个候选账户集合                                                                   |
| auth_identities        | identity_id                     | 账户外键、provider/issuer、run 绑定；读取候选账户的全部身份，拒绝额外非本 run 绑定 |
| product_consents       | app_user_id, consent_id         | 每个候选账户恰有一条                                                               |
| ai_processing_consents | app_user_id, consent_id         | 每个候选账户恰有一条                                                               |
| journal_entries        | app_user_id, entry_id           | 账户外键及 revision 快照，不读正文                                                 |
| sessions               | session_id                      | 账户与 identity_id/provider/issuer 复合外键一致，固定模拟环境/客户端               |
| session_credentials    | session_id                      | 必须对应上述 session，不读密文或认证指纹                                           |
| feedback.entries       | app_user_id, entry_id, revision | 账户/日记外键；当前预期零条                                                        |

重复键、计数变化、账户越界、身份跨账户或凭据孤立均拒绝计划。结果仅保存主键图 SHA-256 指纹、计数及 keyGraphValid；`cleanupAuthorized` 始终 false。指纹覆盖完整键图、关联和全表基线计数，后续复查变化必须使旧批准失效。它不是数据库内容备份，也不能代替独立归属证明；审查原始主键若确有必要，需额外授权受保护查看方式，不在聊天中打印。

## 为什么48条不能直接清理

verification_challenges 没有 app_user_id/run_id 外键；环境、客户端和 purpose 可跨多个测试 run 共用。challenge_id/operation_id 虽随机唯一，却没有与该 run 的持久创建清单对应。

rate_limit_buckets 主键为 bucket_hmac/purpose/window_seconds/window_start，没有账户或 run 外键。HMAC 及原运行时内存 Set 不提供可恢复的 run 证明。数量、时间邻近、模拟环境名或疑似过期都不足以授权删除。当前没有可靠方法把16/32精确归到本 run；不解密、不读取邮件/正文，也不追索遗失的临时密钥。

## 受保护清理事务契约（没有真实执行入口）

`scripts/postgres-feedback-cleanup-plan.cjs` 包含只读 capture、键图校验/指纹和依赖注入的事务编排模型。未实现 pg 删除适配器，没有清理 CLI；单元测试只使用虚构内存对象。

未来只有独立归属审查通过、用户批准确切指纹并单独授权后，才能评审真实适配器：

1. 固定本地身份、四版哈希、专用测试互斥锁，开启单一事务；按账户→日记→反馈及关联记录一致顺序取得必要行锁，拒绝并发改变白名单。
2. 重读完整键图和全表基线，验证指纹、外键、精确数量、范围外数据基线。不能以邮箱、日期、前缀或宽泛 WHERE 条件代替白名单。
3. 删除选择器只能接收五个已批准的完整账户主键；利用现有 FK 级联处理已核验的关联记录。不得对挑战或限流桶执行删除。
4. 验证目标键全部不存在，范围外对象及未知48条的计数不变。任何失败整笔 ROLLBACK；回滚未确认须明确报告。
5. COMMIT 确认丢失时标记 commit_unknown，不重发 DELETE 或自动重试；关闭/淘汰连接后另行只读核验。生产级连接取消/隔离和权限实现仍待适配器评审，不能把内存测试当作数据库保证。

即使31条完成清理，未知48条仍会阻止现有全空表验收；不得放宽空表、权限或跨用户测试来绕过。

## 最安全、最少反复操作的恢复方向

优先保留旧库与证据，不为恢复测试而清理旧库。先单独批准一套全新的本地隔离测试环境，集中初始化并验收一次，避免先清31条再反复处理无法归属48条。

不能直接建议同一集群 CREATE DATABASE 后重跑现有迁移：角色是集群级，0004 明确拒绝既有 feedback owner，现有工具又固定库名/目录/端口。也不能改写已登记SQL绕过。

建议另一个 D 盘数据目录的便携 PG16 集群，仍使用 mindtrace_schema_test 库名，独立端口、密码和新的测试角色。需要未来明确授权初始化、创建数据库/角色、新环境迁移及启停，并先评审固定的第二本地目标 profile；仅替换可信运行目标，保持所有角色/RLS/跨用户/空表断言不变。旧集群原样保留，不复制其数据、秘密或迁移登记；新集群自有版本表中执行原始 SQL，不在旧库重跑0004。本轮未创建环境或修改目标 profile。

未来测试还应在受保护位置持久记录 run→创建对象主键的最小收据（不包含 handle、验证码、Token、正文或密文），使失败恢复有明确白名单；本轮不修改现有测试业务流程或新增数据库表。
