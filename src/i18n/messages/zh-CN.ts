export const zhCN = {
  analytics: {
    contactAction: "通过专用隐私邮箱申请删除（不会自动附带凭据）",
    deletionTitle: "申请删除历史分析数据",
    deletionNotice:
      "撤回只停止未来采集，不删除历史事件。可在撤回或注销前自愿导出删除凭据，不强制下载。凭据授权删除对应浏览器标识的数据，不代表自然人；共享浏览器可能包含多人的事件。重新授权或其他浏览器各有独立凭据。凭据丢失后无法按账户定位历史数据。请保密保存文件。只有派生标识发送给 PostHog，秘密仅在此浏览器保留至撤回、注销或清除站点数据。 通过专用邮箱申请会包含发件地址和您自愿附上的凭据，仅用于处理该工单，不关联 Firebase 或发送到分析系统。请勿公开提交秘密。",
    exportAction: "导出删除凭据",
    exported: "已在本机下载凭据，未发送网络请求。",
    unavailable: "当前无可用凭据，请在撤回或注销前导出。",
    contactPending:
      "历史分析数据删除申请暂未开放。专用隐私邮箱尚未配置；受理渠道就绪前分析保持禁用。",

    title: "可选使用情况分析与隐私说明",
    notice:
      "仅在允许后向 PostHog EU Cloud 发送访问、注册完成和日记创建三类事件，用于基本使用统计。使用不关联账户的浏览器随机假名标识，不发送日记内容、情绪、邮箱或页面地址。网络接收方仍可看到 IP。默认关闭，拒绝不影响功能。可在此处或设置页撤回并清除本机分析标识；撤回不自动删除已接收事件。上线前须确认保留期限、处理条款及跨境安排。",
    allow: "允许分析",
    deny: "拒绝或撤回",
    enabled: "已允许",
    disabled: "已关闭",
  },
  metadata: {
    title: "MindTrace",
    description: "个人情绪、压力与睡眠记录工具",
  },
  brand: {
    name: "MindTrace",
    shortDescription: "个人状态记录",
  },
  navigation: {
    account: "个人",
    ariaLabel: "主导航",
    closeMenu: "关闭导航菜单",
    demo: "免费体验",
    history: "历史",
    insights: "洞察",
    language: "语言切换",
    languageMenu: "语言",
    login: "登录",
    longTerm: "长期摘要",
    menu: "菜单",
    more: "更多",
    openMenu: "打开导航菜单",
    overview: "总览",
    plans: "计划",
    productBoundary: "产品边界",
    safety: "安全资源",
    safetyAndBoundary: "安全与边界",
    settings: "设置",
    today: "今日",
    trends: "趋势",
  },
  common: {
    cancel: "取消",
    loading: "正在处理…",
    retryAction: "重试",
    retry: "请稍后重试。",
    required: "必填",
  },
  auth: {
    loginTitle: "登录",
    loginIntro: "继续查看你的个人记录。",
    registerTitle: "创建账户",
    registerIntro: "使用邮箱建立你的私人记录空间。",
    emailLabel: "邮箱",
    passwordLabel: "密码",
    passwordHint: "至少 8 个字符",
    loginAction: "登录",
    registerAction: "注册",
    logoutAction: "退出登录",
    noAccount: "还没有账户？",
    hasAccount: "已经有账户？",
    goToRegister: "创建账户",
    goToLogin: "返回登录",
    errors: {
      invalidCredentials: "邮箱或密码不正确。",
      emailInUse: "该邮箱已注册，请直接登录。",
      weakPassword: "密码至少需要 8 个字符。",
      invalidEmail: "请输入有效邮箱。",
      sessionFailed: "无法建立安全会话，请重试。",
      unknown: "操作未完成，请稍后重试。",
    },
  },
  consent: {
    eyebrow: "首次使用",
    title: "开始使用 MindTrace",
    intro: "完成几项简单设置后，就可以开始记录每天的状态。",
    basicTitle: "使用前确认",
    basicBody:
      "MindTrace 面向成年人，用于记录个人状态和回顾变化。开始前，请确认以下事项。",
    adultTitle: "成年确认",
    adultBody: "MindTrace 仅面向达到所在地区法定成年年龄的用户。",
    adultCheckbox: "我确认自己已达到所在地区的法定成年年龄。",
    boundaryTitle: "产品边界",
    boundaryBody:
      "MindTrace 是个人记录工具，不提供疾病诊断、治疗、药物建议，也不替代专业人员或紧急援助。",
    boundaryCheckbox:
      "我了解 MindTrace 不是医疗诊断或治疗工具，也不提供用药建议或紧急援助。",
    privacyTitle: "隐私说明",
    privacyBody:
      "你的账户信息和个人记录会分别管理，日记正文不会写入常规应用日志。",
    privacyCheckbox: "我已阅读并接受隐私说明。",
    aiTitle: "AI 数据处理说明",
    aiBody:
      "允许 MindTrace 使用你的部分记录生成 AI 辅助反思和建议。AI 不会替你做决定，此项完全可选。",
    aiCheckbox: "我愿意使用可选的 AI 辅助功能。",
    aiOptionalHint: "不同意不会影响记录、历史、趋势或手动计划功能。",
    languageTitle: "显示语言",
    languageBody: "选择你希望使用的界面语言。",
    languageLabel: "语言",
    languageHint: "之后仍可通过页头切换语言。",
    timeZoneTitle: "时间设置",
    timeZoneBody: "MindTrace 会优先使用浏览器检测到的时区。",
    timeZoneLabel: "当前时区",
    timeZoneHint: "用于正确整理每条记录的日期和时间。",
    submit: "继续使用 MindTrace",
    errors: {
      incomplete: "请完成全部确认。",
      invalidTimeZone: "请选择有效的时区。",
      saveFailed: "保存确认失败，请重试。",
    },
  },
  landing: {
    eyebrow: "记录日常，理解长期变化",
    title: "记录每天的状态，更了解长期的自己",
    intro:
      "记录情绪、压力、精力、睡眠和生活事件。MindTrace 帮助你从长期记录中发现变化，并提供 AI 辅助反思和行动建议。",
    actionsLabel: "开始使用 MindTrace",
    startFree: "开始记录",
    demoAction: "体验 AI 反思",
    login: "登录",
    supportingPoints: [
      "每天只需几分钟",
      "长期趋势自动整理",
      "AI 帮助总结和反思，但不会替你做决定",
    ],
    safetyNote:
      "MindTrace 不是医疗诊断或治疗工具。AI 输出仅用于自我反思和低风险计划参考。",
    visualTitle: "今日 MindTrace",
    visualMood: "情绪",
    visualStress: "压力",
    visualReflection: "AI 反思",
    visualReflectionBody:
      "也许可以先看见今天哪里比较沉，再选择一个很小的下一步。",
    visualPrivacy: "隐私优先",
    howTitle: "如何使用",
    howIntro: "从一条简单记录开始，逐步建立只属于你的历史、趋势和行动计划。",
    howSteps: [
      {
        title: "记录今天",
        body: "填写情绪、压力、精力、睡眠和生活事件标签，也可以补充简短文字。",
      },
      {
        title: "查看趋势",
        body: "系统按照你保存记录时的本地日期整理历史、趋势和长期摘要。",
      },
      {
        title: "选择下一步",
        body: "创建手动计划，或让 AI 生成需要你确认的反思和计划建议草稿。",
      },
    ],
    productPreviewTitle: "产品预览",
    productPreviewIntro:
      "从每日记录到 AI 反思和个人历史，快速了解 MindTrace 的核心流程。",
    productPreviewItems: [
      {
        imageSrc: "/images/today-preview.png",
        imageAlt: "MindTrace 每日记录表单预览",
        title: "记录你的每日状态",
        body: "在一个地方记录情绪、压力、精力、睡眠和有意义的生活事件。",
      },
      {
        imageSrc: "/images/ai-feedback-preview.png",
        imageAlt: "MindTrace AI 反思结果预览",
        title: "用 AI 支持反思",
        body: "基于日记记录生成支持性反思。AI 可以帮助你留意模式，但不会替代专业支持，也不会替你做决定。",
      },
      {
        imageSrc: "/images/history-preview.png",
        imageAlt: "MindTrace 个人历史预览",
        title: "建立你的个人历史",
        body: "回看过往记录，理解自己的体验如何随着时间变化。",
      },
    ],
    aiDemoTitle: "可选 AI 反思，边界清晰",
    aiDemoIntro: "AI 功能需要独立同意；不会自动保存计划，也不会替你做决定。",
    aiDemoCards: [
      {
        title: "AI 反馈",
        body: "基于完成反思所需的少量记录内容生成简短反馈，内容通过安全检查后才会展示。",
      },
      {
        title: "长期洞察",
        body: "根据结构化摘要生成谨慎的长期反思草稿，不复制完整日记正文。",
      },
      {
        title: "计划建议",
        body: "AI 可以起草计划建议，但只有你确认后才会保存为正式计划。",
      },
    ],
    benefitsTitle: "为什么使用 MindTrace",
    benefits: [
      {
        title: "隐私优先",
        body: "你的反思会被视为个人数据处理，账号访问和 AI 功能都有清晰的同意边界。",
      },
      {
        title: "理解自己的模式",
        body: "日常记录会逐渐形成历史、趋势和摘要，帮助你看见一段时间里的变化。",
      },
      {
        title: "AI 作为陪伴",
        body: "可选 AI 可以起草温和的反思和计划想法，但是否保存或采取行动始终由你决定。",
      },
    ],
    ctaTitle: "准备开始记录了吗？",
    ctaBody:
      "免费开始，保存你的反思、回看历史，并长期追踪属于自己的模式。AI 功能始终是可选的。",
    footerTitle: "Feedback & Contact",
    footerBody:
      "如果你对 MindTrace 有建议、问题或反馈，我很希望听到早期用户的想法，并继续改进这个产品。",
    footerEmailLabel: "Email:",
    footerEmail: "yigang2790@gmail.com",
  },
  demo: {
    navLabel: "体验页导航",
    eyebrow: "免费体验",
    title: "免费体验一次 MindTrace AI 反思",
    intro:
      "无需创建账号，先体验一次 AI 辅助反思。你输入的内容只用于本次体验，不会保存到个人账户。",
    showcaseEyebrow: "AI 反思预览",
    showcaseTitle: "从一个真实的日记片刻开始",
    showcaseIntro:
      "写下几句此刻在意的事情，MindTrace 会生成一段简短、低风险的反思，让你先感受它如何支持私人的自我理解。",
    formAriaLabel: "AI 反思体验表单",
    useSample: "先用虚构示例试一试",
    sampleNote:
      "虚构示例：今天完成了一项学习任务，下午有点累，晚上想早点休息。",
    languageLabel: "反馈语言",
    inputLabel: "今天你想反思什么？",
    placeholder:
      "例如：今天下班后还是有些紧绷，我想弄清楚为什么这么难放松下来。",
    characterCount: "{current}/{maximum} 字符",
    privacyNotice:
      "请勿输入身份信息、账号、联系方式或紧急求助内容。点击生成表示同意将本次文本发送给第三方 AI 处理；供应商可能按其条款为滥用监测保留输入输出。MindTrace 不保存体验内容。不想发送时，可直接离开，或先使用虚构示例。",
    generate: "生成 AI 反思",
    generating: "正在生成",
    resultEyebrow: "体验结果",
    resultTitle: "AI 反思结果",
    reflectionTitle: "情绪分析",
    suggestionsTitle: "简单建议",
    fallbackReflection:
      "AI 反思暂时不可用。你输入的内容仅用于本次体验，没有保存到 MindTrace。",
    createAccount: "免费开始",
    login: "登录",
    productOverview: "了解 MindTrace 如何运作",
    startFree: "免费开始",
    remaining: "本次浏览器会话还可体验 {count} 次。",
    limitsTitle: "体验说明",
    limits: [
      "每次访问可体验有限次数。",
      "体验内容不会保存，也不会影响已注册用户的数据。",
      "AI 内容仅供反思参考，不提供诊断、治疗、用药或紧急响应建议。",
      "创建免费账号后，可以保存反思、查看历史，并长期追踪自己的模式。",
    ],
    errors: {
      required: "请先写下一点想法。",
      invalid: "输入内容不符合要求，请缩短后再试。",
      limitReached:
        "体验次数已用完或当前使用人数较多，请稍后再试。你仍可继续查看产品介绍。",
      generic: "暂时无法生成 AI 反思，请稍后再试。",
    },
  },
  home: {
    eyebrow: "个人总览",
    title: "今天，想从哪里开始？",
    intro: "记录当下状态，或回顾最近几天的变化。",
    statusLabel: "今日与近期状态",
    loading: "正在整理你的近期状态…",
    loadFailed: "近期状态暂时无法加载，你仍然可以继续记录。",
    todayTitle: "今日状态",
    todayStatus: (entryCount: number) =>
      entryCount > 0 ? `今天已记录 ${entryCount} 次` : "今天还没有记录",
    todayBody: (entryCount: number) =>
      entryCount > 0
        ? "你可以回看已有记录，也可以继续补充此刻的状态。"
        : "花几分钟记下此刻的情绪、压力、精力和睡眠。",
    primaryAction: "记录今天",
    recentTitle: "最近状态",
    recentStatus: (recordedDays: number, totalDays: number) =>
      `最近 ${totalDays} 天记录了 ${recordedDays} 天`,
    latestRecordDate: (date: string) => `最近一次记录：${date}`,
    noRecentData: "还没有近期记录。完成第一次记录后，这里会显示简短回顾。",
    viewInsights: "查看趋势",
    nextTitle: "接下来",
    nextIntro: "选择适合你此刻的下一步。",
    historyAction: "回看历史",
    historyBody: "查看过去的记录",
    insightsAction: "长期回顾",
    insightsBody: "了解一段时间内的变化",
    plansAction: "我的计划",
    plansBody: "查看或创建行动计划",
    aiBoundaryTitle: "AI 仅供反思参考",
    aiBoundaryBody:
      "AI 相关内容仅供反思参考，不提供诊断、治疗、用药或紧急响应建议。",
    safetyAction: "查看安全资源",
    boundaryAction: "查看产品边界",
  },
  journal: {
    today: {
      eyebrow: "状态记录",
      title: "记录此刻的状态",
      intro: "先完成几项简单评分；文字记录是可选的。",
    },
    form: {
      stateSectionTitle: "此刻感受",
      stateSectionBody: "按直觉选择最接近当前状态的分数。",
      sleepSectionTitle: "睡眠与时间",
      noteSectionTitle: "想多写一点吗？（可选）",
      noteSectionBody: "可以简单记下发生了什么，也可以直接保存。",
      moodLabel: "情绪",
      moodHint: "1–10 分，1 分低落，10 分开心（越高心情越好）",
      stressLabel: "压力",
      stressHint: "1–10 分，1 分轻松，10 分紧绷（越高压力越大）",
      energyLabel: "精力",
      energyHint: "1–10 分，1 分疲惫，10 分充沛（越高越有精神）",
      sleepHoursLabel: "睡眠时长",
      sleepHoursHint: "填写昨晚实际睡眠小时数，0–24 小时（如 7.5）",
      hoursUnit: "小时",
      sleepQualityLabel: "睡眠质量",
      sleepQualityHint: "1–10 分，1 分没睡好，10 分睡得很香（越高睡得越好）",
      eventTagsLabel: "生活事件",
      eventTagsHint: "选择 1 到 5 个最相关的标签。",
      noteLabel: "补充记录",
      noteHint: "不需要写得完整，几句话也可以。",
      occurredAtLabel: "发生时间",
      occurredAtHint: "默认是当前时间，你可以按实际情况修改。",
      characters: "字符",
    },
    actions: {
      submit: "保存记录",
      submitting: "正在保存",
      saveChanges: "保存修改",
      savingChanges: "正在保存",
      edit: "编辑记录",
      delete: "删除记录",
      viewEntry: "查看这条记录",
      continueEntry: "继续记录",
      viewHistory: "查看历史",
      loadMore: "加载更多",
      loadingMore: "正在加载",
      backToHistory: "返回历史记录",
    },
    errors: {
      mood: "请输入 1 到 10 的整数。",
      stress: "请输入 1 到 10 的整数。",
      energy: "请输入 1 到 10 的整数。",
      sleepHours: "请输入 0 到 24 之间的数字。",
      sleepQuality: "请输入 1 到 10 的整数。",
      eventTags: "请选择 1 到 5 个不重复的生活事件标签。",
      note: "文字记录不能超过 5000 个字符。",
      occurredAt: "请选择有效的发生时间。",
      invalidRequest: "部分内容不符合要求，请检查标出的字段。",
      loadFailed: "记录加载失败，请稍后重试。",
      saveFailed: "记录未能保存，请稍后重试。",
      deleteFailed: "记录未能删除，请稍后重试。",
      notFound: "无法找到这条记录。",
    },
    success: {
      title: "记录已保存",
      body: "这条记录已经安全保存到你的个人历史中。",
      updatedTitle: "修改已保存",
      updatedBody: "详情已刷新为最新版本。",
    },
    history: {
      eyebrow: "个人历史",
      title: "历史记录",
      intro: "按发生时间从新到旧查看记录，每次只加载一页。",
      loading: "正在加载历史记录…",
      emptyTitle: "还没有记录",
      emptyBody:
        "先去今日记录保存一条状态记录；之后它会出现在这里，列表只展示安全预览。",
      errorTitle: "无法加载历史记录",
      noMore: "已经显示全部记录。",
      noteEmpty: "没有文字记录",
      calendar: {
        heading: "记录月历",
        prevMonth: "上一月",
        nextMonth: "下一月",
        weekdays: ["一", "二", "三", "四", "五", "六", "日"] as const,
        hasEntry: "有记录",
        noEntry: "无记录",
        selectedDayHeading: "当日记录",
        entriesCount: (count: number) => `${count} 条记录`,
        viewDetail: "查看详情",
      },
    },
    detail: {
      eyebrow: "记录详情",
      title: "记录详情",
      loading: "正在加载记录…",
      editTitle: "编辑记录",
      fullNote: "文字记录",
      createdAt: "创建时间",
      updatedAt: "更新时间",
      notFoundTitle: "记录不可用",
      notFoundBody: "这条记录不存在，或你没有权限查看。",
    },
    deleteDialog: {
      title: "确认删除这条记录",
      body: "删除后，这条记录将从当前数据中移除。此操作无法在页面中撤销。",
      confirm: "确认删除",
      deleting: "正在删除",
    },
    eventTags: {
      work: "工作",
      job_search: "求职",
      study: "学习",
      sleep: "睡眠",
      family: "家庭",
      relationship: "亲密关系",
      social: "社交",
      finance: "财务",
      health_routine: "健康习惯",
      travel: "出行",
      other: "其他",
    },
  },
  trends: {
    eyebrow: "最近状态",
    title: "最近 7 天趋势",
    intro: "快速回顾最近 7 天的记录和状态变化。",
    loading: "正在加载最近 7 天趋势…",
    errorTitle: "无法加载趋势",
    errorBody: "趋势数据暂时不可用，请稍后重试。",
    emptyTitle: "最近 7 天还没有记录",
    emptyBody: "先完成几次日常记录，之后就能在这里看到变化。",
    noData: "无记录",
    summaryTitle: (recordedDays: number, totalDays: number) =>
      `${totalDays} 天中有 ${recordedDays} 天留下记录`,
    summaryBody: (totalEntries: number) =>
      `最近 7 天共有 ${totalEntries} 条记录。`,
    signalsTitle: "最近一次记录",
    latestRecordedLabel: (date: string) => `${date} 的状态概览`,
    detailsTitle: "查看完整趋势和每日数据",
    detailsIntro: "展开后可查看五项指标的变化和每天的详细数据。",
    chartAriaLabel: (metric: string) => `${metric}最近 7 天图表`,
    pointAriaLabel: (date: string, value: string) => `${date}：${value}`,
    scaleLabel: (min: number, max: number, unit: string) =>
      `范围 ${min}–${max}${unit}`,
    tableTitle: "每日数据",
    tableIntro: "按日期查看各项状态；未记录的日期显示为空。",
    tableRegionLabel: "最近 7 天趋势数据表，可横向滚动",
    metrics: {
      mood: "情绪",
      stress: "压力",
      energy: "精力",
      sleepHours: "睡眠时长",
      sleepQuality: "睡眠质量",
    },
    units: {
      score: " 分",
      hours: " 小时",
    },
    table: {
      date: "本地日期",
      entryCount: "记录数",
    },
    lineChart: {
      title: "情绪、压力与精力折线趋势",
      yAxisHint: "1–10 分",
      ariaLabel: "最近 7 天情绪、压力与精力多指标折线图",
      pointTooltip: (date: string, metric: string, value: string) =>
        `${date} ${metric}：${value}`,
    },
  },
  longTerm: {
    eyebrow: "长期回顾",
    title: "长期摘要",
    intro:
      "按你的本地日期回顾最近 7、14 或 30 天的记录。基础摘要会根据评分和生活事件标签自动整理，不会复制完整日记正文。",
    loading: "正在加载长期摘要…",
    errorTitle: "无法加载长期摘要",
    errorBody: "长期摘要暂时不可用，请稍后重试。",
    noData: "无记录",
    windowLabel: (days: number) => `${days} 天`,
    summaryTitle: (days: number, startDate: string, endDate: string) =>
      `最近 ${days} 天：${startDate} 至 ${endDate}`,
    summaryBody: (entryCount: number, timeZone: string) =>
      `共汇总 ${entryCount} 条记录，窗口边界采用当前账户时区 ${timeZone}，分组采用记录保存时的本地日期。`,
    aggregationNote:
      "数值字段使用窗口内全部记录的算术平均值；缺失日期保留为空，不会显示为 0。",
    insufficientTitle: "数据仍然不足",
    insufficientBody:
      "这个窗口内还没有可汇总的记录。先记录几天日记后，这里会显示低风险、非诊断性的回顾。",
    commonTagsTitle: "常见生活事件",
    commonTagCount: (count: number) => `共 ${count} 次`,
    noTags: "暂无标签可汇总。",
    patternsTitle: "简短模式",
    noPatterns: "暂无可显示的模式。",
    missingDaysTitle: "缺失日期",
    missingDaysIntro: "这些本地日期在当前窗口内没有记录。",
    missingDaysRegionLabel: "长期摘要缺失日期表，可横向滚动",
    missingState: "状态",
    noMissingDays: "当前窗口内没有缺失日期。",
    noEntryForDay: "无记录",
    insights: {
      title: "AI 长期洞察草稿",
      intro:
        "可选功能：AI 只会基于长期摘要生成自我反思草稿，仅供反思参考，不是医疗建议，也不会自动创建计划或替你做决定。",
      disclaimer: "AI 洞察仅供自我反思参考，不是诊断、治疗或用药建议。",
      noAutoPlan: "保存洞察只会保留这份草稿，不会自动创建行动计划。",
      generate: "生成长期洞察草稿",
      generating: "正在生成洞察",
      save: "保存洞察",
      saving: "正在保存",
      dismiss: "忽略洞察",
      dismissing: "正在忽略",
      historyTitle: "历史洞察草稿",
      emptyHistory: "还没有长期洞察草稿。",
      statuses: {
        draft: "待确认",
        saved: "已保存",
        dismissed: "已忽略",
      },
      patternsTitle: "可能的模式",
      strengthsTitle: "可以保留的部分",
      watchPointsTitle: "可以继续观察",
      suggestionsTitle: "温和建议",
      consentRequired:
        "需要先同意 AI 数据处理说明，系统才会发送生成洞察所需的摘要信息。",
      insufficientData:
        "当前记录还不足以生成长期洞察。继续记录几天后再来试试。",
      fallback: "本次未能生成可用洞察，请稍后再试。",
      generatedStatus: "已生成洞察草稿，保存前请确认内容是否适合你。",
      savedStatus: "洞察已保存。",
      dismissedStatus: "洞察已忽略。",
      errors: {
        generic: "长期洞察暂时不可用，请稍后重试。",
        saveFailed: "洞察未能保存，请稍后重试。",
        dismissFailed: "洞察未能忽略，请稍后重试。",
      },
    },
  },
  plans: {
    eyebrow: "行动计划",
    title: "长期计划",
    intro: "创建手动计划，或让 AI 生成需要你确认的计划建议草稿。",
    loading: "正在加载计划…",
    emptyTitle: "还没有计划",
    emptyBody:
      "可以先创建一个手动计划。AI 计划建议只是可选草稿，保存前必须由你确认。",
    errorTitle: "无法加载计划",
    errorBody: "计划暂时不可用，请稍后重试。",
    noDescription: "没有描述。",
    actionsTitle: "行动项",
    noActions: "还没有行动项。",
    meta: (status: string, frequency: string) =>
      `状态：${status}；签到频率：${frequency}`,
    form: {
      titleLabel: "计划标题",
      descriptionLabel: "计划描述",
      actionTitleLabel: "行动项标题",
    },
    actions: {
      create: "创建计划",
      creating: "正在创建",
      delete: "删除计划",
      addAction: "添加行动项",
      completeAction: "标记完成",
    },
    suggestions: {
      title: "AI 计划建议草稿",
      intro:
        "可选功能：AI 只会根据长期摘要生成计划建议草稿，仅供反思参考，不会自动创建计划。保存前需要你确认。",
      disclaimer: "AI 建议仅供反思参考，不是诊断、治疗或医疗建议。",
      windowLabel: "摘要窗口",
      generate: "生成计划建议草稿",
      generating: "正在生成草稿",
      save: "保存为计划",
      saving: "正在保存",
      dismiss: "忽略建议",
      dismissing: "正在忽略",
      actionsTitle: "建议行动项",
      rationaleTitle: "建议依据",
      consentRequired:
        "需要先同意 AI 数据处理说明，系统才会发送生成建议所需的摘要信息。",
      insufficientData:
        "当前记录还不足以生成计划建议。继续记录几天后再来试试。",
      fallback: "本次未能生成可用建议，请稍后再试。",
      generatedStatus: "已生成草稿，保存前请确认内容是否适合你。",
      savedStatus: "草稿已保存为正式计划。",
      dismissedStatus: "草稿已忽略。",
      errors: {
        generic: "计划建议暂时不可用，请稍后重试。",
        saveFailed: "草稿未能保存为计划，请稍后重试。",
        dismissFailed: "草稿未能忽略，请稍后重试。",
      },
    },
    statuses: {
      active: "进行中",
      completed: "已完成",
      paused: "已暂停",
      abandoned: "已放弃",
    },
    actionStatuses: {
      todo: "待完成",
      done: "已完成",
      skipped: "已跳过",
    },
    frequencies: {
      none: "不提醒",
      daily: "每日",
      weekly: "每周",
    },
    errors: {
      actionTitleRequired: "请填写行动项标题。",
      saveFailed: "计划未能保存，请稍后重试。",
      deleteFailed: "计划未能删除，请稍后重试。",
    },
  },
  aiFeedback: {
    eyebrow: "可选功能",
    title: "AI 支持性反馈",
    intro:
      "你可以选择让 AI 对这条记录生成一段简短反思和至多一条低风险建议，仅供反思参考。",
    disclaimer:
      "这是一条记录辅助信息，不是诊断、治疗或用药建议，也不能替代专业人员或紧急服务。",
    actions: {
      generate: "生成 AI 反馈",
      checking: "正在检查同意状态",
      generating: "正在生成反馈",
    },
    consent: {
      title: "AI 数据处理说明",
      body: "生成反馈时，系统会把完成本次反思所需的状态评分、生活事件标签、部分日记文字和近期趋势摘要发送给第三方 AI 服务。",
      optional:
        "AI 反馈完全可选。拒绝不会影响日记、历史或趋势功能，也不会向第三方 AI 服务发送内容。",
      dataItems: [
        "不会发送你的邮箱、登录凭证或其他不必要的账户信息。",
        "第三方 AI 服务可能为防止滥用而处理或保留请求和结果。",
        "你可以拒绝，并继续正常使用 MindTrace 的基础记录功能。",
      ],
      decline: "拒绝并关闭",
      accept: "同意并生成",
      saving: "正在保存选择",
      declinedStatus:
        "你已拒绝 AI 数据处理。本条记录不会发送给第三方 AI 服务，基础记录功能仍可正常使用。",
    },
    status: {
      generated: "支持性反馈",
      supportive: "建议先获得现实支持",
      crisis: "请立即寻求紧急支持",
      fallback: "暂时无法生成 AI 反馈",
    },
    suggestionsTitle: "可以考虑",
    fallback: {
      "not-configured": "AI 功能暂时不可用。你的日记仍已保存，可稍后再试。",
      timeout: "AI 响应时间较长，请稍后再试。你的日记仍已保存。",
      "rate-limited": "当前使用人数较多，请稍后再试。",
      unavailable: "AI 暂时不可用，请稍后再试。",
      blocked: "本次内容未能通过安全检查，因此没有展示 AI 结果。",
      invalid: "本次 AI 结果未能通过安全检查，因此没有展示。",
      generic: "本次未能生成可用反馈，请稍后再试。",
    },
    errors: {
      consentCheck: "无法确认 AI 同意状态，请稍后重试。",
      consentSave: "无法保存 AI 数据处理选择，请重试。",
      notFound: "无法为这条记录生成反馈。",
      timeout: "反馈请求超时，请稍后重试。",
      rateLimited: "反馈请求过多，请稍后重试。",
      generic: "反馈暂时不可用，请稍后重试。",
    },
    generated: {
      fallbackReflection:
        "你的记录已经保存。AI 反馈目前不可用，你仍可以稍后回看自己的记录。",
    },
    supportive: {
      reflection:
        "听起来你现在可能承受着很强的痛苦。MindTrace 无法判断紧急程度，也不能提供紧急援助。",
      suggestions: [
        "请现在联系一位你信任的人或专业支持，并直接说明你需要陪伴或帮助。",
      ],
    },
    crisis: {
      reflection:
        "你描述的情况可能涉及当前的紧急危险。MindTrace 不能提供紧急援助。",
      suggestions: [
        "如果危险正在发生，请立即联系当地紧急服务或前往最近的急诊机构。",
        "请现在联系一位可信任的人，清楚告诉对方你需要立即陪伴或帮助，并尽量不要独处。",
        "你也可以打开 MindTrace 的安全资源页面查找进一步支持。",
      ],
    },
  },
  settings: {
    title: "设置",
    accountSection: "账户状态",
    timeZoneLabel: "当前时区",
    accessReady: "个人功能已启用",
    accessPending: "尚未完成成年确认和当前版本同意",
    continueConsent: "继续完成确认",
    feedbackTitle: "你的反馈很重要",
    feedbackBody:
      "我们正在改进 MindTrace，希望了解哪些功能对你最有帮助，以及你最希望我们继续优化什么。",
    feedbackAction: "帮助我们改进 MindTrace",
    theme: {
      title: "界面主题",
      description:
        "选择你更舒服的界面主色调，设置会自动保存在当前浏览器中，浅色与夜间模式均会同步适配。",
      groupLabel: "选择界面主题配色",
      options: {
        forest: "森系墨绿",
        ocean: "雾蓝晴空",
        amber: "暖杏微光",
        lavender: "暮色丁香",
        slate: "极简岩灰",
      },
    },
  },
  boundary: {
    title: "产品边界",
    intro:
      "MindTrace 帮助成年人记录情绪、压力、精力、睡眠和生活事件，并观察个人记录中可能出现的规律。",
    notTherapyTitle: "不是治疗或诊断工具",
    notTherapyBody:
      "MindTrace 不诊断任何疾病，不提供药物建议，也不替代医生、心理咨询师或其他专业人员。",
    uncertaintyTitle: "谨慎描述规律",
    uncertaintyBody:
      "AI 反馈只会描述可能的关联，不会把相关性表述为确定的因果关系。",
    controlTitle: "你控制自己的数据",
    controlBody:
      "你的个人记录需要登录后才能访问。AI 功能需要单独同意，是否保存建议或采取行动始终由你决定。",
  },
  safety: {
    title: "危机与安全资源",
    urgentTitle: "如果危险正在发生",
    urgentBody:
      "如果你或他人可能立即受伤，请立即联系当地紧急服务，或前往最近的急诊机构。",
    contactTitle: "现在联系一个人",
    contactBody:
      "尽量不要独处。联系一位你信任的人，直接告诉对方你现在需要陪伴或帮助。",
    professionalTitle: "寻求专业支持",
    professionalBody:
      "联系当地心理健康专业人员、危机热线或医疗机构。MindTrace 不能提供紧急援助。",
    availability: "此页面始终免费，无需登录。",
  },
  notFound: {
    title: "页面不存在",
    action: "返回 MindTrace",
  },
  api: {
    unauthorized: "需要登录。",
    consentRequired: "需要先完成成年确认和当前版本同意。",
  },
} as const;

type WidenMessages<T> = T extends (...args: infer Args) => infer Return
  ? (...args: Args) => WidenMessages<Return>
  : T extends string
    ? string
    : T extends number
      ? number
      : T extends boolean
        ? boolean
        : T extends readonly (infer Item)[]
          ? WidenMessages<Item>[]
          : T extends object
            ? { [Key in keyof T]: WidenMessages<T[Key]> }
            : T;

export type Messages = WidenMessages<typeof zhCN>;
