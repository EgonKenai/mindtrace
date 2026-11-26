# MindTrace

MindTrace is a private mood, stress, sleep, and life-event journal for adults. It helps people record daily state, review trends, understand longer-term patterns, and turn reflections into user-confirmed action plans.

MindTrace is not a medical product. It does not diagnose, treat, provide medication guidance, replace professional care, or provide emergency-response advice. AI-generated content is for reflection only.

## Live Demo

- Live app: https://mindtrace-smoky.vercel.app/
- English: https://mindtrace-smoky.vercel.app/en
- Chinese: https://mindtrace-smoky.vercel.app/zh-CN

## Project Snapshot

| Area               | Final MVP status                                                                        |
| ------------------ | --------------------------------------------------------------------------------------- |
| Deployment         | Vercel demo deployment                                                                  |
| Default route      | Root path defaults to English at `/en`                                                  |
| Languages          | English and Simplified Chinese; Chinese remains available at `/zh-CN`                   |
| Onboarding         | Adult confirmation, product boundary, privacy notice, time zone, and language selection |
| Journal            | Daily entries with mood, stress, energy, sleep, tags, note, history, edit, and delete   |
| Trends             | Recent 7-day trends grouped by the local date saved with each record                    |
| Long-term review   | 7, 14, and 30 day summaries from structured record data                                 |
| Plans              | Manual plans and action items                                                           |
| Gemini AI          | AI feedback, long-term insight drafts, and plan suggestion drafts                       |
| Human confirmation | AI-generated plan suggestions are never saved as plans until the user confirms          |

## What It Does

- Records mood, stress, energy, sleep hours, sleep quality, life-event tags, optional notes, and occurrence time.
- Shows history with safe previews and stable pagination.
- Aggregates recent trends without turning missing days into zero.
- Builds deterministic long-term summaries from structured journal data.
- Lets users create manual action plans and mark action items complete.
- Uses Gemini to draft supportive feedback, long-term insights, and plan suggestions after separate AI data processing consent.
- Keeps AI output as draft material unless the user chooses to save or act on it.

## AI Safety Boundaries

MindTrace treats journal text as private, sensitive, and untrusted input.

- It is not a medical, diagnostic, therapy, medication, or emergency-response product.
- AI content is for reflection only.
- Browser code never receives Gemini API keys or Firebase Admin credentials.
- Gemini calls run only through server-side code.
- AI requests use minimized inputs rather than full account profiles.
- Crisis and high-risk flows use fixed product copy rather than normal AI generation.
- Model output must pass strict schema validation and local safety validation.
- Invalid, unsafe, malformed, blocked, timed-out, or unavailable AI output is discarded and replaced with safe fallback copy.
- The app does not expose prompts, raw Gemini output, provider errors, tokens, cookies, or Firebase Admin secrets to users.

## AI-Human Responsibility Split

- The user writes journal records and chooses what to save.
- The AI drafts feedback, long-term insight text, and plan suggestion ideas.
- The system validates schema, safety, access control, and consent before showing AI output.
- The user decides whether a draft is useful.
- The user must explicitly confirm before an AI-generated plan suggestion becomes a saved plan.

## Judge Demo Flow

1. Open the live demo at https://mindtrace-smoky.vercel.app/.
2. Confirm the root route opens the English experience at `/en`.
3. Switch to `/zh-CN` or use the header language switcher to show bilingual support.
4. Register or log in with a fictional demo account.
5. Complete onboarding, including language selection and time zone.
6. Create a journal entry from Today.
7. Open History, review the entry, and show edit/delete controls.
8. Open Trends to show recent structured aggregation.
9. Open Long-term Summary and switch between 7, 14, and 30 day windows.
10. Open Plans, create a manual plan, and add an action item.
11. Open an entry and generate Gemini AI feedback after AI consent.
12. Open Long-term Summary and generate a Gemini long-term insight draft.
13. Open Plans and generate a Gemini plan suggestion draft.
14. Show that AI plan suggestions require user confirmation before saving.
15. Point out the product boundary: reflection support only, not diagnosis or treatment.

## Tech Stack

- Next.js App Router, React, TypeScript
- Firebase Authentication
- Firestore with Firebase Admin SDK on the server
- Gemini via the official `@google/genai` SDK in server-only modules
- Zod-style validation at API and model boundaries
- Vitest for unit and integration tests
- Playwright for browser E2E tests
- GitHub Actions for quality, integration, and E2E workflows
- Vercel for the public demo deployment

## Local Development

Prerequisites:

- Node.js 24
- pnpm 11
- Java 21 for Firebase Emulator tests

Install dependencies:

```powershell
pnpm install --frozen-lockfile
```

Create local environment configuration from the example file if needed:

```powershell
Copy-Item .env.example .env.local
```

Do not commit `.env.local` or real secrets.

Run the app locally:

```powershell
pnpm dev
```

Local URLs:

- English: http://localhost:3000/en
- Chinese: http://localhost:3000/zh-CN

AI feedback, plan suggestion drafts, and long-term insight drafts default to Gemini when `AI_PROVIDER` is omitted. To use Gemini, configure these server-only values:

```text
AI_PROVIDER=gemini
GEMINI_API_KEY=
GEMINI_MODEL=
GEMINI_PROVIDER_TIMEOUT_MS=30000
```

To test Alibaba Cloud Model Studio / Bailian through its OpenAI-compatible Chat Completions API, select Qwen and configure:

```text
AI_PROVIDER=qwen
QWEN_API_KEY=
QWEN_BASE_URL=
QWEN_MODEL=qwen3.8-flash
GEMINI_PROVIDER_TIMEOUT_MS=30000
```

`QWEN_BASE_URL` is the OpenAI-compatible base URL for the chosen Alibaba Cloud region/workspace and must not include `/chat/completions`. The selected provider is used consistently for AI feedback, plan suggestion drafts, and long-term insight drafts. Local strict schema validation, output safety validation, fallbacks, and user confirmation before saving an AI-generated plan remain provider-independent. Never use a `NEXT_PUBLIC_` prefix for provider secrets.

## Testing

```powershell
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test:unit
pnpm test:integration
pnpm test:e2e
pnpm build
git diff --check
```

Integration and E2E tests use Firebase Emulator and fictional test data. They should not use real user data or real production Firebase credentials.

## Current Limitations

- Full production hardening is future work.
- Mainland China access may be unstable because the current demo uses international hosting and Google/Firebase/Gemini-related infrastructure.
- Payment, account deletion, PDF export, production observability, and incident monitoring are not implemented yet.
- The demo is an MVP for evaluation and portfolio review, not a commercial medical product.
- AI output is draft reflection material and should not be treated as professional advice.

## Documentation

- [Product overview](docs/PRODUCT.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Privacy](docs/PRIVACY.md)
- [AI safety](docs/AI_SAFETY.md)
- [Project overview](docs/PROJECT_OVERVIEW.md)
- [Demo guide](docs/DEMO_GUIDE.md)
- [Submission summary](docs/SUBMISSION_SUMMARY.md)
- [Portfolio notes](docs/PORTFOLIO_NOTES.md)
- [Final demo checklist](docs/FINAL_DEMO_CHECKLIST.md)
- [Isolated China journal development and local acceptance](docs/CHINA_JOURNAL_WIRING.md) (not enabled in production)

## Chinese Summary

MindTrace 是一个面向成年人的情绪、压力、睡眠和生活事件记录 MVP。它支持英文和中文演示，默认入口为英文 `/en`，中文版本位于 `/zh-CN`。用户可以记录日常状态、查看趋势和长期摘要、创建手动计划，并在单独同意后使用 Gemini 生成反思、长期洞察和计划建议草稿。

MindTrace 不是医疗产品，不提供诊断、治疗、用药或紧急响应建议。AI 内容仅供反思参考，系统会进行严格的 schema 与安全校验，AI 计划建议必须由用户确认后才会保存。

## PostHog V1（待审核，未上线）

仅 `APP_MARKET=global`、Firebase Auth、Firestore 且配置有效公开
`POSTHOG_PROJECT_KEY=phc_...` 时挂载独立分析同意组件。Project ID 364088
不是初始化 key；接收地址固定为 `https://eu.i.posthog.com`。
默认关闭，不补发历史事件。允许、拒绝和 Settings 撤回入口使用相同按钮样式。
运行 `node scripts/test-analytics-browser.cjs` 可用本机 Chrome 离线拦截实际 SDK 请求。
实现与回滚详见 `docs/POSTHOG_V1_IMPLEMENTATION.md`。

### PostHog V1 阻断项修复补充

仅 POSTHOG_ENABLED=true 加 global/Firebase/Firestore/有效公开 key 才挂载，缺省关闭；.env.example 明确 false。
注销先使分析版本与内存会话失效，取消待完成 SDK 初始化，不依赖停止回调已就绪。
旧标签页不会因服务端环境变化即时停止，需撤回/注销/硬刷新；未引入远程 kill endpoint。
本次不新增 API 或数据集合。历史删除只提交设计，新增受理存储和导出/删除责任须批准后再实现。
验收为 PASS WITH BLOCKERS，完整 Firebase E2E、删除流程及后台隐私设置仍阻止上线。
详见 docs/POSTHOG_V1_REMEDIATION.md 和 docs/POSTHOG_DELETION_DESIGN.md。

### PostHog 方案 A 人工删除

浏览器同意后生成 256 位删除秘密，按版本/EU 项目域 SHA-256 派生 ID；仅 ID 发给 PostHog。原秘密本地保存，可自愿导出，撤回/注销清理；导出文件自行保管。
不关联 Firebase UID，不新增在线 API 或集合；无凭据不能根据账户恢复历史标识。共享浏览器和每次新授权的范围分别告知。
ANALYTICS_DELETION_PRIVACY_EMAIL 默认空，与普通反馈邮箱分离。未配置显示“历史分析数据删除申请暂未开放”，保持采集硬关闭；撤回不受影响。
邮箱链接不自动提交或附上秘密，人工邮箱会收到发件地址/自愿附件，需独立最小权限、工单保留和清理政策；不得写普通日志、报表或分析。
方案 A 的人工受理记录不在应用数据库，仍属于受限运营数据，需记录处理、保留和删除责任。
详细凭据格式、离线工具、模拟预览和工单见 docs/POSTHOG_MANUAL_DELETION_RUNBOOK.md；交付与阻断见 docs/POSTHOG_SCHEME_A_IMPLEMENTATION.md。继续 POSTHOG_ENABLED=false。
