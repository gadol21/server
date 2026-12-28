/** Every piece of user-facing text in the app, in Hebrew. Names (Meta Leads) stay in English. */

export const LOCALE = "he-IL";

/** Hebrew plural: one form for exactly 1, another otherwise. `one` is used with no number ("ליד אחד"). */
const plural = (n: number, one: string, many: string): string => (n === 1 ? one : `${n} ${many}`);

export const leads = (n: number): string => plural(n, "ליד אחד", "לידים");
export const forms = (n: number): string => plural(n, "טופס אחד", "טפסים");

export const t = {
  appName: "Meta Leads",
  shortName: "Leads",
  nav: {
    stats: "סטטיסטיקה",
    menu: "תפריט",
    backToLeads: "חזרה ללידים",
    allPages: "הכול",
    pages: "עמודי פייסבוק",
  },
  notifications: {
    enable: "הפעלת התראות",
    blocked: "התראות חסומות",
    blockedHelp:
      "ההתראות חסומות בדפדפן או במערכת. פתחו את הגדרות האתר או האפליקציה, אשרו התראות וודאו שאין הגבלת סוללה, ואז רעננו.",
    addToHomeScreen: "הוסיפו למסך הבית כדי לקבל התראות",
    unsupported: "התראות אינן נתמכות",
    on: "ההתראות פועלות במכשיר הזה.",
    notAllowed: "ההתראות לא אושרו.",
    off: "ההתראות כובו במכשיר הזה.",
    notSubscribed: "המכשיר הזה אינו רשום להתראות.",
    testSent: "התראת בדיקה נשלחה. אם היא לא מופיעה, בדקו את הגדרות ההתראות והסוללה במכשיר.",
    testRenewedAndSent: "הרישום להתראות חודש אוטומטית ונשלחה התראת בדיקה.",
  },
  menu: {
    markSeen: "סימון הכול כנצפה",
    manageStages: "ניהול שלבים",
    openLeadsCenter: "פתיחה ב-Leads Center",
    testNotification: "שליחת התראת בדיקה",
    unsubscribe: "כיבוי התראות במכשיר הזה",
  },
  list: {
    noToken: "אסימון העמוד של Meta לא הוגדר, ולכן הלידים מוצגים רק עם המזהה שלהם. ראו README.",
    empty: "אין לידים עדיין. לידים חדשים יופיעו כאן וכהתראות.",
    emptyPage: "אין לידים עדיין בעמוד הזה.",
    emptyStage: "אין לידים בשלב הזה.",
    showAllStages: "הצגת כל השלבים",
    markedSeen: "כל הלידים סומנו כנצפו.",
  },
  stages: {
    label: "שלב",
    all: "הכול",
    filterAria: "סינון לפי שלב",
    changeAria: (name: string): string => `שינוי שלב (כרגע: ${name})`,
    sheetTitle: "העברת שלב",
    sheetNoteLocal: "השלב נשמר מקומית ב-Meta Leads. Meta אינה מאפשרת לעדכן שלבים ב-Leads Center דרך ה-API.",
    sheetNoteCapi: (secs: number): string =>
      `השלב נשמר מקומית. לאחר ${secs} שניות יישלח אירוע חד-כיווני ל-Meta דרך Conversions API.`,
    sheetNoteCapiImmediate: "השלב נשמר מקומית, ונשלח אירוע חד-כיווני ל-Meta דרך Conversions API.",
    movedLocal: (stageName: string): string => `הועבר לשלב ${stageName}.`,
    movedCapi: (stageName: string, secs: number): string =>
      secs > 0
        ? `הועבר לשלב ${stageName}. שליחה ל-Meta בעוד ${secs} ש׳.`
        : `הועבר לשלב ${stageName} ונשלח ל-Meta.`,
    undo: "ביטול",
    undone: "השינוי בוטל והשליחה ל-Meta נעצרה.",
    manageTitle: "ניהול שלבים",
    namePlaceholder: "שם השלב",
    descriptionPlaceholder: "תיאור קצר (אופציונלי)",
    colorAria: "צבע שלב",
    moveUp: "הזזה למעלה",
    moveDown: "הזזה למטה",
    remove: "הסרת שלב",
    saved: (reassigned: number): string =>
      reassigned > 0
        ? `השלבים נשמרו (${leads(reassigned)} הועברו לשלב הראשון).`
        : "השלבים נשמרו.",
    needOne: "חייב להישאר לפחות שלב אחד.",
    emptyName: "יש להזין שם לכל שלב.",
    maxReached: "ניתן להגדיר עד 30 שלבים.",
    colorNames: {
      blue: "כחול",
      amber: "כתום",
      green: "ירוק",
      slate: "אפור",
      rose: "אדום",
      violet: "סגול",
      teal: "טורקיז",
    },
  },
  capi: {
    pending: (eventName: string): string => `ממתין לשליחה ל-Meta (${eventName})`,
    sent: (eventName: string): string => `נשלח ל-Meta (${eventName})`,
    failed: (eventName: string): string => `השליחה ל-Meta נכשלה (${eventName})`,
  },
  del: {
    button: "מחיקת ליד",
    dialogTitle: "מחיקת ליד?",
    dialogBody: (title: string): string =>
      `למחוק את "${title}" מ-Meta Leads? לידים אמיתיים נשארים ב-Meta Leads Center (ה-API מאפשר למחוק רק לידים לבדיקה), אך הליד לא יוחזר בסנכרון אוטומטי.`,
    deletedBoth: "הליד נמחק גם כאן וגם ב-Meta.",
    deletedLocalOnly: "הליד הוסר מכאן ולא יוחזר בסנכרון. ב-Meta הוא נשאר ב-Leads Center.",
    deletedNotFound: "הליד הוסר מכאן (כבר לא היה קיים ב-Meta).",
  },
  lead: {
    adDetails: "פרטי המודעה",
    page: "עמוד",
    received: "התקבל",
    form: "טופס",
    campaign: "קמפיין",
    adSet: "קבוצת מודעות",
    ad: "מודעה",
    organic: "אורגני",
    partner: "שותף",
    leadId: "מזהה ליד",
    yes: "כן",
    no: "לא",
    checked: "סומן",
    notChecked: "לא סומן",
    retry: "ניסיון חוזר",
    whatsapp: "וואטסאפ",
    addToCrm: "הוספה ל-CRM",
    crmLeadSource: (platform?: string): string => (platform ? `ליד מ-${platform}` : "ליד מ-Meta"),
    openLeadsCenter: "פתיחה ב-Leads Center",
    gone: "הליד הזה לא קיים (ייתכן שהוסר ב-Meta).",
  },
  state: {
    loading: "טוען…",
    wrong: (msg: string): string => `משהו השתבש: ${msg}`,
    couldNotStart: (msg: string): string => `לא ניתן להפעיל את האפליקציה: ${msg}`,
  },
  api: {
    sessionExpired: "פג תוקף ההתחברות. רעננו את הדף כדי להתחבר שוב.",
    badResponse: (status: number): string =>
      `השרת לא הגיב כראוי (HTTP ${status}). ייתכן שהוא מופעל מחדש או שהבקשה נמשכה זמן רב מדי; בדקו את יומני הקונטיינר.`,
  },
  sync: {
    changes: (added: number, removed: number): string => {
      const parts = [added > 0 && `${leads(added)} נוספו`, removed > 0 && `${leads(removed)} הוסרו`].filter(Boolean);
      return `סונכרן עם Meta: ${parts.join(", ")}.`;
    },
    upToDate: "הכול מעודכן מול Meta.",
    skippedForms: (n: number): string => `לא ניתן היה לקרוא במלואם ${forms(n)}, ולכן לא נבדקו בהם מחיקות.`,
    unverified: (n: number): string => `לא ניתן היה לאמת ${leads(n)}, והם נשמרו.`,
    failed: (msg: string): string => `הסנכרון עם Meta נכשל: ${msg}`,
  },
  time: {
    now: "הרגע",
    minutes: (n: number): string => `לפני ${n} דק׳`,
    hours: (n: number): string => `לפני ${n} שע׳`,
  },
  stats: {
    range: "טווח זמן",
    days: (n: number): string => `${n} ימים`,
    none: (days: number): string => `אין לידים ב-${days} הימים האחרונים.`,
    leads: "לידים",
    today: "היום",
    perDay: "ליום",
    onAverage: "בממוצע",
    busiestDay: "היום העמוס ביותר",
    peakHour: "שעת שיא",
    localTime: "שעון מקומי",
    paid: "ממומן",
    organic: "אורגני",
    vsBefore: (change: string, days: number): string => `${change} לעומת ${days} הימים שקדמו`,
    readout: (total: number, days: number): string => `${leads(total)} ב-${days} הימים האחרונים. הקישו על עמודה כדי לראות את היום שלה.`,
    hoursReadout: "מתי הלידים מגיעים, לפי השעון המקומי שלכם.",
    perDayTitle: "לידים לפי יום",
    byPlatform: "לפי פלטפורמה",
    byAd: "לפי מודעה",
    byCampaign: "לפי קמפיין",
    byForm: "לפי טופס",
    byHour: "לפי שעה ביום",
    to: (from: string, until: string): string => `${from} עד ${until}`,
    unknown: "לא ידוע",
    other: (n: number): string => `אחר (${n})`,
  },
} as const;
