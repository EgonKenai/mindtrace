import { en } from "@/i18n/messages/en";
import type { Messages } from "@/i18n/messages/zh-CN";

export const es = {
  ...en,
  metadata: {
    title: "MindTrace",
    description:
      "Diario privado de estado de ánimo, estrés y sueño con reflexión asistida opcional.",
  },
  brand: {
    name: "MindTrace",
    shortDescription: "Diario personal de estado",
  },
  navigation: {
    account: "Cuenta",
    ariaLabel: "Navegación principal",
    closeMenu: "Cerrar menú de navegación",
    demo: "Probar gratis",
    history: "Historial",
    insights: "Análisis",
    language: "Cambiar idioma",
    languageMenu: "Idioma",
    login: "Iniciar sesión",
    longTerm: "Resumen",
    menu: "Menú",
    more: "Más",
    openMenu: "Abrir menú de navegación",
    overview: "Inicio",
    plans: "Planes",
    productBoundary: "Límites del producto",
    safety: "Recursos de seguridad",
    safetyAndBoundary: "Seguridad y límites",
    settings: "Configuración",
    today: "Hoy",
    trends: "Tendencias",
  },
  common: {
    cancel: "Cancelar",
    loading: "Procesando…",
    retryAction: "Reintentar",
    retry: "Inténtalo de nuevo más tarde.",
    required: "Obligatorio",
  },
  auth: {
    loginTitle: "Iniciar sesión",
    loginIntro: "Vuelve a tu espacio personal de registro.",
    registerTitle: "Crear cuenta",
    registerIntro: "Usa tu correo para crear tu espacio privado en MindTrace.",
    emailLabel: "Correo electrónico",
    passwordLabel: "Contraseña",
    passwordHint: "Al menos 8 caracteres.",
    loginAction: "Iniciar sesión",
    registerAction: "Registrarse",
    logoutAction: "Cerrar sesión",
    noAccount: "¿Aún no tienes cuenta?",
    hasAccount: "¿Ya tienes una cuenta?",
    goToRegister: "Crear cuenta",
    goToLogin: "Volver al inicio de sesión",
    errors: {
      invalidCredentials: "El correo o la contraseña no son correctos.",
      emailInUse: "Este correo ya está registrado. Inicia sesión.",
      weakPassword: "La contraseña debe tener al menos 8 caracteres.",
      invalidEmail: "Introduce un correo electrónico válido.",
      sessionFailed:
        "No se pudo iniciar una sesión segura. Inténtalo de nuevo.",
      unknown: "No se pudo completar la acción. Inténtalo más tarde.",
    },
  },
  consent: {
    ...en.consent,
    eyebrow: "Primer uso",
    title: "Comenzar con MindTrace",
    intro:
      "Completa unos ajustes sencillos para empezar a registrar tu estado diario.",
    basicTitle: "Antes de empezar",
    basicBody:
      "MindTrace está pensado para adultos que desean registrar su estado diario y observar cambios con el tiempo.",
    adultTitle: "Confirmación de mayoría de edad",
    adultBody:
      "MindTrace está dirigido exclusivamente a personas mayores de edad en su región.",
    adultCheckbox: "Confirmo que soy mayor de edad en mi región.",
    boundaryTitle: "Límites del producto",
    boundaryBody:
      "MindTrace es una herramienta de registro personal. No ofrece diagnóstico, tratamiento, indicaciones médicas ni respuesta de emergencia.",
    boundaryCheckbox:
      "Entiendo que MindTrace no es una herramienta médica ni de diagnóstico y no sustituye a profesionales ni a servicios de emergencia.",
    privacyTitle: "Aviso de privacidad",
    privacyBody:
      "Tu cuenta y tus registros se gestionan por separado y el texto completo del diario no se guarda en registros de depuración.",
    privacyCheckbox: "He leído y acepto el aviso de privacidad.",
    aiTitle: "Procesamiento de datos con IA (opcional)",
    aiCheckbox:
      "Opcional: acepto enviar datos minimizados para generar reflexiones o borradores de planes con IA.",
    timeZoneTitle: "Zona horaria",
    timeZoneLabel: "Zona horaria para fechas locales",
    submit: "Guardar y continuar",
  },
  landing: {
    ...en.landing,
    eyebrow: "Diario privado de estado",
    title: "Registra cómo te sientes hoy y observa tus cambios",
    intro:
      "Anota tu estado de ánimo, estrés, energía, sueño y eventos diarios para descubrir patrones personales con calma. La IA es siempre opcional.",
    startFree: "Empezar gratis",
    demoAction: "Probar gratis",
    login: "Iniciar sesión",
    howTitle: "Cómo funciona",
    howIntro:
      "Empieza con un registro breve y construye tu historial, tendencias y planes de acción a tu ritmo.",
    ctaTitle: "¿Listo para empezar a registrar?",
    ctaBody:
      "Empieza gratis para guardar tus reflexiones, consultar tu historial y seguir tus patrones a largo plazo.",
  },
  demo: {
    ...en.demo,
    navLabel: "Navegación de la demo",
    eyebrow: "Prueba gratuita",
    title: "Prueba una reflexión de IA gratis en MindTrace",
    intro:
      "Experimenta una reflexión de bajo riesgo sin crear cuenta. Lo que escribas no se guarda.",
    useSample: "Probar con un ejemplo ficticio",
    sampleNote:
      "Ejemplo ficticio: Hoy terminé una tarea de estudio, sentí algo de cansancio por la tarde y quiero descansar temprano.",
    inputLabel: "¿Sobre qué te gustaría reflexionar hoy?",
    generate: "Generar reflexión con IA",
    generating: "Generando…",
    createAccount: "Empezar gratis",
    login: "Iniciar sesión",
    startFree: "Empezar gratis",
  },
  home: {
    eyebrow: "Resumen personal",
    title: "¿Por dónde quieres empezar hoy?",
    intro: "Registra cómo te sientes ahora o revisa tus cambios recientes.",
    statusLabel: "Estado de hoy y reciente",
    loading: "Preparando tu resumen reciente…",
    loadFailed:
      "Tu resumen reciente no está disponible ahora. Aún puedes añadir una entrada.",
    todayTitle: "Hoy",
    todayStatus: (entryCount: number) =>
      entryCount > 0
        ? `${entryCount} ${entryCount === 1 ? "entrada" : "entradas"} hoy`
        : "Sin entradas hoy todavía",
    todayBody: (entryCount: number) =>
      entryCount > 0
        ? "Puedes revisar lo que registraste o añadir otro registro para este momento."
        : "Tómate unos minutos para anotar tu ánimo, estrés, energía y sueño.",
    primaryAction: "Registrar hoy",
    recentTitle: "Estado reciente",
    recentStatus: (recordedDays: number, totalDays: number) =>
      `${recordedDays} de los últimos ${totalDays} días registrados`,
    latestRecordDate: (date: string) => `Última entrada: ${date}`,
    noRecentData:
      "Aún no hay entradas recientes. Aparecerá un breve resumen tras tu primer registro.",
    viewInsights: "Ver tendencias",
    nextTitle: "¿Qué sigue?",
    nextIntro: "Elige el paso que te resulte más útil ahora.",
    historyAction: "Ver historial",
    historyBody: "Consulta tus entradas y el calendario mensual",
    insightsAction: "Resumen a largo plazo",
    insightsBody: "Observa cambios en un periodo más amplio",
    plansAction: "Mis planes",
    plansBody: "Revisa o crea un plan de acción",
    aiBoundaryTitle: "La IA es solo para reflexión",
    aiBoundaryBody:
      "El contenido generado por IA es solo de apoyo reflexivo y no ofrece diagnóstico, tratamiento, medicación ni respuesta de emergencia.",
    safetyAction: "Recursos de seguridad",
    boundaryAction: "Límites del producto",
  },
  journal: {
    ...en.journal,
    today: {
      eyebrow: "Diario de estado",
      title: "Registra cómo te sientes ahora",
      intro:
        "Empieza con unas puntuaciones rápidas. Añadir una nota escrita es opcional.",
    },
    form: {
      stateSectionTitle: "Cómo te sientes ahora",
      stateSectionBody:
        "Elige la puntuación que mejor refleje tu estado actual.",
      sleepSectionTitle: "Sueño y hora",
      noteSectionTitle: "¿Quieres añadir algo más? (Opcional)",
      noteSectionBody:
        "Escribe brevemente qué ocurrió o guarda directamente sin nota.",
      moodLabel: "Ánimo",
      moodHint:
        "Escala 1–10: 1 = muy bajo, 10 = muy bien (más alto = mejor ánimo).",
      stressLabel: "Estrés",
      stressHint:
        "Escala 1–10: 1 = relajado, 10 = muy tenso (más alto = más estrés).",
      energyLabel: "Energía",
      energyHint:
        "Escala 1–10: 1 = agotado, 10 = con mucha energía (más alto = más energía).",
      sleepHoursLabel: "Horas de sueño",
      sleepHoursHint:
        "Horas reales dormidas anoche, de 0 a 24 (decimales permitidos, p. ej. 7.5).",
      hoursUnit: "horas",
      sleepQualityLabel: "Calidad del sueño",
      sleepQualityHint:
        "Escala 1–10: 1 = mala, 10 = muy reparadora (más alto = mejor sueño).",
      eventTagsLabel: "Eventos del día",
      eventTagsHint: "Elige entre 1 y 5 etiquetas relevantes.",
      noteLabel: "Nota adicional",
      noteHint: "No hace falta escribir mucho; bastan unas frases.",
      occurredAtLabel: "Fecha y hora",
      occurredAtHint:
        "Por defecto es la hora actual; puedes ajustarla al momento real.",
      characters: "caracteres",
    },
    actions: {
      submit: "Guardar entrada",
      submitting: "Guardando…",
      saveChanges: "Guardar cambios",
      savingChanges: "Guardando…",
      edit: "Editar entrada",
      delete: "Eliminar entrada",
      viewEntry: "Ver esta entrada",
      continueEntry: "Seguir registrando",
      viewHistory: "Ver historial",
      loadMore: "Cargar más",
      loadingMore: "Cargando…",
      backToHistory: "Volver al historial",
    },
    success: {
      title: "Entrada guardada",
      body: "Esta entrada se ha guardado de forma segura en tu historial.",
      updatedTitle: "Cambios guardados",
      updatedBody: "La vista de detalle se ha actualizado.",
    },
    history: {
      eyebrow: "Historial personal",
      title: "Historial",
      intro:
        "Consulta tus entradas de la más reciente a la más antigua, cargadas por páginas.",
      loading: "Cargando historial…",
      emptyTitle: "Aún no hay entradas",
      emptyBody:
        "Guarda primero una entrada en Hoy. Aparecerá aquí con una vista previa.",
      errorTitle: "No se pudo cargar el historial",
      noMore: "Se muestran todas las entradas.",
      noteEmpty: "Sin nota",
      calendar: {
        heading: "Calendario de entradas",
        prevMonth: "Ant.",
        nextMonth: "Sig.",
        weekdays: ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"] as const,
        hasEntry: "Con registro",
        noEntry: "Sin registro",
        selectedDayHeading: "Entradas de este día",
        entriesCount: (count: number) =>
          `${count} ${count === 1 ? "entrada" : "entradas"}`,
        viewDetail: "Ver detalle",
      },
    },
    detail: {
      eyebrow: "Detalle de entrada",
      title: "Detalle de entrada",
      loading: "Cargando entrada…",
      editTitle: "Editar entrada",
      fullNote: "Nota del diario",
      createdAt: "Creado",
      updatedAt: "Actualizado",
      notFoundTitle: "Entrada no disponible",
      notFoundBody: "Esta entrada no existe o no tienes permiso para verla.",
    },
    deleteDialog: {
      title: "¿Eliminar esta entrada?",
      body: "Una vez eliminada, esta entrada desaparecerá de tus datos actuales y no podrá deshacerse desde esta página.",
      confirm: "Eliminar entrada",
      deleting: "Eliminando…",
    },
    eventTags: {
      work: "Trabajo",
      job_search: "Búsqueda de empleo",
      study: "Estudio",
      sleep: "Sueño",
      family: "Familia",
      relationship: "Relación",
      social: "Social",
      finance: "Finanzas",
      health_routine: "Rutina de salud",
      travel: "Viaje",
      other: "Otro",
    },
  },
  trends: {
    ...en.trends,
    eyebrow: "Estado reciente",
    title: "Tendencias de los últimos 7 días",
    intro: "Revisa tus registros y cambios durante los últimos 7 días.",
    loading: "Cargando tendencias…",
    errorTitle: "No se pudieron cargar las tendencias",
    errorBody:
      "Los datos de tendencias no están disponibles ahora. Inténtalo más tarde.",
    emptyTitle: "Sin entradas en los últimos 7 días",
    emptyBody:
      "Añade algunos registros diarios y vuelve aquí para ver tus cambios.",
    noData: "Sin dato",
    summaryTitle: (recordedDays: number, totalDays: number) =>
      `${recordedDays} de ${totalDays} días con registro`,
    summaryBody: (totalEntries: number) =>
      `${totalEntries} ${totalEntries === 1 ? "entrada" : "entradas"} en los últimos 7 días.`,
    signalsTitle: "Última entrada",
    latestRecordedLabel: (date: string) => `Resumen del ${date}`,
    detailsTitle: "Ver tendencias completas y tabla diaria",
    detailsIntro:
      "Despliega para consultar las cinco métricas y el detalle diario.",
    chartAriaLabel: (metric: string) => `${metric} en los últimos 7 días`,
    pointAriaLabel: (date: string, value: string) => `${date}: ${value}`,
    scaleLabel: (min: number, max: number, unit: string) =>
      `Rango ${min}–${max}${unit}`,
    tableTitle: "Datos diarios",
    tableIntro:
      "Consulta cada día de un vistazo. Los días sin entrada aparecen vacíos.",
    tableRegionLabel:
      "Tabla de tendencias de los últimos 7 días con desplazamiento horizontal",
    metrics: {
      mood: "Ánimo",
      stress: "Estrés",
      energy: "Energía",
      sleepHours: "Horas de sueño",
      sleepQuality: "Calidad del sueño",
    },
    units: {
      score: " pts",
      hours: " h",
    },
    table: {
      date: "Fecha local",
      entryCount: "Entradas",
    },
    lineChart: {
      title: "Curvas de ánimo, estrés y energía",
      yAxisHint: "Escala 1–10",
      ariaLabel:
        "Gráfico de líneas de ánimo, estrés y energía de los últimos 7 días",
      pointTooltip: (date: string, metric: string, value: string) =>
        `${date} ${metric}: ${value}`,
    },
  },
  settings: {
    title: "Configuración",
    accountSection: "Estado de la cuenta",
    timeZoneLabel: "Zona horaria actual",
    accessReady: "Funciones personales activas",
    accessPending:
      "La confirmación de mayoría de edad y el consentimiento están pendientes",
    continueConsent: "Continuar confirmación",
    feedbackTitle: "Ayúdanos a mejorar MindTrace",
    feedbackBody:
      "Nos encantaría saber qué funciones te ayudan más y qué te gustaría mejorar.",
    feedbackAction: "Enviar comentarios",
    theme: {
      title: "Tema de apariencia",
      description:
        "Elige el color de acento que te resulte más cómodo. Se guarda en este navegador y se adapta al modo claro y oscuro.",
      groupLabel: "Elegir tema de apariencia",
      options: {
        forest: "Verde Bosque",
        ocean: "Azul Océano",
        amber: "Ámbar Cálido",
        lavender: "Lavanda Crepúsculo",
        slate: "Pizarra Minimal",
      },
    },
  },
  boundary: {
    title: "Límites del producto",
    intro:
      "MindTrace ayuda a adultos a registrar ánimo, estrés, energía, sueño y eventos cotidianos para observar posibles patrones propios.",
    notTherapyTitle: "No es terapia ni diagnóstico",
    notTherapyBody:
      "MindTrace no diagnostica enfermedades, no da consejos de medicación ni sustituye a médicos, psicólogos u otros profesionales.",
    uncertaintyTitle: "Patrones con cautela",
    uncertaintyBody:
      "Las reflexiones y resúmenes de IA solo describen posibles asociaciones, no relaciones causales.",
    controlTitle: "Tú controlas tus datos",
    controlBody:
      "Las funciones personales requieren inicio de sesión y autorización en el servidor. La IA requiere consentimiento separado.",
  },
  safety: {
    title: "Recursos de crisis y seguridad",
    urgentTitle: "Si hay peligro inmediato",
    urgentBody:
      "Si tú u otra persona corren peligro inmediato, llama ahora a los servicios locales de emergencia o acude al servicio de urgencias más cercano.",
    contactTitle: "Contacta con alguien ahora",
    contactBody:
      "Intenta no quedarte a solas. Contacta con una persona de confianza y dile claramente que necesitas compañía o ayuda.",
    professionalTitle: "Busca apoyo profesional",
    professionalBody:
      "Contacta con profesionales de salud mental, líneas de ayuda en crisis o servicios médicos locales. MindTrace no puede ofrecer respuesta de emergencia.",
    availability:
      "Esta página es siempre gratuita y no requiere iniciar sesión.",
  },
  notFound: {
    title: "Página no encontrada",
    action: "Volver a MindTrace",
  },
  api: {
    unauthorized: "Se requiere iniciar sesión.",
    consentRequired:
      "Se requiere confirmación de mayoría de edad y consentimiento vigente.",
  },
} satisfies Messages;
