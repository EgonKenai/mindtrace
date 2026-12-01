export const cnLanding = {
  metaTitle: "MindTrace — 每天 1 分钟，看清情绪、压力与睡眠的真实变化",
  metaDescription:
    "MindTrace 是面向成年人的日常情绪、压力、睡眠与生活事件记录工具，帮助你以清晰、克制的方式看见自身状态变化。",
  brand: "MindTrace",
  navAriaLabel: "主导航",
  nav: {
    login: "登录",
    register: "注册",
    safety: "安全与危机资源",
    privacy: "隐私与产品边界",
  },
  hero: {
    title: "每天 1 分钟，看清情绪、压力与睡眠的真实变化",
    subtitle:
      "以轻盈、克制的方式记录每日状态与生活事件，通过趋势曲线、日历绿点与可选阶段洞察，把零散感受整理成清晰可见的生活节奏。",
    primaryCta: "立即注册",
    secondaryCta: "已有账号登录",
    boundaryNote: "面向成年人的个人日常记录与反思工具 · 安全资源始终免费开放",
  },
  featuresHeading: "核心功能一览",
  featuresIntro:
    "从每天 1 分钟的轻记录出发，按自己的节奏观察变化与安排小步骤。",
  features: [
    {
      id: "today",
      step: "01",
      screenshot: "today.png",
      routeLabel: "/cn/auth/today",
      title: "每日轻记录",
      description:
        "用 1–10 分快速记录情绪、压力、精力与睡眠质量，填上昨晚睡眠时长并点选生活事件标签；想写时再补充几句文字，轻松无负担。",
      alt: "每日轻记录页面预览",
    },
    {
      id: "trends",
      step: "02",
      screenshot: "trends.png",
      routeLabel: "/cn/auth/trends",
      title: "情绪、压力与精力趋势图",
      description:
        "支持最近 7 天与 30 天切换，通过清晰的多指标趋势曲线与均值摘要，直观看见起伏规律；未记录日期不按 0 计入，还原真实状态。",
      alt: "情绪、压力与精力趋势图页面预览",
    },
    {
      id: "history",
      step: "03",
      screenshot: "history.png",
      routeLabel: "/cn/auth/history",
      title: "日历绿点回顾",
      description:
        "按月历呈现记录轨迹，有记录的日期下方亮起绿点，无记录日期以灰点区分；轻点任意有记录的日期即可直接查看或修改当天内容。",
      alt: "日历绿点回顾页面预览",
    },
    {
      id: "plans",
      step: "04",
      screenshot: "plans.png",
      routeLabel: "/cn/auth/plans",
      title: "长期洞察与小计划",
      description:
        "按 7 / 14 / 30 天回顾周期长期摘要，随时创建或调整低门槛个人行动小计划；按需授权后还可获取温和的阶段洞察与行动建议草稿。",
      alt: "长期洞察与小计划页面预览",
    },
    {
      id: "safety",
      step: "05",
      screenshot: "safety.png",
      routeLabel: "/cn/safety",
      title: "安全边界与数据自主",
      description:
        "安全与危机资源始终免登录免费开放；不启用第三方追踪分析，登录后支持随时导出个人 JSON 数据及 30 天冷静期账户删除。",
      alt: "安全边界与数据自主页面预览",
    },
  ] as const,
  bottomCta: {
    title: "用 1 分钟，记下今天的状态",
    subtitle:
      "注册后即可开始记录，智能辅助功能完全按需授权，基础功能与安全资源随时可用。",
    primaryCta: "立即注册",
    secondaryCta: "已有账号登录",
  },
  footer: {
    disclaimerTitle: "非医疗免责声明",
    disclaimerBody:
      "MindTrace 仅面向成年人用于个人情绪、压力、睡眠与生活事件的日常记录与自我反思，不提供医疗诊断、疾病评估、心理治疗、用药建议或紧急危机干预。如果你或身边的人正面临即刻的人身安全风险，请立即联系当地紧急服务或尽快前往最近的急诊医疗机构寻求当面帮助。",
    safetyLink: "安全与危机资源",
    privacyLink: "隐私与产品边界",
  },
} as const;
