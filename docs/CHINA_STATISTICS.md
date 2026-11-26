# 中国版趋势与周期摘要（2D-1）

## 独立运行边界

- `/cn/auth/trends` 与 `POST /api/cn/statistics` 仅在现有受控中国版运行时提供 journal 依赖后可用；默认部署返回 404。
- 沿用中国版 Session、账户 active、基础同意和 Origin/CSRF 检查，不要求 AI 同意。会话提供 scope，严格请求体仅允许 `days: 7 | 30`。
- 不调用 Firebase、Firestore 或 AI，不修改记录、同意、revision、时间戳或历史 migration。海外与公共 Demo 未改动。

## 计算与数据语义

复用现有 `buildRecentLocalDates` 和 `aggregateJournalTrends`。日期按账户时区确定今日，随后按日历日期移动，兼容夏令时；记录归属使用保存的 localDate 快照，不重算精确时间。

`listTrendRecords` 包含全部五项数值指标；`listSummaryRecords` 在此基础上包含标签，能够同时满足趋势和摘要。实际使用后者一次读取当前与前一等长周期，避免两个查询间的并发编辑导致趋势与摘要不一致。不读取正文或将精确时间转换为 Date。

每日均值按当天记录计算；周期均值按周期内每条记录计算，均保留两位小数。缺失日期显示空值而不是零。变化为当前周期平均值减上一周期平均值，缺少任一周期数据时不比较，不解释为健康改善或恶化。标签按出现次数降序、同频标签 ID 排序。无记录与不足两个记录日分别提示下一步。

## 验收范围

离线测试覆盖 7/30 天、空数据、单条、多条同日、标签、排序、周期差值、保存日期、纳秒不改动、夏令时两个边界、可信 scope、非法所有者输入、准入拒绝和数据库错误脱敏。

浏览器模拟用例在 `tests/e2e-china-auth/flow.spec.ts` 中增加趋势入口、空状态、30 天切换及 390/768/1280px 溢出断言。本轮未启动数据库或浏览器；真实 Cookie、数据库聚合结果与渲染尚未验收，不能将离线成功视为真实浏览器成功。

沿用已有本地启动器及六个测试登录，禁止再次初始化密码。`scripts/china-journal-browser-scenarios.cjs` 新增命名阶段 `statistics_browser_periods_and_local_summary`，使用当前日期创建两条归属本轮的虚构记录，检查两个窗口、标签、每日记录数、拒绝 AI 同意后的访问、非法所有者参数、CSRF 和响应式布局，随后交由既有 owned-fixture 清理流程删除。本轮未执行。不同日精确均值与上一周期差值已离线验证，但尚未获得真实数据库浏览器证据。启动前仍须校验迁移、固定目标、角色与空表，测试后清理并正常停机。

```powershell
powershell.exe -NoProfile -File "D:\Projects\AI-Mood-Journal\scripts\run-postgres-session-local.ps1" -AuthorizeLocalDatabase -ChinaBrowser
```

CloudBase 真实认证及生产接线不属于本阶段。
