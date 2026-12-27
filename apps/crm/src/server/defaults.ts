import type { BusinessSettings, ProductConfig, StatusConfig } from "../shared/types.js";
import {
  DEFAULT_WHATSAPP_FRIDAY_CUTOFF,
  DEFAULT_WHATSAPP_SEND_END,
  DEFAULT_WHATSAPP_SEND_START,
  WHATSAPP_TEMPLATE_VAR_KEYS,
} from "../shared/whatsappTemplates.js";

export const DEFAULT_STATUSES: StatusConfig[] = [
  { key: "active", label: "לקוח פעיל", sort_order: 0 },
  { key: "irrelevant", label: "לא רלוונטי", sort_order: 1 },
  { key: "interested", label: "מתעניין", sort_order: 2 },
  { key: "hot", label: "לקוח חם", sort_order: 3 },
  { key: "new", label: "חדש", sort_order: 4 },
];

export const DEFAULT_PAYMENT_LINK_TEMPLATE =
  "היי {first_name}! 🎤\nנקבע {event_title} לתאריך {event_date}{event_time_part}.\n{price_part}{payment_link_part}\nאשמח לראותך! 🎶";

export const DEFAULT_PAYMENT_REMINDER_BEFORE_TEMPLATE =
  "היי {first_name}! 👋\nתזכורת קטנה ל{event_title} מחר ({event_date}{event_time_part}).\nאם עדיין לא הספקת להסדיר תשלום{price_part_short}:\n{payment_link_part}\nנתראה מחר! 🎶";

export const DEFAULT_PAYMENT_REMINDER_AFTER_TEMPLATE =
  "היי {first_name}! 🎶\nתודה על ה{event_title} ({event_date})!\nרק מזכירה להסדיר תשלום{price_part_short} אם עדיין לא בוצע:\n{payment_link_part}\nתודה רבה!";

export const DEFAULT_SETTINGS: BusinessSettings = {
  business_name: "נורית אגמי- מוזיקה חיה לאירועים",
  sender_name: "נורית אגמי",
  followup_days: 4,
  whatsapp_template:
    "היי {first_name}! 👋\nכאן {business_name}.\nתודה על הפנייה! הנה כמה מילים על *{product_title}*:\n{summary}\n\n{links}\n\nאשמח לדבר ולכוון אותך להצעה מדויקת 🎶",
  followup_subject: "רק בודק/ת שהכול התקבל – {product_title}",
  followup_body:
    "היי {first_name},\n\nרציתי לבדוק אם יצא לך להציץ בחומרים ששלחתי בנושא {product_title}.\nאשמח לענות על כל שאלה, ולהתאים הצעה לתאריך ולקהל שלך.\n\n{links}\n\nבברכה,\n{business_name}",
  payment_link_whatsapp_template: DEFAULT_PAYMENT_LINK_TEMPLATE,
  payment_reminder_before_template: DEFAULT_PAYMENT_REMINDER_BEFORE_TEMPLATE,
  payment_reminder_after_template: DEFAULT_PAYMENT_REMINDER_AFTER_TEMPLATE,
  whatsapp_auto_reminders_enabled: false,
  whatsapp_auto_reminders_enabled_at: null,
  whatsapp_send_start_time: DEFAULT_WHATSAPP_SEND_START,
  whatsapp_send_end_time: DEFAULT_WHATSAPP_SEND_END,
  whatsapp_skip_shabbat: true,
  whatsapp_friday_cutoff_time: DEFAULT_WHATSAPP_FRIDAY_CUTOFF,
  whatsapp_template_payment_link_name: "",
  whatsapp_template_payment_link_lang: "he",
  whatsapp_template_payment_link_vars: [...WHATSAPP_TEMPLATE_VAR_KEYS],
  whatsapp_template_before_name: "",
  whatsapp_template_before_lang: "he",
  whatsapp_template_before_vars: [...WHATSAPP_TEMPLATE_VAR_KEYS],
  whatsapp_template_after_name: "",
  whatsapp_template_after_lang: "he",
  whatsapp_template_after_vars: [...WHATSAPP_TEMPLATE_VAR_KEYS],
};

export const DEFAULT_VOCAL_LESSON_PRODUCT: ProductConfig = {
  key: "vocal_lesson",
  title: "שיעור פיתוח קול",
  summary: "שיעור פיתוח קול אישי המותאם לרמה, לסגנון ולמטרות שלך – טכניקה נשימתית, שירה בריאה והגשה.",
  videos: [],
  pdf: "",
  email_subject: "שיעור פיתוח קול – פרטים ותיאום",
  email_body:
    "היי {first_name},\n\nתודה על הפנייה לגבי שיעורי פיתוח קול!\n{summary}\n\nאשמח לתאם שיעור היכרות ולשמוע מה המטרות שלך.\n\nבברכה,\n{business_name}",
  sort_order: 6,
  kind: "lesson",
  default_duration_minutes: 45,
  default_price_ils: 180,
  payment_link: "",
  payment_links_by_duration: {},
};

export const DEFAULT_PRODUCTS: ProductConfig[] = [
  {
    key: "sing_along",
    title: "מופע שירה בציבור",
    summary:
      "ערב שירה משותפת עם גיטרה וקהל שלם שרוצה לשיר – שירים מוכרים, אווירה חמה, ללא צורך בידע מוזיקלי.",
    videos: ["https://example.com/video-sing-along"],
    pdf: "https://example.com/sing-along.pdf",
    email_subject: "מופע שירה בציבור – חומרים והצעה",
    email_body:
      "היי {first_name},\n\nתודה על הפנייה! מצורפים הפרטים על מופע השירה בציבור:\n{summary}\n\n{links}\n\nאשמח לתאם שיחה קצרה ולהכין הצעת מחיר מותאמת.\n\nבברכה,\n{business_name}",
    sort_order: 0,
    kind: "performance",
    default_duration_minutes: 60,
    default_price_ils: null,
    payment_link: "",
  },
  {
    key: "band",
    title: "הופעת להקה",
    summary: "הופעה חיה בהרכב להקה מלאה, ברפרטואר שמותאם לאירוע ולקהל.",
    videos: ["https://example.com/video-band"],
    pdf: "https://example.com/band.pdf",
    email_subject: "הופעת להקה – חומרים והצעה",
    email_body:
      "היי {first_name},\n\nשמח לשלוח לך את החומרים על הופעת הלהקה:\n{summary}\n\n{links}\n\nכדי להכין הצעת מחיר אצטרך תאריך, מיקום וגודל קהל משוער.\n\nבברכה,\n{business_name}",
    sort_order: 1,
    kind: "performance",
    default_duration_minutes: 90,
    default_price_ils: null,
    payment_link: "",
  },
  {
    key: "duo",
    title: "הופעת דואו",
    summary: "הופעה חיה בהרכב דואו אינטימי ומגוון, ברפרטואר שמותאם לאירוע ולקהל.",
    videos: ["https://example.com/video-duo"],
    pdf: "https://example.com/duo.pdf",
    email_subject: "הופעת דואו – חומרים והצעה",
    email_body:
      "היי {first_name},\n\nשמח לשלוח לך את החומרים על הופעת הדואו:\n{summary}\n\n{links}\n\nכדי להכין הצעת מחיר אצטרך תאריך, מיקום וגודל קהל משוער.\n\nבברכה,\n{business_name}",
    sort_order: 2,
    kind: "performance",
    default_duration_minutes: 60,
    default_price_ils: null,
    payment_link: "",
  },
  {
    key: "early_childhood",
    title: "סדנת מוזיקה לגיל הרך",
    summary:
      "סדנה חווייתית לגיל הרך: שירים, קצב, תנועה וכלי נגינה – בליווי ההורים או הצוות החינוכי.",
    videos: ["https://example.com/video-kids"],
    pdf: "https://example.com/early-childhood.pdf",
    email_subject: "סדנת מוזיקה לגיל הרך – פרטים ומחיר",
    email_body:
      "היי {first_name},\n\nתודה על העניין בסדנת הגיל הרך!\n{summary}\n\n{links}\n\nאשמח לספר עוד ולתאם מועד מתאים.\n\nבברכה,\n{business_name}",
    sort_order: 3,
    kind: "performance",
    default_duration_minutes: 45,
    default_price_ils: null,
    payment_link: "",
  },
  {
    key: "adult_workshop",
    title: "סדנת נגינה למבוגרים",
    summary:
      "סדנת נגינה מעשית למתחילים ולממשיכים – קבוצה קטנה, אווירה נעימה, ומנגנים כבר מהמפגש הראשון.",
    videos: ["https://example.com/video-adults"],
    pdf: "https://example.com/adult-workshop.pdf",
    email_subject: "סדנת נגינה למבוגרים – פרטים והרשמה",
    email_body:
      "היי {first_name},\n\nמצורפים הפרטים על סדנת הנגינה למבוגרים:\n{summary}\n\n{links}\n\nנשמח לראות אותך – אפשר לחזור אליי עם כל שאלה.\n\nבברכה,\n{business_name}",
    sort_order: 4,
    kind: "performance",
    default_duration_minutes: 60,
    default_price_ils: null,
    payment_link: "",
  },
  {
    key: "private_event",
    title: "הופעה לאירוע פרטי",
    summary: "הופעה אישית לחתונה, יום הולדת או אירוע משפחתי – מותאמת לך ולאורחים שלך.",
    videos: ["https://example.com/video-private"],
    pdf: "https://example.com/private-event.pdf",
    email_subject: "הופעה לאירוע פרטי – הצעה אישית",
    email_body:
      "היי {first_name},\n\nתודה שפנית! הנה הפרטים על הופעה לאירוע פרטי:\n{summary}\n\n{links}\n\nכדי לדייק את ההצעה – מה התאריך ומספר האורחים המשוער?\n\nבברכה,\n{business_name}",
    sort_order: 5,
    kind: "performance",
    default_duration_minutes: 60,
    default_price_ils: null,
    payment_link: "",
  },
  DEFAULT_VOCAL_LESSON_PRODUCT,
  {
    key: "general",
    title: "כללי – נדרש סיווג ידני",
    summary: "מופעים, שירה בציבור, סדנאות מוזיקליות ושיעורי פיתוח קול לכל סוגי האירועים והקהלים.",
    videos: [],
    pdf: "",
    email_subject: "היכרות והצעה – {business_name}",
    email_body:
      "היי {first_name},\n\nשמי {sender_name} ואשמח להכיר ולספר על הפעילות שלי:\n{summary}\n\n{links}\n\nאשמח לשמוע מה מתאים לכם ולהתאים הצעה.\n\nבברכה,\n{business_name}",
    sort_order: 7,
    kind: "performance",
    default_duration_minutes: 60,
    default_price_ils: null,
    payment_link: "",
  },
];
