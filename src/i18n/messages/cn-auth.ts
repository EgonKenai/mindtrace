export const cnAuth = {
  brand: "MindTrace",
  login: "登录",
  register: "注册",
  onboarding: "使用前确认",
  overview: "个人入口",
  email: "邮箱",
  code: "六位验证码",
  send: "获取验证码",
  verify: "确认验证码",
  adult: "我已年满 18 周岁",
  privacy: "我已阅读并接受隐私说明",
  boundary: "我理解这不是医疗诊断或治疗工具",
  ai: "允许使用记录生成 AI 辅助反思和建议（可选）",
  policyTitle: "隐私与使用说明",
  privacyNote:
    "邮箱用于验证身份，账户与同意状态会保存到个人账户服务中。本工具仅供成年人记录与反思，不替代专业人员或紧急服务。",
  aiNote:
    "AI 功能可选，不同意仍可使用基础功能。主动使用 AI 时，最小化后的记录可能发送给第三方 AI 服务；第三方可能为滥用监测保留提示词和输出。AI 不替你作出决定。",
  continue: "继续",
  personal: "个人",
  logout: "退出登录",
  busy: "正在处理…",
  error: "暂时无法完成，请检查验证码是否有效或稍后重新开始。",
  limited: "操作频繁，请稍后再试。",
  sent: "验证码已请求，请在有效期内完成验证。",
  sentTo: "验证码已发送至：",
  ready: "基础确认已完成。",
  isolated: "此入口与原有账户系统独立。",
  safety:
    "AI 仅供反思和低风险计划参考，不提供用药或紧急响应建议，重要决定由你做出。",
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
  deletion: {
    title: "账户删除",
    description:
      "提交删除申请后，账户将立即冻结并退出全部登录会话；30 天冷静期结束后，个人日记、同意记录与登录凭据将被永久删除且无法恢复。",
    coolingOffHint:
      "冷静期内、删除任务进入处理前，你可以重新验证身份并撤销本次删除申请。",
    loading: "正在加载账户删除状态…",
    confirmLabel:
      "我理解提交后账户将立即冻结并退出登录，30 天冷静期后将永久删除全部个人数据且无法恢复",
    requestButton: "申请删除账户",
    requestingButton: "正在提交删除申请…",
    cancelButton: "撤销删除申请",
    cancellingButton: "正在撤销删除申请…",
    refreshButton: "刷新状态",
    reloginLink: "前往重新登录",
    activeTitle: "当前存在进行中的账户删除申请",
    requestedAtLabel: "申请时间",
    scheduledAtLabel: "预计永久删除时间",
    statusLabel: "当前状态",
    states: {
      requested: "冷静期等待中（可撤销）",
      processing: "正在执行删除（不可撤销）",
      retry_wait: "正在等待重试（不可撤销）",
      reconciliation_required: "正在核验删除进度（不可撤销）",
      failed: "删除处理受阻，账户保持冻结（不可撤销）",
    },
    cannotCancelHint:
      "该删除申请已进入执行阶段，无法由用户自行撤销，账户将保持冻结直至删除完成。",
    requestSuccess:
      "已提交账户删除申请，当前登录会话已撤销。账户已进入 30 天冷静期，预计永久删除时间：",
    cancelSuccess: "已撤销账户删除申请，账户已恢复正常使用。",
    errors: {
      RECENT_AUTH_REQUIRED:
        "为保障账户安全，请先退出并重新登录验证身份后，再执行账户删除或撤销操作。",
      DELETION_ALREADY_REQUESTED:
        "当前已有进行中的账户删除申请，无需重复提交。",
      DELETION_CANCEL_CONFLICT:
        "删除任务状态已变更，暂时无法撤销，请刷新状态后确认。",
      DELETION_CANCEL_REJECTED: "当前删除申请已超过可撤销阶段，无法撤销。",
      DELETION_REQUEST_REJECTED: "当前账户状态暂不支持提交删除申请。",
      UNAUTHENTICATED: "登录状态已失效，请重新登录后再试。",
      UNAVAILABLE: "账户删除服务暂不可用，请稍后再试。",
    },
  },
  export: {
    title: "数据导出",
    description:
      "你可以将个人账户信息、同意记录、日记与反馈记录导出为一份本地 JSON 文件。导出文件包含你的个人记录，请妥善保存在可信设备中。",
    recentAuthHint:
      "为保护个人隐私，下载数据前需要近期完成过登录验证；如果距离上次登录时间较长，请先重新登录。",
    downloadButton: "导出我的数据（JSON）",
    downloadingButton: "正在准备导出文件…",
    success: "已生成并开始下载个人数据导出文件：",
    reloginLink: "前往重新登录",
    errors: {
      RECENT_AUTH_REQUIRED:
        "为保护个人数据安全，请先退出并重新登录验证身份后，再导出个人数据。",
      ACCOUNT_NOT_ACTIVE:
        "当前账户状态暂不支持导出数据（例如账户已进入删除流程）。",
      EXPORT_LIMIT_EXCEEDED:
        "当前可导出的记录数量超出单次导出上限，暂时无法直接下载。",
      EXPORT_PAYLOAD_TOO_LARGE:
        "导出文件体积超出单次下载上限，暂时无法直接下载。",
      UNAUTHENTICATED: "登录状态已失效，请重新登录后再试。",
      UNAVAILABLE: "数据导出服务暂不可用，请稍后再试。",
    },
  },
};
