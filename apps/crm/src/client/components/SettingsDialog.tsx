import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import {
  PAYMENT_LINK_DURATION_MAX,
  PAYMENT_LINK_DURATION_MIN,
} from "../../shared/paymentLinks.js";
import type {
  BusinessSettings,
  EmailMode,
  ProductConfig,
  SettingsResponse,
  StatusConfig,
} from "../../shared/types.js";
import { api, getErrorMessage } from "../api.js";
import {
  applyThemePreference,
  detectSystemScheme,
  readThemePreference,
  type ThemePreference,
} from "../theme.js";
import { useConfirm } from "./ConfirmDialog.js";
import { Icon } from "./Icon.js";
import { ModalDialog } from "./ModalDialog.js";
import { useToast } from "./Toast.js";

export type SettingsTab = "general" | "statuses" | "products";

export interface SettingsDialogProps {
  open: boolean;
  initialTab: SettingsTab;
  statusUsageCounts?: Record<string, number>;
  productUsageCounts?: Record<string, number>;
  runningFollowups?: boolean;
  onRunFollowups?: () => void;
  onClose: () => void;
  onChanged: () => Promise<void>;
}

interface DurationPaymentLinkRow {
  id: string;
  duration: string;
  url: string;
}

let nextDurationRowSeq = 0;
function makeDurationRowId(): string {
  nextDurationRowSeq += 1;
  return `dur-link-${nextDurationRowSeq}`;
}

interface ProductFormState {
  key: string;
  title: string;
  kind: "performance" | "lesson";
  default_duration_minutes: string;
  default_price_ils: string;
  payment_link: string;
  payment_links_by_duration: DurationPaymentLinkRow[];
  summary: string;
  videos: string;
  pdf: string;
  email_subject: string;
  email_body: string;
}

const DEFAULT_PRODUCT_BODY =
  "היי {first_name},\n\nמצורפים הפרטים על {product_title}:\n{summary}\n\n{links}\n\nבברכה,\n{business_name}";

const EMPTY_SETTINGS: BusinessSettings = {
  business_name: "",
  sender_name: "",
  followup_days: 4,
  whatsapp_template: "",
  followup_subject: "",
  followup_body: "",
  payment_link_whatsapp_template: "",
  payment_reminder_before_template: "",
  payment_reminder_after_template: "",
};

const TABS: ReadonlyArray<{ id: SettingsTab; label: string }> = [
  { id: "general", label: "כללי ותבניות" },
  { id: "statuses", label: "סטטוסים" },
  { id: "products", label: "מופעים" },
];

const TEMPLATE_VARIABLES: ReadonlyArray<{ token: string; label: string }> = [
  { token: "{first_name}", label: "שם פרטי" },
  { token: "{product_title}", label: "שם המופע" },
  { token: "{links}", label: "קישורים" },
  { token: "{summary}", label: "תקציר" },
  { token: "{full_name}", label: "שם מלא" },
  { token: "{business_name}", label: "שם העסק" },
  { token: "{sender_name}", label: "שם השולח" },
];

type TemplateFieldKey =
  | "whatsapp_template"
  | "followup_subject"
  | "followup_body"
  | "product_email_body";

function productToForm(p: ProductConfig | null): ProductFormState {
  if (!p) {
    return {
      key: "",
      title: "",
      kind: "performance",
      default_duration_minutes: "",
      default_price_ils: "",
      payment_link: "",
      payment_links_by_duration: [],
      summary: "",
      videos: "",
      pdf: "",
      email_subject: "",
      email_body: DEFAULT_PRODUCT_BODY,
    };
  }
  const durationRows: DurationPaymentLinkRow[] = Object.entries(p.payment_links_by_duration ?? {})
    .sort((a, b) => Number(a[0]) - Number(b[0]))
    .map(([duration, url]) => ({
      id: makeDurationRowId(),
      duration,
      url,
    }));
  return {
    key: p.key,
    title: p.title,
    kind: p.kind ?? "performance",
    default_duration_minutes:
      p.default_duration_minutes != null ? String(p.default_duration_minutes) : "",
    default_price_ils: p.default_price_ils != null ? String(p.default_price_ils) : "",
    payment_link: p.payment_link ?? "",
    payment_links_by_duration: durationRows,
    summary: p.summary,
    videos: p.videos.join("\n"),
    pdf: p.pdf,
    email_subject: p.email_subject,
    email_body: p.email_body,
  };
}

function isDurationRowsEqual(
  a: readonly DurationPaymentLinkRow[],
  b: readonly DurationPaymentLinkRow[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i]!.duration !== b[i]!.duration || a[i]!.url !== b[i]!.url) return false;
  }
  return true;
}

function isProductFormEqual(a: ProductFormState, b: ProductFormState): boolean {
  return (
    a.key === b.key &&
    a.title === b.title &&
    a.kind === b.kind &&
    a.default_duration_minutes === b.default_duration_minutes &&
    a.default_price_ils === b.default_price_ils &&
    a.payment_link === b.payment_link &&
    isDurationRowsEqual(a.payment_links_by_duration, b.payment_links_by_duration) &&
    a.summary === b.summary &&
    a.videos === b.videos &&
    a.pdf === b.pdf &&
    a.email_subject === b.email_subject &&
    a.email_body === b.email_body
  );
}

function generateProductKey(): string {
  const randomPart = Math.random().toString(36).slice(2, 10).replace(/[^a-z0-9]/g, "0");
  return `prod_${randomPart || "item"}`;
}

function renderSampleTemplate(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? (values[key] ?? match) : match,
  );
}

export function SettingsDialog({
  open,
  initialTab,
  statusUsageCounts = {},
  productUsageCounts = {},
  runningFollowups = false,
  onRunFollowups,
  onClose,
  onChanged,
}: SettingsDialogProps) {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const toast = useToast();
  const confirm = useConfirm();
  const productTitleRef = useRef<HTMLInputElement>(null);
  const whatsappTextareaRef = useRef<HTMLTextAreaElement>(null);
  const followupSubjectRef = useRef<HTMLInputElement>(null);
  const followupTextareaRef = useRef<HTMLTextAreaElement>(null);
  const productBodyTextareaRef = useRef<HTMLTextAreaElement>(null);
  const activeTemplateTargetRef = useRef<TemplateFieldKey>("whatsapp_template");
  const tabRefs = useRef<Record<SettingsTab, HTMLButtonElement | null>>({
    general: null,
    statuses: null,
    products: null,
  });

  const [themePref, setThemePref] = useState<ThemePreference>(() => readThemePreference());
  const [systemScheme, setSystemScheme] = useState<"light" | "dark">(() => detectSystemScheme());

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === "color-scheme" || e.key === null) {
        const next = readThemePreference();
        setThemePref(next);
        applyThemePreference(next);
      }
    };
    const mql =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-color-scheme: dark)")
        : null;
    const onMediaChange = () => setSystemScheme(detectSystemScheme());
    window.addEventListener("storage", onStorage);
    mql?.addEventListener?.("change", onMediaChange);
    return () => {
      window.removeEventListener("storage", onStorage);
      mql?.removeEventListener?.("change", onMediaChange);
    };
  }, []);

  const handleThemeChange = (next: ThemePreference) => {
    setThemePref(next);
    applyThemePreference(next);
  };

  const [loadingSettings, setLoadingSettings] = useState(false);
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const [general, setGeneral] = useState<BusinessSettings>(EMPTY_SETTINGS);
  const [generalBaseline, setGeneralBaseline] = useState<BusinessSettings>(EMPTY_SETTINGS);
  const [followupDaysText, setFollowupDaysText] = useState("4");
  const [followupDaysBaselineText, setFollowupDaysBaselineText] = useState("4");
  const [emailMode, setEmailMode] = useState<EmailMode>("simulated");
  const [testEmailTo, setTestEmailTo] = useState("");
  const [statuses, setStatuses] = useState<StatusConfig[]>([]);
  const [statusDrafts, setStatusDrafts] = useState<Record<string, string>>({});
  const [newStatusLabel, setNewStatusLabel] = useState("");
  const [products, setProducts] = useState<ProductConfig[]>([]);
  const [selectedProdKey, setSelectedProdKey] = useState("");
  const [creatingNewProd, setCreatingNewProd] = useState(false);
  const [productForm, setProductForm] = useState<ProductFormState>(() => productToForm(null));
  const [productBaseline, setProductBaseline] = useState<ProductFormState>(() =>
    productToForm(null),
  );

  const [savingGeneral, setSavingGeneral] = useState(false);
  const [sendingTestEmail, setSendingTestEmail] = useState(false);
  const [addingStatus, setAddingStatus] = useState(false);
  const [savingStatusKey, setSavingStatusKey] = useState<string | null>(null);
  const [savingProduct, setSavingProduct] = useState(false);
  const [deletingProduct, setDeletingProduct] = useState(false);
  const [durationLinksError, setDurationLinksError] = useState<string | null>(null);
  const durationLinksHintId = useId();
  const durationLinksErrorId = useId();

  const syncProductSelection = (list: ProductConfig[], preferredKey?: string) => {
    setDurationLinksError(null);
    const active =
      (preferredKey && list.find((p) => p.key === preferredKey)) || list[0] || null;
    if (active) {
      const formVal = productToForm(active);
      setSelectedProdKey(active.key);
      setCreatingNewProd(false);
      setProductForm(formVal);
      setProductBaseline(formVal);
    } else {
      const formVal = productToForm(null);
      setSelectedProdKey("");
      setCreatingNewProd(true);
      setProductForm(formVal);
      setProductBaseline(formVal);
    }
  };

  useEffect(() => {
    if (!open) return;
    setActiveTab(initialTab);
    setLoadingSettings(true);

    let cancelled = false;
    void api<SettingsResponse>("GET", "/api/settings")
      .then((data) => {
        if (cancelled) return;
        setGeneral(data.settings);
        setGeneralBaseline(data.settings);
        const daysStr = String(data.settings.followup_days ?? 4);
        setFollowupDaysText(daysStr);
        setFollowupDaysBaselineText(daysStr);
        setEmailMode(data.email_mode);
        setTestEmailTo((prev) => prev || data.smtp_from || "");
        setStatuses(data.statuses);
        setStatusDrafts(
          Object.fromEntries(data.statuses.map((s) => [s.key, s.label])),
        );
        setProducts(data.products);
        syncProductSelection(data.products);
      })
      .catch((err) => {
        if (!cancelled) toast(getErrorMessage(err), "error");
      })
      .finally(() => {
        if (!cancelled) setLoadingSettings(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, initialTab, toast]);

  const isGeneralDirty = useMemo(
    () =>
      general.business_name !== generalBaseline.business_name ||
      general.sender_name !== generalBaseline.sender_name ||
      followupDaysText !== followupDaysBaselineText ||
      general.whatsapp_template !== generalBaseline.whatsapp_template ||
      general.followup_subject !== generalBaseline.followup_subject ||
      general.followup_body !== generalBaseline.followup_body ||
      (general.payment_link_whatsapp_template ?? "") !==
        (generalBaseline.payment_link_whatsapp_template ?? "") ||
      (general.payment_reminder_before_template ?? "") !==
        (generalBaseline.payment_reminder_before_template ?? "") ||
      (general.payment_reminder_after_template ?? "") !==
        (generalBaseline.payment_reminder_after_template ?? ""),
    [followupDaysBaselineText, followupDaysText, general, generalBaseline],
  );

  const isProductDirty = useMemo(
    () => !isProductFormEqual(productForm, productBaseline),
    [productBaseline, productForm],
  );

  const requestClose = useCallback(async () => {
    if (savingGeneral || savingProduct || deletingProduct) return;
    if (isGeneralDirty || isProductDirty) {
      const ok = await confirm({
        title: "שינויים שלא נשמרו בהגדרות",
        message: "יש שינויים בהגדרות שטרם נשמרו.",
        details: "יציאה עכשיו תמחק את השינויים שביצעת.",
        confirmLabel: "צא בלי לשמור",
        cancelLabel: "חזור להגדרות",
        tone: "danger",
      });
      if (!ok) return;
    }
    onClose();
  }, [confirm, deletingProduct, isGeneralDirty, isProductDirty, onClose, savingGeneral, savingProduct]);

  const switchTab = useCallback(
    async (nextTab: SettingsTab, focusAfter = false) => {
      if (nextTab === activeTab) return;
      const leavingDirtyGeneral = activeTab === "general" && isGeneralDirty;
      const leavingDirtyProduct = activeTab === "products" && isProductDirty;
      if (leavingDirtyGeneral || leavingDirtyProduct) {
        const ok = await confirm({
          title: "שינויים שלא נשמרו בלשונית",
          message: "לעבור ללשונית אחרת בלי לשמור?",
          details: "השינויים שערכת בלשונית הנוכחית יתאפסו.",
          confirmLabel: "עבור בלי לשמור",
          cancelLabel: "הישאר ושמור",
          tone: "danger",
        });
        if (!ok) return;
        if (leavingDirtyGeneral) {
          setGeneral(generalBaseline);
          setFollowupDaysText(followupDaysBaselineText);
        }
        if (leavingDirtyProduct) {
          setProductForm(productBaseline);
        }
      }
      setActiveTab(nextTab);
      if (focusAfter) {
        queueMicrotask(() => tabRefs.current[nextTab]?.focus());
      }
    },
    [
      activeTab,
      confirm,
      followupDaysBaselineText,
      generalBaseline,
      isGeneralDirty,
      isProductDirty,
      productBaseline,
    ],
  );

  const handleTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>, currentIdx: number) => {
    // RTL tablist: ArrowLeft moves to next tab, ArrowRight moves to previous tab.
    let nextIdx: number | null = null;
    if (e.key === "ArrowLeft") nextIdx = (currentIdx + 1) % TABS.length;
    else if (e.key === "ArrowRight") nextIdx = (currentIdx - 1 + TABS.length) % TABS.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = TABS.length - 1;

    if (nextIdx !== null) {
      e.preventDefault();
      const nextTab = TABS[nextIdx];
      if (nextTab) {
        void switchTab(nextTab.id, true);
      }
    }
  };

  const insertTokenIntoTemplate = (token: string, targetOverride?: TemplateFieldKey) => {
    const targetKey = targetOverride ?? activeTemplateTargetRef.current;
    const refMap: Record<TemplateFieldKey, HTMLTextAreaElement | HTMLInputElement | null> = {
      whatsapp_template: whatsappTextareaRef.current,
      followup_subject: followupSubjectRef.current,
      followup_body: followupTextareaRef.current,
      product_email_body: productBodyTextareaRef.current,
    };
    const el = refMap[targetKey];

    const insertText = (current: string): string => {
      if (!el) return current ? `${current} ${token}` : token;
      const start = el.selectionStart ?? current.length;
      const end = el.selectionEnd ?? current.length;
      const next = `${current.slice(0, start)}${token}${current.slice(end)}`;
      queueMicrotask(() => {
        el.focus();
        const pos = start + token.length;
        el.setSelectionRange?.(pos, pos);
      });
      return next;
    };

    if (targetKey === "whatsapp_template") {
      setGeneral((prev) => ({ ...prev, whatsapp_template: insertText(prev.whatsapp_template) }));
    } else if (targetKey === "followup_subject") {
      setGeneral((prev) => ({ ...prev, followup_subject: insertText(prev.followup_subject) }));
    } else if (targetKey === "followup_body") {
      setGeneral((prev) => ({ ...prev, followup_body: insertText(prev.followup_body) }));
    } else {
      setProductForm((prev) => ({ ...prev, email_body: insertText(prev.email_body) }));
    }
  };

  const handleGeneralSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (savingGeneral) return;
    const parsedDays = Number.parseInt(followupDaysText.trim(), 10);
    if (!Number.isInteger(parsedDays) || parsedDays < 1 || parsedDays > 365) {
      toast("מספר ימי המעקב חייב להיות מספר שלם בין 1 ל-365", "error");
      return;
    }

    const payload: BusinessSettings = {
      business_name: general.business_name.trim(),
      sender_name: general.sender_name.trim(),
      followup_days: parsedDays,
      whatsapp_template: general.whatsapp_template,
      followup_subject: general.followup_subject.trim(),
      followup_body: general.followup_body,
      payment_link_whatsapp_template: general.payment_link_whatsapp_template ?? "",
      payment_reminder_before_template: general.payment_reminder_before_template ?? "",
      payment_reminder_after_template: general.payment_reminder_after_template ?? "",
    };
    setSavingGeneral(true);
    try {
      await api<BusinessSettings>("PUT", "/api/settings", payload);
      setGeneral(payload);
      setGeneralBaseline(payload);
      const nextDaysText = String(payload.followup_days);
      setFollowupDaysText(nextDaysText);
      setFollowupDaysBaselineText(nextDaysText);
      toast("ההגדרות הכלליות נשמרו", "success");
      await onChanged();
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setSavingGeneral(false);
    }
  };

  const handleTestEmailSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (sendingTestEmail) return;
    setSendingTestEmail(true);
    try {
      const res = await api<{ mode: "sent" | "simulated"; to: string }>(
        "POST",
        "/api/settings/test-email",
        { to: testEmailTo.trim() },
      );
      if (res.mode === "simulated") {
        toast(`מצב תרגול: מייל הבדיקה ל-${res.to} נרשם בהיסטוריה (תיבת המייל לא מחוברת)`);
      } else {
        toast(`מייל בדיקה נשלח בהצלחה ל-${res.to}`, "success");
      }
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setSendingTestEmail(false);
    }
  };

  const handleAddStatus = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const label = newStatusLabel.trim();
    if (!label || addingStatus) return;
    setAddingStatus(true);
    try {
      const saved = await api<StatusConfig>("POST", "/api/settings/statuses", { label });
      setStatuses((prev) => [...prev, saved]);
      setStatusDrafts((prev) => ({ ...prev, [saved.key]: saved.label }));
      setNewStatusLabel("");
      toast(`הסטטוס "${saved.label}" נוסף`, "success");
      await onChanged();
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setAddingStatus(false);
    }
  };

  const handleSaveStatus = async (status: StatusConfig) => {
    const label = (statusDrafts[status.key] ?? "").trim();
    if (!label) {
      toast("שם הסטטוס לא יכול להיות ריק", "error");
      return;
    }
    if (savingStatusKey !== null) return;
    setSavingStatusKey(status.key);
    try {
      const saved = await api<StatusConfig>(
        "PUT",
        `/api/settings/statuses/${encodeURIComponent(status.key)}`,
        { label, sort_order: status.sort_order },
      );
      setStatuses((prev) => prev.map((s) => (s.key === saved.key ? saved : s)));
      setStatusDrafts((prev) => ({ ...prev, [saved.key]: saved.label }));
      toast(`הסטטוס "${saved.label}" עודכן`, "success");
      await onChanged();
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setSavingStatusKey(null);
    }
  };

  const handleDeleteStatus = async (status: StatusConfig) => {
    const usedCount = statusUsageCounts[status.key] ?? 0;
    const details =
      usedCount > 0
        ? `סטטוס זה משויך כרגע ל-${usedCount} לקוחות.`
        : "לא נמצאו לקוחות המשויכים לסטטוס זה.";
    const ok = await confirm({
      title: `מחיקת סטטוס – ${status.label}`,
      message: `למחוק את הסטטוס "${status.label}"?`,
      details,
      confirmLabel: "מחק סטטוס",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await api("DELETE", `/api/settings/statuses/${encodeURIComponent(status.key)}`);
      setStatuses((prev) => prev.filter((s) => s.key !== status.key));
      toast("הסטטוס נמחק", "success");
      await onChanged();
    } catch (err) {
      toast(getErrorMessage(err), "error");
    }
  };

  const handleSelectProduct = async (key: string) => {
    if (key === selectedProdKey && !creatingNewProd) return;
    if (isProductDirty) {
      const ok = await confirm({
        title: "שינויים שלא נשמרו במוצר",
        message: "יש שינויים במוצר הנוכחי שטרם נשמרו.",
        details: "מעבר למוצר אחר יבטל את השינויים.",
        confirmLabel: "עבור בלי לשמור",
        cancelLabel: "חזור למוצר",
        tone: "danger",
      });
      if (!ok) return;
    }
    setDurationLinksError(null);
    setSelectedProdKey(key);
    const found = products.find((p) => p.key === key) ?? null;
    const nextForm = productToForm(found);
    setCreatingNewProd(!found);
    setProductForm(nextForm);
    setProductBaseline(nextForm);
  };

  const handleNewProduct = async () => {
    if (isProductDirty) {
      const ok = await confirm({
        title: "שינויים שלא נשמרו במוצר",
        message: "יש שינויים במוצר הנוכחי שטרם נשמרו.",
        details: "פתיחת מוצר חדש תבטל את השינויים שביצעת.",
        confirmLabel: "צור מוצר חדש",
        cancelLabel: "חזור לעריכה",
        tone: "danger",
      });
      if (!ok) return;
    }
    const empty = productToForm(null);
    setDurationLinksError(null);
    setSelectedProdKey("");
    setCreatingNewProd(true);
    setProductForm(empty);
    setProductBaseline(empty);
    queueMicrotask(() => productTitleRef.current?.focus());
  };

  const handleAddDurationLinkRow = (presetDuration = "") => {
    setDurationLinksError(null);
    const newRow: DurationPaymentLinkRow = {
      id: makeDurationRowId(),
      duration: presetDuration,
      url: "",
    };
    setProductForm((prev) => ({
      ...prev,
      payment_links_by_duration: [...prev.payment_links_by_duration, newRow],
    }));
    queueMicrotask(() => {
      const targetId = presetDuration ? `${newRow.id}-url` : `${newRow.id}-dur`;
      document.getElementById(targetId)?.focus();
    });
  };

  const handleUpdateDurationLinkRow = (
    rowId: string,
    field: "duration" | "url",
    value: string,
  ) => {
    if (durationLinksError) setDurationLinksError(null);
    setProductForm((prev) => ({
      ...prev,
      payment_links_by_duration: prev.payment_links_by_duration.map((row) =>
        row.id === rowId ? { ...row, [field]: value } : row,
      ),
    }));
  };

  const handleRemoveDurationLinkRow = (rowId: string) => {
    if (durationLinksError) setDurationLinksError(null);
    setProductForm((prev) => ({
      ...prev,
      payment_links_by_duration: prev.payment_links_by_duration.filter((row) => row.id !== rowId),
    }));
  };

  const handleProductSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (savingProduct) return;
    const title = productForm.title.trim();
    if (!title) return;

    const rawKey = productForm.key.trim().toLowerCase();
    const key = rawKey || generateProductKey();
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(key)) {
      toast("מזהה המוצר חייב להכיל אותיות אנגליות קטנות, ספרות, מקף או קו תחתון בלבד", "error");
      return;
    }

    const paymentLinksByDuration: Record<string, string> = {};
    for (const row of productForm.payment_links_by_duration) {
      const rawDur = row.duration.trim();
      const rawUrl = row.url.trim();
      if (!rawDur && !rawUrl) continue;
      if (!/^\d+$/.test(rawDur)) {
        const msg = `יש להזין משך תקין במספר דקות (${PAYMENT_LINK_DURATION_MIN}–${PAYMENT_LINK_DURATION_MAX})`;
        setDurationLinksError(msg);
        document.getElementById(`${row.id}-dur`)?.focus();
        return;
      }
      const mins = Number.parseInt(rawDur, 10);
      if (mins < PAYMENT_LINK_DURATION_MIN || mins > PAYMENT_LINK_DURATION_MAX) {
        const msg = `משך השיעור חייב להיות בין ${PAYMENT_LINK_DURATION_MIN} ל-${PAYMENT_LINK_DURATION_MAX} דקות`;
        setDurationLinksError(msg);
        document.getElementById(`${row.id}-dur`)?.focus();
        return;
      }
      if (!rawUrl) {
        const msg = `יש להזין קישור תשלום למשך ${mins} דקות (או למחוק את השורה)`;
        setDurationLinksError(msg);
        document.getElementById(`${row.id}-url`)?.focus();
        return;
      }
      if (!/^https?:\/\/\S+$/i.test(rawUrl)) {
        const msg = `קישור התשלום למשך ${mins} דקות חייב להתחיל ב-https:// או http://`;
        setDurationLinksError(msg);
        document.getElementById(`${row.id}-url`)?.focus();
        return;
      }
      const durKey = String(mins);
      if (durKey in paymentLinksByDuration) {
        const msg = `קיים יותר מקישור תשלום אחד למשך ${mins} דקות`;
        setDurationLinksError(msg);
        document.getElementById(`${row.id}-dur`)?.focus();
        return;
      }
      paymentLinksByDuration[durKey] = rawUrl;
    }
    setDurationLinksError(null);

    const existing = products.find((p) => p.key === key);
    const videos = productForm.videos
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

    const parsedDur = Number.parseInt(productForm.default_duration_minutes.trim(), 10);
    const parsedPrice = Number(productForm.default_price_ils.trim());
    const payload = {
      title,
      kind: productForm.kind,
      default_duration_minutes:
        productForm.default_duration_minutes.trim() &&
        Number.isInteger(parsedDur) &&
        parsedDur >= 15 &&
        parsedDur <= 720
          ? parsedDur
          : null,
      default_price_ils:
        productForm.default_price_ils.trim() && Number.isFinite(parsedPrice) && parsedPrice >= 0
          ? parsedPrice
          : null,
      payment_link: productForm.payment_link.trim(),
      payment_links_by_duration: paymentLinksByDuration,
      summary: productForm.summary.trim(),
      videos,
      pdf: productForm.pdf.trim(),
      email_subject: productForm.email_subject.trim() || `${title} – פרטים והצעה`,
      email_body: productForm.email_body,
      sort_order: existing ? existing.sort_order : products.length,
    };

    setSavingProduct(true);
    try {
      const saved = await api<ProductConfig>(
        "PUT",
        `/api/settings/products/${encodeURIComponent(key)}`,
        payload,
      );
      const nextProducts =
        creatingNewProd || !existing
          ? [...products, saved]
          : products.map((p) => (p.key === saved.key ? saved : p));
      setProducts(nextProducts);
      syncProductSelection(nextProducts, saved.key);
      toast(`המוצר "${saved.title}" נשמר`, "success");
      await onChanged();
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setSavingProduct(false);
    }
  };

  const handleDeleteProduct = async () => {
    if (!selectedProdKey || creatingNewProd || deletingProduct) return;
    const prod = products.find((p) => p.key === selectedProdKey);
    const prodTitle = prod?.title ?? selectedProdKey;
    const usedCount = productUsageCounts[selectedProdKey] ?? 0;
    const details =
      usedCount > 0
        ? `מוצר זה מסומן כרגע אצל ${usedCount} לקוחות.`
        : "לא נמצאו לקוחות שמסומן אצלם מוצר זה.";
    const ok = await confirm({
      title: `מחיקת מוצר – ${prodTitle}`,
      message: `למחוק את המוצר "${prodTitle}"?`,
      details,
      confirmLabel: "מחק מוצר",
      tone: "danger",
    });
    if (!ok) return;
    setDeletingProduct(true);
    try {
      await api("DELETE", `/api/settings/products/${encodeURIComponent(selectedProdKey)}`);
      const nextProducts = products.filter((p) => p.key !== selectedProdKey);
      setProducts(nextProducts);
      syncProductSelection(nextProducts);
      toast("המוצר נמחק", "success");
      await onChanged();
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setDeletingProduct(false);
    }
  };

  const canDeleteStatus = statuses.length > 1;
  const canDeleteProduct = !creatingNewProd && selectedProdKey !== "" && selectedProdKey !== "general";

  const sampleProduct = products.find((p) => p.key !== "general") ?? products[0] ?? null;
  const generalSampleLinksList = (sampleProduct?.videos ?? [])
    .filter(Boolean)
    .map((v) => `סרטון: ${v}`);
  if (sampleProduct?.pdf) {
    generalSampleLinksList.push(`קובץ PDF: ${sampleProduct.pdf}`);
  }
  const generalSampleVars: Record<string, string> = {
    first_name: "דנה",
    full_name: "דנה כהן",
    product_title: sampleProduct?.title || "מופע שירה בציבור",
    summary: sampleProduct?.summary || "ערב שירה משותפת בליווי חי ואווירה חמה.",
    links:
      generalSampleLinksList.length > 0
        ? generalSampleLinksList.join("\n")
        : "סרטון: https://youtube.com/watch?v=demo",
    business_name: general.business_name.trim() || "שם העסק שלך",
    sender_name: general.sender_name.trim() || "שם השולח",
  };
  const whatsappPreviewText = renderSampleTemplate(general.whatsapp_template, generalSampleVars);
  const followupPreviewSubject = renderSampleTemplate(general.followup_subject, generalSampleVars);
  const followupPreviewBody = renderSampleTemplate(general.followup_body, generalSampleVars);

  const prodVideoLines = productForm.videos
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((v) => `סרטון: ${v}`);
  if (productForm.pdf.trim()) {
    prodVideoLines.push(`קובץ PDF: ${productForm.pdf.trim()}`);
  }
  const productSampleVars: Record<string, string> = {
    first_name: "דנה",
    full_name: "דנה כהן",
    product_title: productForm.title.trim() || "שם המוצר",
    summary: productForm.summary.trim() || "תקציר המוצר יופיע כאן",
    links:
      prodVideoLines.length > 0
        ? prodVideoLines.join("\n")
        : "סרטון: https://youtube.com/watch?v=demo",
    business_name: general.business_name.trim() || "שם העסק שלך",
    sender_name: general.sender_name.trim() || "שם השולח",
  };
  const productEmailPreviewSubject = renderSampleTemplate(
    productForm.email_subject || `${productSampleVars.product_title} – פרטים והצעה`,
    productSampleVars,
  );
  const productEmailPreviewBody = renderSampleTemplate(productForm.email_body, productSampleVars);

  const renderFieldVarBar = (target: TemplateFieldKey, label: string, maxPrimary = 4) => {
    const primaryVars = TEMPLATE_VARIABLES.slice(0, maxPrimary);
    const extraVars = TEMPLATE_VARIABLES.slice(maxPrimary);
    return (
      <div className="field-var-bar" role="group" aria-label={label}>
        <span className="field-var-label">הוסף שדה:</span>
        {primaryVars.map((v) => (
          <button
            key={v.token}
            type="button"
            className="chip-btn var-chip"
            title={`הוסף ${v.token}`}
            onClick={() => insertTokenIntoTemplate(v.token, target)}
          >
            + {v.label}
          </button>
        ))}
        {extraVars.length > 0 && (
          <details className="var-more-details">
            <summary className="chip-btn var-chip">עוד…</summary>
            <div className="var-more-list">
              {extraVars.map((v) => (
                <button
                  key={v.token}
                  type="button"
                  className="chip-btn var-chip"
                  title={`הוסף ${v.token}`}
                  onClick={() => insertTokenIntoTemplate(v.token, target)}
                >
                  + {v.label}
                </button>
              ))}
            </div>
          </details>
        )}
      </div>
    );
  };

  return (
    <ModalDialog id="settingsDlg" className="wide" open={open} onClose={() => void requestClose()} labelledBy={titleId}>
      <div className="dlg-form">
        <div className="dlg-head settings-dlg-head">
          <div className="settings-head">
            <h2 id={titleId}>
              <span className="icon-slot">
                <Icon name="settings" size={20} />
              </span>
              <span>הגדרות עסק, סטטוסים ומופעים</span>
            </h2>
            <div className="seg" role="tablist" aria-label="קטגוריות הגדרות">
              {TABS.map((tab, idx) => {
                const selected = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    ref={(el) => {
                      tabRefs.current[tab.id] = el;
                    }}
                    id={`${baseId}-tab-${tab.id}`}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    tabIndex={selected ? 0 : -1}
                    className={selected ? "on" : undefined}
                    onClick={() => void switchTab(tab.id)}
                    onKeyDown={(e) => handleTabKeyDown(e, idx)}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>
          <button
            type="button"
            className="icon-close"
            aria-label="סגור הגדרות"
            onClick={() => void requestClose()}
          >
            <Icon name="x" size={18} />
          </button>
        </div>

        <div className="dlg-scroll">
          {loadingSettings ? (
            <div className="settings-skeleton" aria-busy="true" aria-label="טוען הגדרות">
              <div className="skeleton-block sk-line-lg" />
              <div className="skeleton-block sk-line-md" />
              <div className="skeleton-block sk-box-lg" />
            </div>
          ) : (
            <>
              {activeTab === "general" && (
                <div
                  id="settingsGeneral"
                  role="tabpanel"
                  aria-labelledby={`${baseId}-tab-general`}
                >
                  <form id="generalForm" onSubmit={(e) => void handleGeneralSubmit(e)}>
                    <div className="grid">
                      <label>
                        <span>שם העסק</span>
                        <input
                          name="business_name"
                          required
                          value={general.business_name}
                          onChange={(e) =>
                            setGeneral((prev) => ({ ...prev, business_name: e.target.value }))
                          }
                        />
                      </label>

                      <label>
                        <span>שם השולח</span>
                        <input
                          name="sender_name"
                          required
                          value={general.sender_name}
                          onChange={(e) =>
                            setGeneral((prev) => ({ ...prev, sender_name: e.target.value }))
                          }
                        />
                      </label>

                      <label>
                        <span>מייל מעקב אוטומטי אחרי (ימים)</span>
                        <input
                          name="followup_days"
                          type="number"
                          min={1}
                          max={365}
                          required
                          value={followupDaysText}
                          onChange={(e) => setFollowupDaysText(e.target.value)}
                        />
                        <small className="field-hint">
                          מספר הימים אחרי שליחת מייל הצעה שבהם המערכת שולחת מייל מעקב אוטומטי.
                        </small>
                      </label>

                      {/* 3-State Theme Selector per Modern Web Guidance */}
                      <div className="field-group">
                        <span className="field-label-text">מראה המערכת (בהיר / כהה)</span>
                        <div className="theme-seg" role="group" aria-label="בחירת ערכת צבעים">
                          <button
                            type="button"
                            className={themePref === "system" ? "theme-btn active" : "theme-btn"}
                            aria-pressed={themePref === "system"}
                            onClick={() => handleThemeChange("system")}
                          >
                            <Icon name="monitor" size={14} />
                            <span>
                              מערכת ({systemScheme === "dark" ? "כהה" : "בהיר"})
                            </span>
                          </button>
                          <button
                            type="button"
                            className={themePref === "light" ? "theme-btn active" : "theme-btn"}
                            aria-pressed={themePref === "light"}
                            onClick={() => handleThemeChange("light")}
                          >
                            <Icon name="sun" size={14} />
                            <span>בהיר</span>
                          </button>
                          <button
                            type="button"
                            className={themePref === "dark" ? "theme-btn active" : "theme-btn"}
                            aria-pressed={themePref === "dark"}
                            onClick={() => handleThemeChange("dark")}
                          >
                            <Icon name="moon" size={14} />
                            <span>כהה</span>
                          </button>
                        </div>
                      </div>

                      <div className="wide field-group">
                        <label>
                          <span>תבנית הודעת וואטסאפ</span>
                        </label>
                        {renderFieldVarBar("whatsapp_template", "הוספת שדות לתבנית וואטסאפ")}
                        <textarea
                          ref={whatsappTextareaRef}
                          name="whatsapp_template"
                          aria-label="תבנית הודעת וואטסאפ"
                          dir="rtl"
                          rows={5}
                          required
                          className="template-textarea"
                          value={general.whatsapp_template}
                          onFocus={() => {
                            activeTemplateTargetRef.current = "whatsapp_template";
                          }}
                          onChange={(e) =>
                            setGeneral((prev) => ({ ...prev, whatsapp_template: e.target.value }))
                          }
                        />
                        <div className="template-preview-box" aria-label="תצוגה מקדימה להודעת וואטסאפ">
                          <div className="template-preview-head">תצוגה מקדימה לדוגמה (דנה כהן)</div>
                          <div className="template-preview-body">{whatsappPreviewText}</div>
                        </div>
                      </div>

                      <div className="wide field-group">
                        <label>
                          <span>נושא מייל מעקב</span>
                        </label>
                        {renderFieldVarBar("followup_subject", "הוספת שדות לנושא מייל מעקב", 3)}
                        <input
                          ref={followupSubjectRef}
                          name="followup_subject"
                          aria-label="נושא מייל מעקב"
                          dir="rtl"
                          required
                          value={general.followup_subject}
                          onFocus={() => {
                            activeTemplateTargetRef.current = "followup_subject";
                          }}
                          onChange={(e) =>
                            setGeneral((prev) => ({ ...prev, followup_subject: e.target.value }))
                          }
                        />
                      </div>

                      <div className="wide field-group">
                        <label>
                          <span>תוכן מייל מעקב</span>
                        </label>
                        {renderFieldVarBar("followup_body", "הוספת שדות לתוכן מייל מעקב")}
                        <textarea
                          ref={followupTextareaRef}
                          name="followup_body"
                          aria-label="תוכן מייל מעקב"
                          dir="rtl"
                          rows={5}
                          required
                          className="template-textarea"
                          value={general.followup_body}
                          onFocus={() => {
                            activeTemplateTargetRef.current = "followup_body";
                          }}
                          onChange={(e) =>
                            setGeneral((prev) => ({ ...prev, followup_body: e.target.value }))
                          }
                        />
                        <div className="template-preview-box" aria-label="תצוגה מקדימה למייל מעקב">
                          <div className="template-preview-head">תצוגה מקדימה למייל מעקב (דנה כהן)</div>
                          {followupPreviewSubject && (
                            <div className="template-preview-subject">
                              <strong>נושא:</strong> {followupPreviewSubject}
                            </div>
                          )}
                          <div className="template-preview-body">{followupPreviewBody}</div>
                        </div>
                      </div>

                      <div className="wide field-group">
                        <label htmlFor="paymentLinkTpl">
                          <span>תבנית וואטסאפ לשליחת קישור תשלום</span>
                        </label>
                        <textarea
                          id="paymentLinkTpl"
                          name="payment_link_whatsapp_template"
                          dir="rtl"
                          rows={4}
                          className="template-textarea"
                          value={general.payment_link_whatsapp_template ?? ""}
                          onChange={(e) =>
                            setGeneral((prev) => ({
                              ...prev,
                              payment_link_whatsapp_template: e.target.value,
                            }))
                          }
                        />
                        <small className="field-hint">
                          משתנים זמינים: <code>{"{first_name}"}</code>, <code>{"{event_title}"}</code>,{" "}
                          <code>{"{event_date}"}</code>, <code>{"{event_time_part}"}</code>,{" "}
                          <code>{"{price_part}"}</code>, <code>{"{payment_link_part}"}</code>
                        </small>
                      </div>

                      <div className="wide field-group">
                        <label htmlFor="paymentRemBeforeTpl">
                          <span>תבנית תזכורת תשלום – יום לפני השיעור / ההופעה</span>
                        </label>
                        <textarea
                          id="paymentRemBeforeTpl"
                          name="payment_reminder_before_template"
                          dir="rtl"
                          rows={3}
                          className="template-textarea"
                          value={general.payment_reminder_before_template ?? ""}
                          onChange={(e) =>
                            setGeneral((prev) => ({
                              ...prev,
                              payment_reminder_before_template: e.target.value,
                            }))
                          }
                        />
                      </div>

                      <div className="wide field-group">
                        <label htmlFor="paymentRemAfterTpl">
                          <span>תבנית תזכורת תשלום – יום אחרי השיעור / ההופעה</span>
                        </label>
                        <textarea
                          id="paymentRemAfterTpl"
                          name="payment_reminder_after_template"
                          dir="rtl"
                          rows={3}
                          className="template-textarea"
                          value={general.payment_reminder_after_template ?? ""}
                          onChange={(e) =>
                            setGeneral((prev) => ({
                              ...prev,
                              payment_reminder_after_template: e.target.value,
                            }))
                          }
                        />
                      </div>
                    </div>
                  </form>

                  <hr className="sep" />

                  <form
                    id="testEmailForm"
                    className="smtp-box"
                    onSubmit={(e) => void handleTestEmailSubmit(e)}
                  >
                    <div className="smtp-info">
                      <div className="smtp-title-row">
                        <strong>מצב שליחת מיילים ומעקבים אוטומטיים</strong>
                        <span
                          id="settingsMailMode"
                          className={emailMode === "real" ? "pill real" : "pill"}
                        >
                          {emailMode === "real"
                            ? "מייל: פעיל"
                            : "מצב תרגול (מייל לא נשלח בפועל)"}
                        </span>
                      </div>
                      <small>
                        חיבור תיבת המייל העסקית מנוהל בצורה מאובטחת בשרת על ידי מנהל המערכת.
                      </small>
                    </div>
                    <div className="urlrow">
                      <input
                        id="testEmailTo"
                        type="email"
                        dir="ltr"
                        aria-label="כתובת מייל לבדיקה"
                        placeholder="you@example.com"
                        value={testEmailTo}
                        onChange={(e) => setTestEmailTo(e.target.value)}
                      />
                      <button type="submit" className="ghost" disabled={sendingTestEmail}>
                        {sendingTestEmail ? "שולח…" : "שלח מייל בדיקה"}
                      </button>
                    </div>
                    {onRunFollowups && (
                      <div className="followup-runner-row">
                        <small className="muted">
                          המערכת בודקת ושולחת מיילי מעקב אוטומטית כל דקה. אפשר להריץ בדיקה יזומה עכשיו:
                        </small>
                        <button
                          id="runNow"
                          type="button"
                          className="ghost compact-btn"
                          disabled={runningFollowups}
                          onClick={onRunFollowups}
                        >
                          <Icon name="timer" size={14} />
                          <span>{runningFollowups ? "בודק…" : "בדוק מיילי מעקב עכשיו"}</span>
                        </button>
                      </div>
                    )}
                  </form>
                </div>
              )}

              {activeTab === "statuses" && (
                <div
                  id="settingsStatuses"
                  role="tabpanel"
                  aria-labelledby={`${baseId}-tab-statuses`}
                >
                  <p className="hint settings-hint-top">
                    הוסיפי, שני שם או מחקי סטטוסים שיופיעו בכרטיס הלקוח ובסינון הרשימה.
                  </p>

                  <form
                    id="addStatusForm"
                    className="urlrow status-add-row"
                    onSubmit={(e) => void handleAddStatus(e)}
                  >
                    <input
                      id="newStatusLabel"
                      type="text"
                      aria-label="שם סטטוס חדש"
                      placeholder="שם סטטוס חדש (למשל: נשלחה הצעה)"
                      required
                      value={newStatusLabel}
                      onChange={(e) => setNewStatusLabel(e.target.value)}
                    />
                    <button type="submit" className="primary" disabled={addingStatus}>
                      <span className="icon-slot">
                        <Icon name="plus" size={15} />
                      </span>
                      <span>{addingStatus ? "מוסיף…" : "הוסף סטטוס"}</span>
                    </button>
                  </form>

                  <div id="statusList" className="status-list">
                    {statuses.map((s) => {
                      const draft = statusDrafts[s.key] ?? s.label;
                      const isChanged = draft.trim() !== s.label && draft.trim() !== "";
                      const isSavingThis = savingStatusKey === s.key;
                      return (
                        <div key={s.key} className="status-row">
                          <input
                            type="text"
                            className="status-label-input"
                            aria-label={`שם סטטוס: ${s.label}`}
                            value={draft}
                            onChange={(e) =>
                              setStatusDrafts((prev) => ({ ...prev, [s.key]: e.target.value }))
                            }
                          />
                          <div className="status-row-actions">
                            <button
                              type="button"
                              className={isChanged ? "primary compact-btn" : "ghost compact-btn"}
                              disabled={!isChanged || isSavingThis}
                              onClick={() => void handleSaveStatus(s)}
                            >
                              {isSavingThis ? "שומר…" : "שמור"}
                            </button>
                            <button
                              type="button"
                              className="icon-trash-btn"
                              disabled={!canDeleteStatus}
                              aria-label={`מחק סטטוס ${s.label}`}
                              title={canDeleteStatus ? "מחק סטטוס" : "חייב להישאר לפחות סטטוס אחד"}
                              onClick={() => void handleDeleteStatus(s)}
                            >
                              <Icon name="trash" size={15} />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {activeTab === "products" && (
                <div
                  id="settingsProducts"
                  role="tabpanel"
                  aria-labelledby={`${baseId}-tab-products`}
                >
                  <div className="prod-bar">
                    <select
                      id="prodSelect"
                      aria-label="בחר מופע לעריכה"
                      value={selectedProdKey}
                      onChange={(e) => void handleSelectProduct(e.target.value)}
                    >
                      {products.map((p) => (
                        <option key={p.key} value={p.key}>
                          {p.title}
                        </option>
                      ))}
                    </select>
                    <button type="button" id="newProdBtn" className="ghost" onClick={() => void handleNewProduct()}>
                      <span className="icon-slot">
                        <Icon name="plus" size={15} />
                      </span>
                      <span>מופע חדש</span>
                    </button>
                  </div>

                  <form id="productForm" onSubmit={(e) => void handleProductSubmit(e)}>
                    <div className="grid">
                      <label className="wide">
                        <span>שם המופע / הסדנה / השיעור לתצוגה</span>
                        <input
                          ref={productTitleRef}
                          name="title"
                          required
                          placeholder="למשל: שיעור פיתוח קול 45 דק׳ / סדנת קצב"
                          value={productForm.title}
                          onChange={(e) =>
                            setProductForm((prev) => ({ ...prev, title: e.target.value }))
                          }
                        />
                      </label>

                      <label>
                        <span>סוג השירות</span>
                        <select
                          name="kind"
                          value={productForm.kind}
                          onChange={(e) =>
                            setProductForm((prev) => ({
                              ...prev,
                              kind: e.target.value === "lesson" ? "lesson" : "performance",
                            }))
                          }
                        >
                          <option value="performance">הופעה / סדנה</option>
                          <option value="lesson">שיעור פיתוח קול</option>
                        </select>
                      </label>

                      <label>
                        <span>מחיר ברירת מחדל (₪)</span>
                        <input
                          name="default_price_ils"
                          type="number"
                          min={0}
                          step="1"
                          dir="ltr"
                          inputMode="numeric"
                          placeholder="אופציונלי"
                          value={productForm.default_price_ils}
                          onChange={(e) =>
                            setProductForm((prev) => ({
                              ...prev,
                              default_price_ils: e.target.value,
                            }))
                          }
                        />
                      </label>

                      <label>
                        <span>משך ברירת מחדל (דקות)</span>
                        <input
                          name="default_duration_minutes"
                          type="number"
                          min={15}
                          max={720}
                          step="5"
                          dir="ltr"
                          inputMode="numeric"
                          placeholder={productForm.kind === "lesson" ? "45" : "60"}
                          value={productForm.default_duration_minutes}
                          onChange={(e) =>
                            setProductForm((prev) => ({
                              ...prev,
                              default_duration_minutes: e.target.value,
                            }))
                          }
                        />
                      </label>

                      <label className="wide">
                        <span>
                          {productForm.kind === "lesson"
                            ? "קישור תשלום Sumit ברירת מחדל (יישלח אם אין קישור ייעודי למשך השיעור)"
                            : "קישור תשלום Sumit (יישלח בהודעת וואטסאפ ללקוח/תלמיד)"}
                        </span>
                        <input
                          name="payment_link"
                          type="url"
                          dir="ltr"
                          autoCorrect="off"
                          autoCapitalize="none"
                          spellCheck={false}
                          placeholder="https://app.sumit.co.il/..."
                          value={productForm.payment_link}
                          onChange={(e) =>
                            setProductForm((prev) => ({
                              ...prev,
                              payment_link: e.target.value,
                            }))
                          }
                        />
                      </label>

                      <fieldset
                        className="wide duration-links-fieldset"
                        aria-describedby={
                          durationLinksError
                            ? `${durationLinksHintId} ${durationLinksErrorId}`
                            : durationLinksHintId
                        }
                      >
                        <legend>קישורי תשלום לפי משך (אופציונלי)</legend>
                        <p id={durationLinksHintId} className="field-hint duration-links-hint">
                          כאשר משך השיעור או האירוע תואם לאחת השורות (למשל 45 או 60 דקות), הקישור שלה יישלח אוטומטית במקום קישור ברירת המחדל.
                        </p>

                        {productForm.payment_links_by_duration.length > 0 && (
                          <div className="duration-links-list">
                            {productForm.payment_links_by_duration.map((row) => (
                              <div key={row.id} className="duration-link-row">
                                <div className="duration-link-dur-field">
                                  <label htmlFor={`${row.id}-dur`}>משך (דק׳)</label>
                                  <input
                                    id={`${row.id}-dur`}
                                    name={`payment_link_duration_${row.id}`}
                                    type="number"
                                    min={PAYMENT_LINK_DURATION_MIN}
                                    max={PAYMENT_LINK_DURATION_MAX}
                                    step="5"
                                    dir="ltr"
                                    inputMode="numeric"
                                    placeholder="45"
                                    value={row.duration}
                                    onChange={(e) =>
                                      handleUpdateDurationLinkRow(row.id, "duration", e.target.value)
                                    }
                                  />
                                </div>
                                <div className="duration-link-url-field">
                                  <label htmlFor={`${row.id}-url`}>קישור תשלום Sumit</label>
                                  <input
                                    id={`${row.id}-url`}
                                    name={`payment_link_url_${row.id}`}
                                    type="url"
                                    dir="ltr"
                                    autoCorrect="off"
                                    autoCapitalize="none"
                                    spellCheck={false}
                                    placeholder="https://app.sumit.co.il/..."
                                    value={row.url}
                                    onChange={(e) =>
                                      handleUpdateDurationLinkRow(row.id, "url", e.target.value)
                                    }
                                  />
                                </div>
                                <button
                                  type="button"
                                  className="ghost danger duration-link-remove-btn"
                                  aria-label={
                                    row.duration.trim()
                                      ? `הסר קישור למשך ${row.duration.trim()} דקות`
                                      : "הסר שורת קישור תשלום"
                                  }
                                  onClick={() => handleRemoveDurationLinkRow(row.id)}
                                >
                                  <Icon name="trash" size={15} />
                                </button>
                              </div>
                            ))}
                          </div>
                        )}

                        {durationLinksError && (
                          <p id={durationLinksErrorId} className="field-error" role="alert">
                            {durationLinksError}
                          </p>
                        )}

                        <div className="duration-links-actions">
                          {productForm.kind === "lesson" &&
                            !productForm.payment_links_by_duration.some(
                              (r) => r.duration.trim() === "45",
                            ) && (
                              <button
                                type="button"
                                className="ghost small"
                                onClick={() => handleAddDurationLinkRow("45")}
                              >
                                <span className="icon-slot">
                                  <Icon name="plus" size={14} />
                                </span>
                                <span>הוסף 45 דק׳</span>
                              </button>
                            )}
                          {productForm.kind === "lesson" &&
                            !productForm.payment_links_by_duration.some(
                              (r) => r.duration.trim() === "60",
                            ) && (
                              <button
                                type="button"
                                className="ghost small"
                                onClick={() => handleAddDurationLinkRow("60")}
                              >
                                <span className="icon-slot">
                                  <Icon name="plus" size={14} />
                                </span>
                                <span>הוסף 60 דק׳</span>
                              </button>
                            )}
                          <button
                            type="button"
                            className="ghost small"
                            onClick={() => handleAddDurationLinkRow("")}
                          >
                            <span className="icon-slot">
                              <Icon name="plus" size={14} />
                            </span>
                            <span>
                              {productForm.kind === "lesson" ? "הוסף משך אחר" : "הוסף קישור לפי משך"}
                            </span>
                          </button>
                        </div>
                      </fieldset>

                      <label className="wide">
                        <span>תקציר קצר</span>
                        <textarea
                          name="summary"
                          rows={2}
                          value={productForm.summary}
                          onChange={(e) =>
                            setProductForm((prev) => ({ ...prev, summary: e.target.value }))
                          }
                        />
                      </label>

                      <label className="wide">
                        <span>קישורי סרטונים (YouTube / Drive – קישור אחד בכל שורה)</span>
                        <textarea
                          name="videos"
                          dir="ltr"
                          rows={3}
                          placeholder="https://youtube.com/..."
                          value={productForm.videos}
                          onChange={(e) =>
                            setProductForm((prev) => ({ ...prev, videos: e.target.value }))
                          }
                        />
                      </label>

                      <label className="wide">
                        <span>קישור לקובץ PDF</span>
                        <input
                          name="pdf"
                          type="url"
                          dir="ltr"
                          placeholder="https://drive.google.com/..."
                          value={productForm.pdf}
                          onChange={(e) =>
                            setProductForm((prev) => ({ ...prev, pdf: e.target.value }))
                          }
                        />
                      </label>

                      <label className="wide">
                        <span>נושא מייל הצעה</span>
                        <input
                          name="email_subject"
                          required
                          placeholder="למשל: מופע שירה בציבור – פרטים והצעה"
                          value={productForm.email_subject}
                          onChange={(e) =>
                            setProductForm((prev) => ({ ...prev, email_subject: e.target.value }))
                          }
                        />
                      </label>

                      <div className="wide field-group">
                        <label>
                          <span>תוכן מייל הצעה</span>
                        </label>
                        {renderFieldVarBar("product_email_body", "הוספת שדות למייל הצעה")}
                        <textarea
                          ref={productBodyTextareaRef}
                          name="email_body"
                          aria-label="תוכן מייל הצעה"
                          dir="rtl"
                          rows={6}
                          required
                          className="template-textarea"
                          value={productForm.email_body}
                          onFocus={() => {
                            activeTemplateTargetRef.current = "product_email_body";
                          }}
                          onChange={(e) =>
                            setProductForm((prev) => ({ ...prev, email_body: e.target.value }))
                          }
                        />
                        <div className="template-preview-box" aria-label="תצוגה מקדימה למייל הצעה">
                          <div className="template-preview-head">תצוגה מקדימה למייל הצעה (דנה כהן)</div>
                          {productEmailPreviewSubject && (
                            <div className="template-preview-subject">
                              <strong>נושא:</strong> {productEmailPreviewSubject}
                            </div>
                          )}
                          <div className="template-preview-body">{productEmailPreviewBody}</div>
                        </div>
                      </div>

                      <details className="wide form-extra-details">
                        <summary>הגדרה מתקדמת (מזהה מופע במערכת)</summary>
                        <div className="grid form-extra-grid">
                          <label className="wide">
                            <span>
                              מזהה באנגלית (אופציונלי – ייווצר אוטומטית אם יישאר ריק, למשל{" "}
                              <bdi dir="ltr">
                                <code>workshop_kids</code>
                              </bdi>
                              )
                            </span>
                            <input
                              name="key"
                              dir="ltr"
                              pattern="[a-z0-9][a-z0-9_-]{0,63}"
                              readOnly={!creatingNewProd}
                              placeholder="ייווצר אוטומטית"
                              value={productForm.key}
                              onChange={(e) =>
                                setProductForm((prev) => ({ ...prev, key: e.target.value }))
                              }
                            />
                          </label>
                        </div>
                      </details>
                    </div>
                  </form>
                </div>
              )}
            </>
          )}
        </div>

        {/* Sticky Footer with Primary Save Always Visible */}
        <div className="dlg-actions settings-footer">
          {activeTab === "products" && !loadingSettings && (
            <button
              type="button"
              id="delProdBtn"
              className="danger-subtle"
              disabled={!canDeleteProduct || deletingProduct || savingProduct}
              onClick={() => void handleDeleteProduct()}
            >
              <Icon name="trash" size={14} />
              <span>{deletingProduct ? "מוחק…" : "מחק מופע"}</span>
            </button>
          )}
          <div className="spacer" />
          <button type="button" id="settingsClose" className="ghost" onClick={() => void requestClose()}>
            סגור
          </button>
          {activeTab === "general" && !loadingSettings && (
            <button
              type="submit"
              form="generalForm"
              className="primary"
              disabled={savingGeneral || !isGeneralDirty}
            >
              {savingGeneral ? "שומר…" : "שמור הגדרות כלליות"}
            </button>
          )}
          {activeTab === "products" && !loadingSettings && (
            <button
              type="submit"
              form="productForm"
              className="primary"
              disabled={savingProduct || (!isProductDirty && !creatingNewProd)}
            >
              {savingProduct ? "שומר…" : "שמור מופע"}
            </button>
          )}
        </div>
      </div>
    </ModalDialog>
  );
}
