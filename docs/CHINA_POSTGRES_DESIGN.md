# 中国大陆版阶段 2A：数据契约与身份映射

阶段 2B-2C 新增独立 PostgreSQL 日记适配器与 v3 游标，未接入生产、真实测试待授权，见 [日记 Repository 与删除关联边界](POSTGRES_JOURNAL_REPOSITORY.md)。

阶段 2B-2B 新增独立身份、账户与同意 PostgreSQL 适配器，未接入生产；真实适配器测试待授权，见 [Repository 实现与验证边界](POSTGRES_REPOSITORIES.md)。

阶段 2B-2A 新增独立连接池、事务与时间转换基础设施，未接入现有运行路径；真实驱动测试尚未执行，见 [连接池基础设施与授权测试入口](POSTGRES_POOL_INFRASTRUCTURE.md)。本文其余阶段性状态仍保留当时范围。

阶段 2B-1 补充：已编写独立 SQL 迁移、角色/RLS 和本地 psql 测试，见 [SQL 设计与验证状态](CHINA_POSTGRES_SQL.md)。
SQL 尚未真实执行；阶段 2A 的四个 TypeScript 契约未修改，本文以下“本阶段”仍指契约阶段。

## 当前状态与边界

本阶段只新增数据库无关的 TypeScript 数据契约、纯校验辅助函数、离线测试和本文档。
没有 PostgreSQL 驱动、连接、SQL 迁移、CloudBase Auth 实现或运行时后端选择器。
没有修改任何现有 repository、service、API、会话、环境变量或生产部署。
海外 Firebase Authentication / Firestore、中国公开 Demo / Qwen 均保持现状。
已有 Firestore 云端诊断暂缓；体验套餐 3 秒函数限制不是本阶段数据库实现的依据或已解决事项。

契约文件不能认证用户，也不能单独实现数据隔离、事务、并发控制或持久化。
测试中的内存 fixture 只说明预期语义，不是生产适配器，不证明 PostgreSQL 或 Firestore 的实际行为。

## 已审查的现有行为

- `accounts/{uid}` 使用 Firebase UID 作为路径，邮箱仍留在认证服务，不复制到账户。
- 成年确认是服务端确认时间，不收集生日；账户需 active 且接受当前基础条款和隐私说明才能访问个人数据。
- 当前产品同意文档同时保存隐私和产品边界的版本、接受标志、时间及语言。
- 独立 AI 同意保存接受或拒绝、说明版本、决定时间和语言，拒绝 AI 不影响日记、历史和趋势。
- 日记评分为整数 1–10；睡眠 0–24，允许小数；标签是现有受控 ID，1–5 个、不可重复。
- note 最多 5000 个 Unicode 码点，允许空字符串，不 trim、不改变 Unicode 规范化形式。
- 同一本地日期可以保存多条日记。创建时按账户时区计算日期快照；只有修改 occurredAt 才重算日期和时区。
- revision 创建为 1，编辑原子递增；现有客户端不提交预期 revision，不能把它描述为已防止旧表单覆盖。
- 当前历史顺序是 occurredAt、createdAt、entryId 全部倒序，limit 默认 20、最大 50，读取 limit+1 判断下一页。
- 现有 service 使用 Firebase Timestamp，consent-service 直接写 Firestore；本阶段不会将新接口直接替换进去。

## 六个文件的职责

| 文件                                    | 职责                                                                                   |
| --------------------------------------- | -------------------------------------------------------------------------------------- |
| `src/server/data/contracts/shared.ts`   | 不透明 AppUserId、明确用户作用域、精确时间、日期/时区校验、固定错误码及单后端事务接口  |
| `src/server/data/contracts/identity.ts` | 来源/租户/subject 唯一身份、映射、旧 UID 保留、服务器 CN ID 格式、身份 repository 接口 |
| `src/server/data/contracts/account.ts`  | 账户与两种同意记录、准入计算、账户 repository 接口                                     |
| `src/server/data/contracts/journal.ts`  | 复用现有校验的服务器记录、局部编辑、最小趋势投影、分页和日记 repository 接口           |
| `tests/unit/data-contracts.test.ts`     | 只使用虚构数据的契约测试及示例内存 fixture                                             |
| `docs/CHINA_POSTGRES_DESIGN.md`         | 当前设计、尚未实现能力、风险及后续授权范围                                             |

复用现有日记 schema、受控标签、locale 类型和同意版本常量，不复制评分或标签业务规则。
复用的模块不引入数据库 SDK。Zod 是项目已有依赖；推导出的领域字段均为字符串、数字、布尔、数组及普通对象。

## 身份映射

认证身份键为 `(provider, issuer, subject)`。provider 首版为 firebase / cloudbase；
issuer 必须由服务器验证配置确定，分别代表 Firebase 项目或 CloudBase 环境，subject 保持原样且区分大小写。
`identityKey` 使用 JSON 元组编码，避免简单拼接在分隔符上碰撞；它不是凭据、认证证明或日志字段。

`appUserId` 是应用所有者标识，不是邮箱，也不是未经验证的认证 subject：

1. 已审核旧 Firebase 身份可保留原 UID，不重命名 Firestore 账户或日记路径。
2. 中国新用户预留 `cn_<UUID v4>`。`chinaAppUserIdFromUuid` 只校验格式，不负责随机数生成；
   未来适配器必须使用服务器密码学 UUID 生成器，不能信任浏览器传来的 UUID 或使用 Math.random。
3. `resolve` 只查完整身份键；没有按邮箱、裸 UID 或 appUserId 搜索并自动合并的接口。
4. `registerLegacyFirebase` 与 `provisionChina` 必须在一个数据库事务内创建账户和映射。
   同一完整身份重复创建需幂等返回同一映射；主键/身份冲突不得重新分配已有账户所有权。
5. 相同 UID 出现在不同 Firebase 项目时，保留 UID 可能与已导入账户冲突，必须报告 IDENTITY_CONFLICT，
   不能把新项目身份自动绑定。是否改用额外命名空间或迁移存储绑定，需另行设计和授权。
6. 跨市场账号关联及历史导入尚未实现。未来需要验证双方账户并明确用户意愿，不凭相同邮箱关联。

参数对象的解析只能验证形状；以后必须先验证认证来源、签名、issuer、会话及撤销状态，再调用身份 repository。
类型断言、scope parser、事件里的 authorize 标志均不替代上述验证。

## PostgreSQL 初步表结构（尚未创建）

| 表                     | 主键与核心字段                                                                                                        | 约束与索引                                                                                            |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| accounts               | app_user_id text；locale、time_zone、status；可空 display_name/safety_region/adult_confirmed_at；创建/更新时间        | app_user_id PK；status 仅 active/deletion_requested；新记录服务器默认时间；旧记录缺失时间不得伪造历史 |
| auth_identities        | identity_id uuid；app_user_id、provider、issuer、subject、created_at                                                  | 身份 UUID PK；账户 FK；UNIQUE(provider, issuer, subject)；app_user_id 关联查询索引                    |
| product_consents       | app_user_id、consent_id；两种条款的版本与标志、accepted_at、locale                                                    | 复合 PK(app_user_id, consent_id)；账户 FK；不得用单个 accepted 替代两种决定                           |
| ai_processing_consents | app_user_id、consent_id、accepted、ai_processing_version、decided_at、locale                                          | 复合 PK；账户 FK；拒绝和未决定不能伪造成接受                                                          |
| journal_entries        | app_user_id、entry_id；五项数值、event_tags、note；occurred_at/local_date/time_zone；revision、created_at、updated_at | 复合 PK(app_user_id, entry_id)；账户 FK；日期不唯一；评分/长度/标签/revision 检查                     |

建议数值评分使用 smallint，sleep_hours 使用无固定小数位 numeric，不能新增舍入到一位/两位小数的行为。
数值还需拒绝非有限值。note 使用 text 和 char_length <=5000，与码点上限保持一致。
event_tags 使用一维 text[]，验证现有 ID、数量、非空元素及唯一性；SQL CHECK 不能直接放子查询，
可采用经过测试的不可变辅助函数。标签中文名不进入表。所有这些数据库约束仍待 SQL 集成测试验证。

local_date 使用 date，time_zone 保存有效时区文本，时间点使用 timestamptz(6)。
历史索引 `(app_user_id, occurred_at DESC, created_at DESC, entry_id DESC)`；
日期窗口索引 `(app_user_id, local_date)`；entry_id 使用明确字节序/C 排序，不依赖数据库默认语言排序。
本期核心数据不使用 JSONB；不把整条 Firestore 文档、凭据、权限或同意状态塞入 JSONB 作为迁移捷径。

## 时间精度、API 与游标

领域层使用 `{seconds, nanoseconds}` 普通数字对象保留精确时间，不依赖 Timestamp、Date 或 SQL 驱动类型。
它表达公元 1–9999 年的 UTC 时间点，纳秒为 0–999999999。API 对外仍使用现有 JournalEntry 的 ISO 字符串。
未来转换层只在 API 序列化时按现有毫秒格式输出，不能拿这个已降精度的字符串重建数据库排序键。
PostgreSQL 微秒列无法直接表达任意纳秒：迁移前必须检测；若有亚微秒数据，保留精确排序辅助键或阻断迁移，不能静默舍入。
因此本阶段没有提供一个假定所有时间都可无损映射到 timestamptz 的 SQL 转换器。

发生时间的 HTTP 校验仍是现有 schema；内部 `createJournalRecordSchema` 接收服务器计算的日期/时区快照。
内部 schema 校验数据形状，不替代 service 的日期计算与授权。局部编辑中，occurredAt/localDate/timeZone 必须同时更新或同时缺省；
正文编辑不会自动重算旧日期。日期窗口继续按账户当前时区生成，分组使用保存的 localDate，缺失不伪造 0。

契约预留 v3 游标数据结构，绑定 backend 和 ownerScope，并保留 occurredAt、createdAt、entryId。
`validateCursorScope` 只验证已解码数据；不包含编码、解码、哈希、HMAC、密钥或生产路由接线。
expected 的后端及所有者指纹必须由服务端可信上下文生成，不能取自同一个客户端游标。
现有 Firestore v2 编解码没有改变；未来适配器必须明确兼容路径，不把 v2 自动当作 v3，也不跨库复用游标。
ownerScope 不是签名，更不是访问授权；数据查询始终独立以用户为条件。
keyset 分页采用 limit+1，不使用 OFFSET 或无限全量历史读取；记录排序键被编辑后不保证跨页快照，应刷新列表。

## 用户隔离与事务边界

所有账户、同意和日记方法显式接收 UserScope。它只能由已验证服务器主体派生；SQL 必须在查询条件中限制 app_user_id，
不能先全表查询再过滤。跨用户详情/编辑返回 null，删除返回 false，与资源不存在相同。
assertRowOwner 的固定 NOT_FOUND 错误只是一道辅助防线，不能替代查询范围与 RLS。
身份解析是取得 appUserId 之前的受信服务端专用步骤，通过完整认证身份元组隔离，不能暴露为公共搜索接口。

UserUnitOfWork 要求同一后端、同一连接上的事务绑定 repositories，不暴露 SDK 句柄。
它不支持跨 PostgreSQL/Firestore 的分布式原子事务，不实现自动重试。
未来 PostgreSQL 应采用不拥有表且无 BYPASSRLS 的应用角色；事务内设置用户上下文，并验证连接池复用不串用户。

- 身份映射和账户创建原子提交，同一完整身份并发注册由唯一约束与明确冲突处理保证幂等。
- 基础 onboarding 的成年确认、偏好与两种同意记录原子提交；版本和时间取自服务端，不由提交者决定。
- 日记更新原子执行 revision=revision+1 并返回该次写入结果，不接受 expectedRevision 或其他客户端管理字段。
- 缺失记录与别人的记录不可区分；新增依赖数据以后必须维护所有者复合外键及对应清理策略。
- 已处于删除流程的账户不能被新适配器重新激活。现有 consent-service 会写 status=active：
  这是后续接入必须单独评审的兼容点，本阶段未修改该服务，也未声称既有逻辑已符合删除流程要求。

## 离线验证与未实现能力

单元测试覆盖完整身份键、跨项目冲突、不依赖邮箱合并、旧 UID、CN ID 格式、隔离、现有字段验证、
两种同意边界、日期/DST/快照、纳秒精度、分页排序与非法游标。它们不读取任何配置、凭据、用户资料或数据库。
内存 fixture 仅验证示例语义；SQL 唯一约束、锁、事务回滚、RLS、Unicode/排序和驱动转换仍需真实的本地 PostgreSQL 集成测试。

以下均未实现：PostgreSQL 连接/适配器/SQL 迁移、CloudBase Auth/新会话、后端选择器、生产数据迁移、
双边账户关联、备份及恢复、账户删除/导出、SQL 对现有计划/分析等其他数据域的适配。
不能据此宣称中国版已完成登录或境内持久化，也不能把备份或永久删除当成已有功能。

## 后续建议授权顺序

1. **SQL 迁移及隔离测试**：五张表、约束、索引、应用/迁移角色、RLS、迁移版本与回滚验证；只使用明确的本地测试数据库。
2. **PostgreSQL adapters**：连接池、事务、错误脱敏、时间精度策略、身份/账户/同意/日记接口实现及本地并发测试。
3. **Firestore facade**：在不改变现有运行默认值的情况下转换现有 Timestamp/接口，处理精度与旧游标；此步骤需另行授权。
4. **认证与测试环境接入**：CloudBase Auth 验证、稳定身份解析、服务器后端配置；海外 Firebase 默认路径保持不变，不按 locale 选库。
5. **上线前独立验收**：备份恢复、账号删除及全部数据域清理覆盖、网络/凭据/费用核验、回滚演练，再审批有限用户测试。

首期不批量迁移、不双写、不在 PostgreSQL 故障时回退 Firestore。若 PostgreSQL 已接收新写入，
不能仅切配置回滚到旧库而忽略这些新数据，必须先完成数据对账及经过授权的恢复方案。
未来删除覆盖至少包含身份、账户、两种同意、日记、计划/行动项、已保存建议与洞察及其他实际关联数据。
删除先阻止访问并处理会话，再幂等清理；备份副本按审核保留策略到期，不能承诺所有副本即时消失。
