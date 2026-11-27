export const cnPublicPages = {
  brand: "MindTrace（中国大陆版）",
  skipToContent: "跳至正文内容",
  navAriaLabel: "中国大陆版公开页面导航",
  nav: {
    safety: "安全与危机资源",
    privacy: "隐私与产品边界",
    login: "前往登录",
  },
  footerNote:
    "本页面为中国大陆版独立公开信息页，始终免费、无需登录，不依赖账户状态、数据库或第三方分析服务。",
  safety: {
    metaTitle: "安全与危机资源（中国大陆版）",
    metaDescription:
      "MindTrace 中国大陆版免费、免登录的安全与危机支持指引及非医疗产品边界说明。",
    eyebrow: "始终免费 · 无需登录",
    title: "安全与危机资源",
    availability:
      "此页面始终免费、无需登录，不受账户状态、付费权益或功能开关限制。",
    boundaryBanner:
      "重要提示：MindTrace 是个人情绪、压力、睡眠与生活事件记录工具，不是医疗诊断、治疗、心理咨询或紧急救援服务，不能提供实时危机干预，也不能替你联系紧急服务。",
    cards: {
      urgent: {
        id: "cn-safety-urgent",
        title: "如果危险正在发生",
        body: "如果你或身边的人正面临即刻的人身安全风险或强烈自伤、伤人冲动，请立即联系当地紧急服务，或尽快前往最近的急诊医疗机构寻求当面帮助。",
        emphasis:
          "MindTrace 无法实时评估紧急程度，也不会自动报警或替代紧急救援。",
      },
      trustedPerson: {
        id: "cn-safety-trusted",
        title: "现在联系一位可信任的人",
        body: "在感到非常艰难或不安时，请尽量不要独处。可以现在联系一位你信任的家人、朋友或同事，直接告诉对方你此刻需要陪伴或现实帮助。",
      },
      professional: {
        id: "cn-safety-professional",
        title: "寻求专业支持与渠道核验说明",
        body: "你可以联系当地正规医院精神心理科、具备资质的心理健康专业人员，或通过当地卫生健康部门与官方公益渠道查询当前有效的心理援助方式。",
        verificationNote:
          "为避免展示过期、失效或未经核实的联系信息，本页不收录未经人工定期核验的第三方热线电话；若未来上线地区资源清单，将明确标注信息来源、最后核验日期与复核周期。",
      },
      productBoundary: {
        id: "cn-safety-boundary",
        title: "产品边界与自动检测局限",
        body: "MindTrace 不提供疾病诊断、临床分诊、药物建议或治疗方案。系统内置的安全检测仅用于停止普通 AI 建议流程并展示受控安全提示，自动检测可能存在漏报或误报，不能替代专业人员判断。",
      },
    },
    relatedHeading: "相关公开说明",
    relatedPrivacyLink: "查看隐私与产品边界说明",
    relatedLoginLink: "返回中国大陆版登录入口",
  },
  privacy: {
    metaTitle: "隐私与产品边界说明（中国大陆版）",
    metaDescription:
      "MindTrace 中国大陆版隐私保护、数据最小化、可选 AI 授权、数据导出与 30 天冷静期账户删除说明。",
    eyebrow: "始终免费 · 无需登录",
    title: "隐私与产品边界说明",
    availability:
      "此页面始终免费、无需登录。以下说明仅适用于 MindTrace 中国大陆版，不替代正式上线前完成的法律文本审阅。",
    cards: {
      isolationAndBoundary: {
        id: "cn-privacy-boundary",
        title: "双版本隔离与产品边界",
        body: "MindTrace 中国大陆版与国际版采用独立账户与独立数据存储架构，不会根据 IP 地址或界面语言自动切换用户数据库。本产品仅面向成年人用于个人日常记录与自我反思，不提供医疗诊断、治疗、用药建议或紧急响应服务。",
      },
      dataMinimization: {
        id: "cn-privacy-minimization",
        title: "数据最小化与日志保护",
        body: "系统仅收集提供身份验证、成年与同意记录、日记评分与文字、趋势汇总及可选 AI 功能所需的最小数据；不收集身份证号、护照、精确位置、通讯录、麦克风或相册。日记正文、身份令牌与密钥默认不写入常规应用日志。",
      },
      aiConsent: {
        id: "cn-privacy-ai",
        title: "可选 AI 辅助与独立授权",
        body: "AI 反馈、长期洞察与计划建议草稿均属于独立可选功能。拒绝或撤回 AI 数据处理同意后，不会影响基础记录、历史查看与趋势功能；主动触发 AI 时仅发送完成该次任务所需的最小化内容，不发送邮箱、登录凭据或无关历史原文，且 AI 不会替你作决定。",
      },
      exportAndDeletion: {
        id: "cn-privacy-control",
        title: "个人数据导出与账户删除",
        body: "登录后经近期身份验证，你可以随时将个人账户资料、同意记录、日记与已生成的有效反馈导出为本地 JSON 文件。提交账户删除申请后，账户会立即冻结并退出全部登录会话；30 天冷静期结束后永久删除个人数据，冷静期内未进入删除处理前可重新验证并撤销申请。",
      },
      analyticsDisabled: {
        id: "cn-privacy-analytics",
        title: "第三方分析与追踪状态",
        body: "中国大陆版当前不启用 PostHog，也不进行第三方广告追踪、用户画像销售或未经同意的模型训练。访问本公开页面不会写入跟踪标识，也不会向第三方分析服务发送事件。",
      },
    },
    relatedHeading: "相关公开说明",
    relatedSafetyLink: "查看安全与危机资源",
    relatedLoginLink: "返回中国大陆版登录入口",
  },
} as const;
