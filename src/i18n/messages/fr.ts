import { en } from "@/i18n/messages/en";
import type { Messages } from "@/i18n/messages/zh-CN";

export const fr = {
  ...en,
  metadata: {
    title: "MindTrace",
    description:
      "Journal privé d'humeur, de stress et de sommeil avec réflexion assistée optionnelle.",
  },
  brand: {
    name: "MindTrace",
    shortDescription: "Journal d'état personnel",
  },
  navigation: {
    account: "Compte",
    ariaLabel: "Navigation principale",
    closeMenu: "Fermer le menu de navigation",
    demo: "Essai gratuit",
    history: "Historique",
    insights: "Analyses",
    language: "Changer de langue",
    languageMenu: "Langue",
    login: "Connexion",
    longTerm: "Bilan",
    menu: "Menu",
    more: "Plus",
    openMenu: "Ouvrir le menu de navigation",
    overview: "Accueil",
    plans: "Plans",
    productBoundary: "Limites du produit",
    safety: "Ressources d'aide",
    safetyAndBoundary: "Sécurité et limites",
    settings: "Paramètres",
    today: "Aujourd'hui",
    trends: "Tendances",
  },
  common: {
    cancel: "Annuler",
    loading: "Traitement…",
    retryAction: "Réessayer",
    retry: "Veuillez réessayer plus tard.",
    required: "Obligatoire",
  },
  auth: {
    loginTitle: "Connexion",
    loginIntro: "Retrouvez votre espace personnel de journal.",
    registerTitle: "Créer un compte",
    registerIntro:
      "Utilisez votre e-mail pour créer votre espace privé MindTrace.",
    emailLabel: "Adresse e-mail",
    passwordLabel: "Mot de passe",
    passwordHint: "Au moins 8 caractères.",
    loginAction: "Se connecter",
    registerAction: "S'inscrire",
    logoutAction: "Se déconnecter",
    noAccount: "Pas encore de compte ?",
    hasAccount: "Vous avez déjà un compte ?",
    goToRegister: "Créer un compte",
    goToLogin: "Retour à la connexion",
    errors: {
      invalidCredentials: "L'adresse e-mail ou le mot de passe est incorrect.",
      emailInUse: "Cette adresse e-mail est déjà utilisée. Connectez-vous.",
      weakPassword: "Le mot de passe doit contenir au moins 8 caractères.",
      invalidEmail: "Veuillez saisir une adresse e-mail valide.",
      sessionFailed:
        "Impossible de créer une session sécurisée. Veuillez réessayer.",
      unknown: "L'action n'a pas pu être terminée. Réessayez plus tard.",
    },
  },
  consent: {
    ...en.consent,
    eyebrow: "Première utilisation",
    title: "Commencer avec MindTrace",
    intro:
      "Effectuez quelques réglages simples avant de noter votre état quotidien.",
    basicTitle: "Avant de commencer",
    basicBody:
      "MindTrace s'adresse aux adultes souhaitant noter leur état quotidien et observer leurs évolutions.",
    adultTitle: "Confirmation de majorité",
    adultBody:
      "MindTrace est réservé aux personnes ayant atteint l'âge légal de la majorité dans leur région.",
    adultCheckbox:
      "Je confirme avoir atteint l'âge légal de la majorité dans ma région.",
    boundaryTitle: "Limites du produit",
    boundaryBody:
      "MindTrace est un outil de journal personnel. Il ne fournit ni diagnostic, ni traitement, ni avis médical, ni aide d'urgence.",
    boundaryCheckbox:
      "Je comprends que MindTrace n'est pas un outil médical ou de diagnostic et ne remplace ni un professionnel ni les services d'urgence.",
    privacyTitle: "Avis de confidentialité",
    privacyBody:
      "Votre compte et vos entrées sont gérés séparément et le texte du journal n'est jamais écrit dans les journaux techniques.",
    privacyCheckbox: "J'ai lu et j'accepte l'avis de confidentialité.",
    aiTitle: "Traitement des données par l'IA (optionnel)",
    aiCheckbox:
      "Optionnel : j'accepte l'envoi de données minimisées pour générer des réflexions ou brouillons de plans avec l'IA.",
    timeZoneTitle: "Fuseau horaire",
    timeZoneLabel: "Fuseau horaire pour les dates locales",
    submit: "Enregistrer et continuer",
  },
  landing: {
    ...en.landing,
    eyebrow: "Journal privé d'état",
    title: "Notez votre état du jour et observez vos évolutions",
    intro:
      "Suivez humeur, stress, énergie, sommeil et événements du quotidien pour mieux comprendre vos rythmes. L'IA reste toujours optionnelle.",
    startFree: "Commencer gratuitement",
    demoAction: "Essai gratuit",
    login: "Connexion",
    howTitle: "Comment ça marche",
    howIntro:
      "Commencez par une courte note quotidienne, puis construisez votre historique, vos tendances et vos plans d'action.",
    ctaTitle: "Prêt à commencer votre journal ?",
    ctaBody:
      "Commencez gratuitement pour enregistrer vos notes, consulter votre historique et suivre vos tendances dans le temps.",
  },
  demo: {
    ...en.demo,
    navLabel: "Navigation de la démo",
    eyebrow: "Essai gratuit",
    title: "Essayez gratuitement une réflexion IA MindTrace",
    intro:
      "Découvrez une réflexion à faible risque sans créer de compte. Votre saisie n'est pas enregistrée.",
    useSample: "Essayer un exemple fictif",
    sampleNote:
      "Exemple fictif : J'ai terminé une séance d'étude aujourd'hui, ressenti un peu de fatigue l'après-midi et je souhaite me coucher tôt.",
    inputLabel: "Sur quoi souhaitez-vous réfléchir aujourd'hui ?",
    generate: "Générer une réflexion IA",
    generating: "Génération…",
    createAccount: "Commencer gratuitement",
    login: "Connexion",
    startFree: "Commencer gratuitement",
  },
  home: {
    eyebrow: "Aperçu personnel",
    title: "Par où souhaitez-vous commencer aujourd'hui ?",
    intro: "Notez votre état actuel ou parcourez vos évolutions récentes.",
    statusLabel: "État du jour et récent",
    loading: "Chargement de votre aperçu récent…",
    loadFailed:
      "Votre aperçu récent est temporairement indisponible. Vous pouvez tout de même ajouter une entrée.",
    todayTitle: "Aujourd'hui",
    todayStatus: (entryCount: number) =>
      entryCount > 0
        ? `${entryCount} ${entryCount === 1 ? "entrée" : "entrées"} aujourd'hui`
        : "Aucune entrée aujourd'hui",
    todayBody: (entryCount: number) =>
      entryCount > 0
        ? "Vous pouvez relire vos entrées ou ajouter un nouveau point sur votre état actuel."
        : "Prenez quelques minutes pour noter votre humeur, stress, énergie et sommeil.",
    primaryAction: "Noter aujourd'hui",
    recentTitle: "État récent",
    recentStatus: (recordedDays: number, totalDays: number) =>
      `${recordedDays} jours notés sur les ${totalDays} derniers`,
    latestRecordDate: (date: string) => `Dernière entrée : ${date}`,
    noRecentData:
      "Aucune entrée récente pour l'instant. Un court aperçu apparaîtra après votre première saisie.",
    viewInsights: "Voir les tendances",
    nextTitle: "Et ensuite ?",
    nextIntro: "Choisissez l'étape qui vous semble utile maintenant.",
    historyAction: "Voir l'historique",
    historyBody: "Consulter vos entrées et le calendrier mensuel",
    insightsAction: "Bilan long terme",
    insightsBody: "Observer les évolutions sur une plus longue période",
    plansAction: "Mes plans",
    plansBody: "Consulter ou créer un plan d'action",
    aiBoundaryTitle: "L'IA sert uniquement à la réflexion",
    aiBoundaryBody:
      "Le contenu généré par l'IA est uniquement destiné à la réflexion et ne fournit ni diagnostic, ni traitement, ni avis médical ou d'urgence.",
    safetyAction: "Ressources d'aide",
    boundaryAction: "Limites du produit",
  },
  journal: {
    ...en.journal,
    today: {
      eyebrow: "Journal d'état",
      title: "Notez comment vous vous sentez",
      intro:
        "Commencez par quelques notes rapides. L'ajout d'un texte reste facultatif.",
    },
    form: {
      stateSectionTitle: "Votre ressenti actuel",
      stateSectionBody:
        "Choisissez la note la plus proche de votre état du moment.",
      sleepSectionTitle: "Sommeil et horaire",
      noteSectionTitle: "Ajouter une note ? (Optionnel)",
      noteSectionBody:
        "Écrivez brièvement ce qui s'est passé ou enregistrez directement sans texte.",
      moodLabel: "Humeur",
      moodHint:
        "Échelle 1–10 : 1 = très bas, 10 = très bon (plus élevé = meilleure humeur).",
      stressLabel: "Stress",
      stressHint:
        "Échelle 1–10 : 1 = détendu, 10 = très tendu (plus élevé = plus de stress).",
      energyLabel: "Énergie",
      energyHint:
        "Échelle 1–10 : 1 = épuisé, 10 = plein d'énergie (plus élevé = plus d'énergie).",
      sleepHoursLabel: "Heures de sommeil",
      sleepHoursHint:
        "Heures réellement dormies la nuit dernière, 0–24 (décimales autorisées, ex. 7.5).",
      hoursUnit: "heures",
      sleepQualityLabel: "Qualité du sommeil",
      sleepQualityHint:
        "Échelle 1–10 : 1 = mauvaise, 10 = très réparatrice (plus élevé = meilleur sommeil).",
      eventTagsLabel: "Événements de vie",
      eventTagsHint: "Choisissez entre 1 et 5 étiquettes pertinentes.",
      noteLabel: "Note complémentaire",
      noteHint: "Quelques phrases suffisent, inutile d'être exhaustif.",
      occurredAtLabel: "Date et heure",
      occurredAtHint:
        "Par défaut l'heure actuelle ; vous pouvez l'ajuster au moment réel.",
      characters: "caractères",
    },
    actions: {
      submit: "Enregistrer l'entrée",
      submitting: "Enregistrement…",
      saveChanges: "Enregistrer les modifications",
      savingChanges: "Enregistrement…",
      edit: "Modifier l'entrée",
      delete: "Supprimer l'entrée",
      viewEntry: "Voir cette entrée",
      continueEntry: "Continuer à noter",
      viewHistory: "Voir l'historique",
      loadMore: "Charger plus",
      loadingMore: "Chargement…",
      backToHistory: "Retour à l'historique",
    },
    success: {
      title: "Entrée enregistrée",
      body: "Cette entrée a été sauvegardée en toute sécurité dans votre historique.",
      updatedTitle: "Modifications enregistrées",
      updatedBody: "La vue détaillée a été mise à jour.",
    },
    history: {
      eyebrow: "Historique personnel",
      title: "Historique",
      intro:
        "Parcourez vos entrées de la plus récente à la plus ancienne, chargées page par page.",
      loading: "Chargement de l'historique…",
      emptyTitle: "Aucune entrée pour l'instant",
      emptyBody:
        "Enregistrez d'abord une entrée dans Aujourd'hui. Elle apparaîtra ici.",
      errorTitle: "Impossible de charger l'historique",
      noMore: "Toutes les entrées sont affichées.",
      noteEmpty: "Aucune note",
      calendar: {
        heading: "Calendrier des entrées",
        prevMonth: "Préc.",
        nextMonth: "Suiv.",
        weekdays: ["Lun", "Mar", "Mer", "Jeu", "Ven", "Sam", "Dim"] as const,
        hasEntry: "Enregistré",
        noEntry: "Aucune entrée",
        selectedDayHeading: "Entrées du jour",
        entriesCount: (count: number) =>
          `${count} ${count === 1 ? "entrée" : "entrées"}`,
        viewDetail: "Voir le détail",
      },
    },
    detail: {
      eyebrow: "Détail de l'entrée",
      title: "Détail de l'entrée",
      loading: "Chargement de l'entrée…",
      editTitle: "Modifier l'entrée",
      fullNote: "Note du journal",
      createdAt: "Créée le",
      updatedAt: "Mise à jour le",
      notFoundTitle: "Entrée introuvable",
      notFoundBody:
        "Cette entrée n'existe pas ou vous n'avez pas l'autorisation de la consulter.",
    },
    deleteDialog: {
      title: "Supprimer cette entrée ?",
      body: "Une fois supprimée, cette entrée sera retirée de vos données actuelles et ne pourra pas être annulée depuis cette page.",
      confirm: "Supprimer l'entrée",
      deleting: "Suppression…",
    },
    eventTags: {
      work: "Travail",
      job_search: "Recherche d'emploi",
      study: "Études",
      sleep: "Sommeil",
      family: "Famille",
      relationship: "Relation",
      social: "Social",
      finance: "Finances",
      health_routine: "Routine santé",
      travel: "Déplacement",
      other: "Autre",
    },
  },
  trends: {
    ...en.trends,
    eyebrow: "État récent",
    title: "Tendances sur 7 jours",
    intro:
      "Parcourez rapidement vos entrées et évolutions des 7 derniers jours.",
    loading: "Chargement des tendances…",
    errorTitle: "Impossible de charger les tendances",
    errorBody:
      "Les données de tendances sont temporairement indisponibles. Réessayez plus tard.",
    emptyTitle: "Aucune entrée sur les 7 derniers jours",
    emptyBody:
      "Ajoutez quelques entrées quotidiennes puis revenez ici pour voir vos évolutions.",
    noData: "Aucune donnée",
    summaryTitle: (recordedDays: number, totalDays: number) =>
      `${recordedDays} jours notés sur ${totalDays}`,
    summaryBody: (totalEntries: number) =>
      `${totalEntries} ${totalEntries === 1 ? "entrée" : "entrées"} au cours des 7 derniers jours.`,
    signalsTitle: "Dernière entrée",
    latestRecordedLabel: (date: string) => `Aperçu du ${date}`,
    detailsTitle: "Voir les tendances complètes et le tableau quotidien",
    detailsIntro:
      "Dépliez pour consulter les cinq indicateurs et les données jour par jour.",
    chartAriaLabel: (metric: string) => `${metric} sur les 7 derniers jours`,
    pointAriaLabel: (date: string, value: string) => `${date} : ${value}`,
    scaleLabel: (min: number, max: number, unit: string) =>
      `Plage ${min}–${max}${unit}`,
    tableTitle: "Données quotidiennes",
    tableIntro:
      "Consultez chaque jour en un coup d'œil. Les jours sans entrée restent vides.",
    tableRegionLabel:
      "Tableau des tendances sur 7 jours, défilable horizontalement",
    metrics: {
      mood: "Humeur",
      stress: "Stress",
      energy: "Énergie",
      sleepHours: "Heures de sommeil",
      sleepQuality: "Qualité du sommeil",
    },
    units: {
      score: " pts",
      hours: " h",
    },
    table: {
      date: "Date locale",
      entryCount: "Entrées",
    },
    lineChart: {
      title: "Courbes d'humeur, de stress et d'énergie",
      yAxisHint: "Échelle 1–10",
      ariaLabel:
        "Graphique linéaire sur 7 jours de l'humeur, du stress et de l'énergie",
      pointTooltip: (date: string, metric: string, value: string) =>
        `${date} ${metric} : ${value}`,
    },
  },
  settings: {
    title: "Paramètres",
    accountSection: "État du compte",
    timeZoneLabel: "Fuseau horaire actuel",
    accessReady: "Fonctions personnelles activées",
    accessPending:
      "La confirmation de majorité et le consentement actuel sont incomplets",
    continueConsent: "Continuer la confirmation",
    feedbackTitle: "Aidez-nous à améliorer MindTrace",
    feedbackBody:
      "Dites-nous quelles fonctionnalités vous aident le plus et ce que vous aimeriez voir amélioré.",
    feedbackAction: "Partager un avis",
    theme: {
      title: "Thème d'apparence",
      description:
        "Choisissez la couleur d'accent la plus confortable. Votre choix est enregistré dans ce navigateur et s'adapte aux modes clair et sombre.",
      groupLabel: "Choisir un thème d'apparence",
      options: {
        forest: "Vert Forêt",
        ocean: "Bleu Océan",
        amber: "Ambre Doux",
        lavender: "Lavande Crépuscule",
        slate: "Ardoise Minimal",
      },
    },
  },
  boundary: {
    title: "Limites du produit",
    intro:
      "MindTrace aide les adultes à noter humeur, stress, énergie, sommeil et événements quotidiens pour observer d'éventuels rythmes personnels.",
    notTherapyTitle: "Ni thérapie ni diagnostic",
    notTherapyBody:
      "MindTrace ne diagnostique aucune pathologie, ne donne aucun conseil de médication et ne remplace pas un médecin ou un thérapeute.",
    uncertaintyTitle: "Tendances prudentes",
    uncertaintyBody:
      "Les réflexions et bilans IA décrivent uniquement des associations possibles, jamais des liens de causalité.",
    controlTitle: "Vous gardez le contrôle de vos données",
    controlBody:
      "Les fonctions personnelles exigent une connexion et une autorisation serveur. L'IA nécessite un consentement distinct.",
  },
  safety: {
    title: "Ressources de crise et d'aide",
    urgentTitle: "En cas de danger immédiat",
    urgentBody:
      "Si vous ou une autre personne êtes en danger immédiat, contactez tout de suite les services d'urgence locaux ou rendez-vous aux urgences les plus proches.",
    contactTitle: "Contactez quelqu'un maintenant",
    contactBody:
      "Essayez de ne pas rester seul. Contactez une personne de confiance et dites clairement que vous avez besoin de présence ou d'aide.",
    professionalTitle: "Demandez un soutien professionnel",
    professionalBody:
      "Contactez un professionnel de santé mentale, une ligne d'écoute ou un service médical local. MindTrace ne peut pas fournir d'aide d'urgence.",
    availability:
      "Cette page est toujours gratuite et accessible sans connexion.",
  },
  notFound: {
    title: "Page introuvable",
    action: "Retour à MindTrace",
  },
  api: {
    unauthorized: "Connexion requise.",
    consentRequired:
      "La confirmation de majorité et le consentement en vigueur sont requis.",
  },
} satisfies Messages;
