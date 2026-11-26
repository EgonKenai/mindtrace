# CloudBase / SCF 管理员只读诊断事件函数

## 范围与当前状态

本工具仅验证上海执行环境的 Firebase Admin OAuth 与 Firestore gRPC 读取。
复用 `scripts/firestore-readonly-runner.ts` 的固定白名单、错误分类和每步 10 秒上限。
只读取 `_mindtraceDiagnostics` 中两个已确认的历史 UUID，仅读取 `exists`，不调用 `data()`。
不存在的文档也属于成功读取；不会创建、更新、删除或扫描任何文档。
没有新增 HTTP 路由，不使用 CloudBase 客户端 SDK，不接入生产服务或 Demo 限流。

已完成离线 ZIP 构建、依赖闭包检查和解压后加载验证，未部署、未连接真实 Firestore。
函数出口与 CloudBase Run 出口不一定相同，成功不能证明 `mindtrace-006` 自身连通、长期稳定或具有写权限。

## 部署阻断条件：必须先人工确认

1. 在上海 `ap-shanghai` 单独创建**事件函数**，不是 Web 函数；不更新现有生产服务。
2. 目标环境必须支持 Node.js 20.19 或更新的受支持 Node.js 运行时，及至少 40 秒执行时间。
   建议函数上限 60 秒：OAuth 和两次读各最多 10 秒，另留初始化、冷启动和 3 秒传输清理余量。
   部分 CloudBase 文档/控制台入口仍有 20 秒限制，不能将其与 SCF 的执行限制混为一谈。
   若实际入口不足 40 秒，不部署到该入口；需另行授权使用上海 SCF 独立事件函数。
3. 核对管理员控制台采用同步调用。异步重试配置为 0，不设死信重投、定时、数据库、消息、HTTP 或其他触发器。
   不启用在线断点调试（它可能改变函数超时）。腾讯云部分控制台网关测试入口记录过自动重试，
   若无法确认所选入口不会重试，**不要执行**；先明确受支持的无重试同步管理员调用方式。
4. 通过 CAM/IAM 仅授权指定管理员调用该函数资源，检查已有通配符授权；CloudBase 普通客户端调用权限必须关闭。
   无触发器不等于无调用权限。事件里的 `authorizeRead` 只是防误操作，不是身份认证。
   不能满足管理员专用权限时，不部署。不要以一个猜不出的函数名或事件字段代替访问控制。
5. 并发限制设为 1，不配置预置并发。每次调用只运行一轮；代码不实现应用层重试。
   Firebase/Google SDK 可能有内部传输重试，工具不保证每次读取只发一个网络包；
   超时只是停止等待，不代表远端读取已取消。不会因超时产生写入，结束时尝试关闭 Firestore 传输与 Admin app。
6. 具备访问 Google OAuth 和 Firestore 的外网出口、DNS 与 HTTP/2/gRPC 支持。
   若需要新增 NAT、VPC 或其他付费资源，先取得授权，不复制 Windows 的本地 Clash 地址。

## 凭据：只通过受保护的运行时配置注入

- `FIREBASE_PROJECT_ID=mindtrace-prod`
- `FIREBASE_CLIENT_EMAIL`、`FIREBASE_PRIVATE_KEY`：仅在受保护运行时配置中设置真实值。
- `MINDTRACE_FIRESTORE_DIAGNOSTIC_ENABLED=true`：执行窗口开关，执行后立即关闭。
- `MINDTRACE_DIAGNOSTIC_REGION=ap-shanghai`：人工确认的部署地域；若平台提供地域变量也会检查其一致性。
- 不设置 Emulator、自定义 Firestore host 或 `CI` 环境变量。

使用专用且尽可能只读的 Google 服务账号，不赋予写权限；Admin SDK 不受 Firestore 客户端 Rules 约束。
最小权限凭据与生产凭据不同意味着测试不能完全证明生产 IAM 配置正确。
运行时配置的查看、修改权限也必须只给管理员；不要把私钥放进事件、源码、ZIP、构建参数或命令行。
私钥支持真实换行或 `\\n` 表示的换行。工具不读取 `.env.local` 或仓库里的服务账号 JSON。

## 本地构建与依赖打包（不部署）

仓库构建工具使用现有 Node.js 24 和 pnpm 11.8.0；函数产物是 CommonJS JavaScript，
不依赖 Node.js 原生 TypeScript 执行、Next.js、`server-only` 或 TS 路径别名。
现有 `firebase-admin@13.1.0` 声明 Node.js >=18，选择 Node.js 20.19+满足其最低要求；
全部 167 个依赖的 Node.js engines 已与 20.19.0 核对，未发现 `.node`、EXE 或 DLL 平台二进制。
实际加载测试运行于 Windows Node.js 24.17.0；本地没有 Node.js 20.19 或 Linux 容器引擎，
因此没有把这些检查描述为目标 Linux/Node.js 20.19 实机测试通过，目标运行时和包大小上限仍需部署前确认。

```powershell
powershell -NoProfile -File scripts/package-firestore-cloudfunction.ps1
```

脚本兼容 Windows PowerShell 5.1，显式加载 .NET ZIP 程序集；每次生成新的隔离目录和 ZIP，不覆盖旧包。
输出位于已被 Git 忽略的 `.tmp/mindtrace-firestore-readonly-<随机标识>.zip`，入口在 ZIP 根目录，处理方法仍为 `index.main`。
如缓存路径不能自动识别，可使用 `-StoreDirectory` 指向现有本地 pnpm 缓存，不能指向凭据文件。

符号链接失败的具体原因：pnpm 11 的项目注册会在存储目录创建符号链接，常规 isolated 布局也依赖链接。
本方案使用 `--frozen-store` 以只读模式打开现有缓存，避免项目注册；使用 `--node-linker=hoisted`、
`--package-import-method=copy` 和禁用该次命令的全局虚拟存储，避免包链接及跨目录硬链接。不需要管理员权限或修改 Windows 安全设置。

构建只读取三个白名单诊断源文件、已有应用锁文件和开发工具链内的 YAML 解析器。
共享 CRUD runner 通过 TypeScript AST 仅提取原有错误分类器和状态码常量，不把未使用的 CRUD 执行代码带入包内。
从应用锁文件提取 Firebase Admin 的完整依赖闭包，生成独立锁文件，不重新选择版本，不复制整个项目。
pnpm 11 即使指定 `--offline`，其供应链元数据检查仍可能尝试访问 registry：初次排查观察到 DNS 失败后已停止该命令。
打包脚本使用 `--trust-lockfile`，仅信任由当前已安装应用锁文件提取的精确版本/完整性记录，避免额外元数据请求；
不修改项目或系统安全配置，不运行安装脚本。同时为所有打包子进程加载网络拦截器，禁止 HTTP/HTTPS、TCP、TLS、HTTP/2、DNS 和 fetch。
全部依赖来自现有缓存，下载量为 0；缓存不足即失败，不允许自动联网补齐。

未选择 esbuild 单文件打包，因为 Firestore/google-gax 包含动态加载及 protobuf JSON 资源，完整依赖目录更易核验。
ZIP 仅包含入口、三个编译模块、独立 package.json/锁文件及所需 node_modules，不包含安装器缓存或链接。
构建和验证工具本身不进入函数包，不修改生产 Dockerfile 或原有 CloudBase Run 打包流程。

打包器会逐文件扫描凭据/环境文件/平台二进制，并对 ZIP 内所有文件重新校验大小和 SHA-256，然后解压再执行离线验证。
校验包括依赖不能回退到仓库 node_modules、依赖版本属于独立锁文件、全部 Node engines 满足 20.19、SDK/gRPC 加载、
Firestore protobuf 编解码、默认离线成功、运行时开关关闭时拒绝真实事件，以及使用内存生成的虚构 RSA 密钥初始化并关闭 Admin/Firestore。
不会获取 OAuth 令牌、调用文档 get、读取真实私钥或持久化虚构密钥。扫描允许 SDK 文档中的占位 PEM 标记，但拒绝带密钥体的内容。
这些结果证明本地包完整性与离线初始化，不证明云端网络连通或真实凭据权限。

## 管理员部署与一次手动测试（需另行授权）

1. 审核前述权限、地域、同步无重试、运行时、依赖、超时和费用前置条件。
2. 上传独立函数包，处理入口为 `index.main`，保持所有触发器为空，不开 HTTP 访问。
3. 先用 `{ "mode": "offline" }` 手动测试；此步骤不获取 OAuth 令牌、不连接数据库。
4. 注入运行时凭据并打开执行窗口，仅手动同步调用一次：

```json
{
  "mode": "live-readonly",
  "authorizeRead": true,
  "confirmProject": "mindtrace-prod"
}
```

不接受集合名、路径、UID 或凭据等额外字段。函数不会根据事件内容决定读取路径。
默认事件 `{}` 始终为离线，即使运行时已有凭据也不进行真实访问。
调用返回 `{mode, success, records}`；云函数不使用进程退出码，也不调用 `process.exit`。
`success:false` 仍是正常的诊断结果，不能把平台“调用成功”当作 Firestore 成功。

stdout 检索前缀：`[MindTrace Firestore Readonly]`。
记录仅有 `elapsedMs`、固定 `errorCategory`、允许的 `statusCode`、`documentExists`。
OAuth 成功后应出现两条 `read_success`；两个 `documentExists:false` 是预期可接受结果。
OAuth、gRPC 的权限/认证/超时/连接错误沿用现有分类；前置失败为 `preflight_failed`，
传输清理未确认是 `transport_cleanup_unconfirmed`，此时整体不算成功。
不输出原始异常、令牌、凭据、事件、文档正文或任何个人标识。

## 停用、清理与费用

测试后立即关闭执行窗口并撤销调用授权；确认无运行中调用后删除独立函数/版本及其专用运行时凭据。
专用 Google 凭据按授权方案撤销，避免影响生产共用账号；保留脱敏结果，按日志策略清理日志。
不创建任何诊断文档，因此不需要也不允许借此删除历史文档。

可能收费：函数调用、内存×时长、外网出流量、日志存储/查询，以及任何额外 NAT/网络资源。
Firestore 成功路径是两次文档读取（不存在也可能计费），SDK内部重试可能增加请求；写入为 0。
不要假设免费额度、套餐或地域资源免费；以目标账号当前计费页和控制台为准。

参考官方资料（文档存在不同产品/历史版本限制，实际控制台条件必须复核）：

- [运行时迁移与依赖要求](https://cloud.tencent.com/document/product/583/138985)
- [CloudBase 云函数常见问题与调用限制](https://cloud.tencent.cn/document/product/876/18435)
- [控制台测试及网关重试说明](https://cloud.tencent.cn/document/product/583/56125)
- [错误类型与重试策略](https://cloud.tencent.cn/document/product/583/41138)
- [函数计费项](https://cloud.tencent.com/document/product/583/63306)
