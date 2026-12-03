import { en } from "@/i18n/messages/en";
import type { Messages } from "@/i18n/messages/zh-CN";

export const ja = {
  ...en,
  metadata: {
    title: "MindTrace",
    description:
      "気分・ストレス・睡眠・日々の出来事を静かに記録するプライベートジャーナル",
  },
  brand: {
    name: "MindTrace",
    shortDescription: "日々の状態ジャーナル",
  },
  navigation: {
    account: "アカウント",
    ariaLabel: "メインナビゲーション",
    closeMenu: "ナビゲーションメニューを閉じる",
    demo: "無料で試す",
    history: "履歴",
    insights: "インサイト",
    language: "言語切替",
    languageMenu: "言語",
    login: "ログイン",
    longTerm: "長期サマリー",
    menu: "メニュー",
    more: "その他",
    openMenu: "ナビゲーションメニューを開く",
    overview: "ホーム",
    plans: "プラン",
    productBoundary: "製品の境界",
    safety: "安全リソース",
    safetyAndBoundary: "安全と境界",
    settings: "設定",
    today: "今日を記録",
    trends: "トレンド",
  },
  common: {
    cancel: "キャンセル",
    loading: "処理中…",
    retryAction: "再試行",
    retry: "しばらくしてからもう一度お試しください。",
    required: "必須",
  },
  auth: {
    loginTitle: "ログイン",
    loginIntro: "個人の記録スペースへ戻ります。",
    registerTitle: "アカウント作成",
    registerIntro: "メールアドレスでプライベートな記録スペースを作成します。",
    emailLabel: "メールアドレス",
    passwordLabel: "パスワード",
    passwordHint: "8文字以上で入力してください。",
    loginAction: "ログイン",
    registerAction: "登録する",
    logoutAction: "ログアウト",
    noAccount: "アカウントをお持ちでないですか？",
    hasAccount: "すでにアカウントをお持ちですか？",
    goToRegister: "アカウント作成",
    goToLogin: "ログインへ戻る",
    errors: {
      invalidCredentials: "メールアドレスまたはパスワードが正しくありません。",
      emailInUse:
        "このメールアドレスはすでに登録されています。ログインしてください。",
      weakPassword: "パスワードは8文字以上で入力してください。",
      invalidEmail: "有効なメールアドレスを入力してください。",
      sessionFailed:
        "安全なセッションを作成できませんでした。もう一度お試しください。",
      unknown: "操作を完了できませんでした。しばらくしてからお試しください。",
    },
  },
  consent: {
    ...en.consent,
    eyebrow: "初回設定",
    title: "MindTrace をはじめる",
    intro: "簡単な確認を終えると、毎日の状態を記録できるようになります。",
    basicTitle: "ご利用前の確認",
    basicBody:
      "MindTrace は成人が日々の状態や変化を振り返るための記録ツールです。開始前に以下をご確認ください。",
    adultTitle: "成人確認",
    adultBody:
      "MindTrace はお住まいの地域の法定成人年齢に達している方のみご利用いただけます。",
    adultCheckbox: "お住まいの地域の法定成人年齢に達していることを確認します。",
    boundaryTitle: "製品の境界",
    boundaryBody:
      "MindTrace は個人向けの記録ツールであり、診断・治療・服薬指導や専門機関・緊急対応の代替にはなりません。",
    boundaryCheckbox:
      "MindTrace が医療診断や治療のツールではなく、服薬助言や緊急支援を提供しないことを理解しました。",
    privacyTitle: "プライバシー説明",
    privacyBody:
      "アカウント情報と日記データは分離して管理され、日記本文は通常のアプリログに出力されません。",
    privacyCheckbox: "プライバシー説明を読み、同意します。",
    aiTitle: "AI データ処理について（任意）",
    aiCheckbox:
      "任意：AI による振り返りやプラン案の下書き生成のために、最小化された記録データの送信に同意します。",
    timeZoneTitle: "タイムゾーン",
    timeZoneLabel: "ローカル日付の基準タイムゾーン",
    submit: "保存してはじめる",
  },
  landing: {
    ...en.landing,
    eyebrow: "プライバシー重視の状態ジャーナル",
    title: "今日の気分と変化を、静かに記録する",
    intro:
      "気分・ストレス・エネルギー・睡眠と日々の出来事を記録し、時間をかけて自分の傾向を振り返れます。AI による振り返りはいつでも任意です。",
    startFree: "無料で始める",
    demoAction: "無料で試す",
    login: "ログイン",
    howTitle: "MindTrace の使い方",
    howIntro:
      "毎日の短い記録から始めて、履歴・トレンド・自分なりの行動プランを積み重ねていけます。",
    ctaTitle: "記録をはじめてみませんか？",
    ctaBody:
      "無料で始めて、日々の記録を保存し、履歴や長期的な変化を振り返れます。AI 機能は常に任意です。",
  },
  demo: {
    ...en.demo,
    navLabel: "体験ページナビゲーション",
    eyebrow: "無料体験",
    title: "MindTrace の AI 振り返りを無料で1回試す",
    intro:
      "アカウント登録なしで、低リスクな AI 振り返りを体験できます。入力内容は今回の体験のみに使われ、保存されません。",
    useSample: "架空のサンプルで試す",
    sampleNote:
      "架空のサンプル：今日は勉強タスクを1つ終えたけれど、午後に少し疲れを感じたので夜は早めに休みたい。",
    inputLabel: "今日振り返ってみたいことは何ですか？",
    generate: "AI 振り返りを生成",
    generating: "生成中…",
    createAccount: "無料で始める",
    login: "ログイン",
    startFree: "無料で始める",
  },
  home: {
    eyebrow: "パーソナル概要",
    title: "今日はどこから始めますか？",
    intro: "今の状態を記録するか、最近の変化を振り返りましょう。",
    statusLabel: "今日と最近の状態",
    loading: "最近の状態を読み込んでいます…",
    loadFailed:
      "最近の状態を読み込めませんでした。新しい記録の追加はそのまま行えます。",
    todayTitle: "今日の状態",
    todayStatus: (entryCount: number) =>
      entryCount > 0
        ? `今日は ${entryCount} 件記録済み`
        : "今日はまだ記録がありません",
    todayBody: (entryCount: number) =>
      entryCount > 0
        ? "保存した記録を見返すことも、今の状態を追記することもできます。"
        : "数分で今の気分・ストレス・エネルギー・睡眠を記録しましょう。",
    primaryAction: "今日を記録",
    recentTitle: "最近の状態",
    recentStatus: (recordedDays: number, totalDays: number) =>
      `直近 ${totalDays} 日間のうち ${recordedDays} 日記録`,
    latestRecordDate: (date: string) => `最新の記録：${date}`,
    noRecentData:
      "まだ最近の記録がありません。最初の記録を保存するとここに概要が表示されます。",
    viewInsights: "トレンドを見る",
    nextTitle: "次のステップ",
    nextIntro: "今の自分に合った行動を選びましょう。",
    historyAction: "履歴を振り返る",
    historyBody: "過去の記録と月間カレンダーを見る",
    insightsAction: "長期サマリー",
    insightsBody: "一定期間の変化をまとめて確認",
    plansAction: "マイプラン",
    plansBody: "行動プランの確認や作成",
    aiBoundaryTitle: "AI は振り返りの補助専用です",
    aiBoundaryBody:
      "AI が生成する内容は振り返りの参考用であり、診断・治療・服薬助言・緊急対応を提供するものではありません。",
    safetyAction: "安全リソースを見る",
    boundaryAction: "製品の境界を見る",
  },
  journal: {
    ...en.journal,
    today: {
      eyebrow: "状態ジャーナル",
      title: "今の状態を記録する",
      intro: "まずは簡単なスコアを選んでください。メモの入力は任意です。",
    },
    form: {
      stateSectionTitle: "今の感覚",
      stateSectionBody: "現在の状態に最も近いスコアを直感で選んでください。",
      sleepSectionTitle: "睡眠と時間",
      noteSectionTitle: "メモを残しますか？（任意）",
      noteSectionBody:
        "起きたことを短く書いても、メモなしでそのまま保存しても大丈夫です。",
      moodLabel: "気分",
      moodHint: "1–10 点：1 = 落ち込み、10 = とても良い（高いほど良い気分）",
      stressLabel: "ストレス",
      stressHint:
        "1–10 点：1 = リラックス、10 = 強い緊張（高いほどストレス大）",
      energyLabel: "エネルギー",
      energyHint: "1–10 点：1 = 疲労感、10 = 充実（高いほど元気）",
      sleepHoursLabel: "睡眠時間",
      sleepHoursHint: "昨夜の実際の睡眠時間を 0–24 で入力（小数可、例：7.5）",
      hoursUnit: "時間",
      sleepQualityLabel: "睡眠の質",
      sleepQualityHint:
        "1–10 点：1 = よく眠れなかった、10 = ぐっすり（高いほど良好）",
      eventTagsLabel: "生活イベント",
      eventTagsHint: "当てはまるタグを 1〜5 個選択してください。",
      noteLabel: "メモ",
      noteHint: "きれいに書く必要はありません。数行でも十分です。",
      occurredAtLabel: "発生日時",
      occurredAtHint: "既定は現在時刻です。実際の時間に合わせて調整できます。",
      characters: "文字",
    },
    actions: {
      submit: "記録を保存",
      submitting: "保存中…",
      saveChanges: "変更を保存",
      savingChanges: "保存中…",
      edit: "記録を編集",
      delete: "記録を削除",
      viewEntry: "この記録を見る",
      continueEntry: "続けて記録する",
      viewHistory: "履歴を見る",
      loadMore: "さらに読み込む",
      loadingMore: "読み込み中…",
      backToHistory: "履歴へ戻る",
    },
    success: {
      title: "記録を保存しました",
      body: "この記録は個人の履歴に安全に保存されました。",
      updatedTitle: "変更を保存しました",
      updatedBody: "詳細画面が最新の状態に更新されました。",
    },
    history: {
      eyebrow: "パーソナル履歴",
      title: "履歴",
      intro: "新しい順に記録を確認できます。ページごとに読み込みます。",
      loading: "履歴を読み込んでいます…",
      emptyTitle: "まだ記録がありません",
      emptyBody:
        "まずは「今日を記録」から最初の状態を保存してください。ここに一覧が表示されます。",
      errorTitle: "履歴を読み込めませんでした",
      noMore: "すべての記録を表示しました。",
      noteEmpty: "メモなし",
      calendar: {
        heading: "記録カレンダー",
        prevMonth: "前月",
        nextMonth: "翌月",
        weekdays: ["月", "火", "水", "木", "金", "土", "日"] as const,
        hasEntry: "記録あり",
        noEntry: "記録なし",
        selectedDayHeading: "この日の記録",
        entriesCount: (count: number) => `${count} 件`,
        viewDetail: "詳細を見る",
      },
    },
    detail: {
      eyebrow: "記録詳細",
      title: "記録詳細",
      loading: "記録を読み込んでいます…",
      editTitle: "記録を編集",
      fullNote: "メモ本文",
      createdAt: "作成日時",
      updatedAt: "更新日時",
      notFoundTitle: "記録が見つかりません",
      notFoundBody: "この記録は存在しないか、閲覧権限がありません。",
    },
    deleteDialog: {
      title: "この記録を削除しますか？",
      body: "削除するとこの記録はデータから取り除かれ、この画面からは元に戻せません。",
      confirm: "削除する",
      deleting: "削除中…",
    },
    eventTags: {
      work: "仕事",
      job_search: "就職・転職活動",
      study: "学習",
      sleep: "睡眠",
      family: "家族",
      relationship: "人間関係",
      social: "交流",
      finance: "お金",
      health_routine: "健康習慣",
      travel: "移動・旅行",
      other: "その他",
    },
  },
  trends: {
    ...en.trends,
    eyebrow: "最近の状態",
    title: "直近 7 日間のトレンド",
    intro: "直近 7 日間の記録と状態の変化をひと目で振り返れます。",
    loading: "トレンドを読み込んでいます…",
    errorTitle: "トレンドを読み込めませんでした",
    errorBody:
      "トレンドデータを取得できませんでした。しばらくしてからお試しください。",
    emptyTitle: "直近 7 日間の記録がありません",
    emptyBody: "いくつか日々の記録を追加すると、ここに変化が表示されます。",
    noData: "記録なし",
    summaryTitle: (recordedDays: number, totalDays: number) =>
      `${totalDays} 日中 ${recordedDays} 日記録あり`,
    summaryBody: (totalEntries: number) =>
      `直近 7 日間の合計記録数：${totalEntries} 件`,
    signalsTitle: "最新の記録",
    latestRecordedLabel: (date: string) => `${date} の状態概要`,
    detailsTitle: "詳細な推移と日別データを見る",
    detailsIntro: "開くと 5 指標の詳細グラフと日別テーブルを確認できます。",
    chartAriaLabel: (metric: string) => `${metric}の直近 7 日間チャート`,
    pointAriaLabel: (date: string, value: string) => `${date}：${value}`,
    scaleLabel: (min: number, max: number, unit: string) =>
      `範囲 ${min}–${max}${unit}`,
    tableTitle: "日別データ",
    tableIntro: "日ごとの記録一覧です。記録がない日は空欄になります。",
    tableRegionLabel: "直近 7 日間のトレンドデータ表（横スクロール可）",
    metrics: {
      mood: "気分",
      stress: "ストレス",
      energy: "エネルギー",
      sleepHours: "睡眠時間",
      sleepQuality: "睡眠の質",
    },
    units: {
      score: " 点",
      hours: " 時間",
    },
    table: {
      date: "日付",
      entryCount: "記録数",
    },
    lineChart: {
      title: "気分・ストレス・エネルギーの折れ線推移",
      yAxisHint: "1–10 点",
      ariaLabel: "直近 7 日間の気分・ストレス・エネルギー多指標折れ線グラフ",
      pointTooltip: (date: string, metric: string, value: string) =>
        `${date} ${metric}：${value}`,
    },
  },
  settings: {
    title: "設定",
    accountSection: "アカウント状態",
    timeZoneLabel: "現在のタイムゾーン",
    accessReady: "個人機能を利用できます",
    accessPending: "成人確認および最新の同意が未完了です",
    continueConsent: "確認を続ける",
    feedbackTitle: "MindTrace の改善にご協力ください",
    feedbackBody:
      "役立っている機能や今後改善してほしい点について、ぜひご意見をお聞かせください。",
    feedbackAction: "フィードバックを送る",
    theme: {
      title: "外観テーマ",
      description:
        "心地よいアクセントカラーを選べます。設定はこのブラウザに保存され、ライト・ダーク両モードに自動対応します。",
      groupLabel: "外観テーマを選択",
      options: {
        forest: "フォレストグリーン",
        ocean: "オーシャンブルー",
        amber: "ウォームアンバー",
        lavender: "ダスクラベンダー",
        slate: "ミニマルスレート",
      },
    },
  },
  boundary: {
    title: "製品の境界",
    intro:
      "MindTrace は成人が気分・ストレス・エネルギー・睡眠・出来事を記録し、自分の記録から傾向を観察するためのツールです。",
    notTherapyTitle: "診断・治療ツールではありません",
    notTherapyBody:
      "MindTrace は疾患の診断や服薬助言を行わず、医師・カウンセラーなどの専門家の代わりにはなりません。",
    uncertaintyTitle: "傾向は慎重に扱います",
    uncertaintyBody:
      "AI による振り返りやサマリーは可能性のある関連を示すのみで、因果関係を断定しません。",
    controlTitle: "データの主導権はあなたにあります",
    controlBody:
      "個人機能にはログインとサーバー側の認可が必要です。AI 機能は個別の同意がない限り動作しません。",
  },
  safety: {
    title: "危機・安全リソース",
    urgentTitle: "今すぐ危険が迫っている場合",
    urgentBody:
      "ご自身や他の方に直ちに危険が及ぶ恐れがある場合は、ただちに地域の緊急通報窓口へ連絡するか、最寄りの救急医療機関を受診してください。",
    contactTitle: "信頼できる人に今連絡する",
    contactBody:
      "一人で抱え込まず、信頼できる人に連絡し、今そばにいてほしい・助けが必要だと伝えてください。",
    professionalTitle: "専門の支援窓口を利用する",
    professionalBody:
      "地域のメンタルヘルス専門家、相談ホットライン、または医療機関へご相談ください。MindTrace は緊急支援を提供できません。",
    availability: "このページはログイン不要でいつでも無料で閲覧できます。",
  },
  notFound: {
    title: "ページが見つかりません",
    action: "MindTrace へ戻る",
  },
  api: {
    unauthorized: "ログインが必要です。",
    consentRequired: "成人確認および最新バージョンの同意が必要です。",
  },
} satisfies Messages;
