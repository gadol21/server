import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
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
  WhatsappMode,
} from "../../shared/types.js";
import {
  DEFAULT_WHATSAPP_FRIDAY_CUTOFF,
  DEFAULT_WHATSAPP_SEND_END,
  DEFAULT_WHATSAPP_SEND_START,
  normalizeWhatsappTemplateVars,
  WHATSAPP_TEMPLATE_VAR_KEYS,
} from "../../shared/whatsappTemplates.js";
import { api, getErrorMessage } from "../api.js";
import {
  applyThemePreference,
  detectSystemScheme,
  readThemePreference,
  type ThemePreference,
} from "../theme.js";
import type { SettingsSection } from "../urlState.js";
import { useConfirm } from "./ConfirmDialog.js";
import { Icon } from "./Icon.js";
import {
  isProductFormEqual,
  makeDurationRowId,
  productToForm,
  SettingsProductsSection,
  type DurationPaymentLinkRow,
  type ProductFormState,
  type ProductSubTab,
} from "./SettingsProductsSection.js";
import { SettingsTemplatesSection } from "./SettingsTemplatesSection.js";
import { SettingsWhatsappSection } from "./SettingsWhatsappSection.js";
import { useToast } from "./Toast.js";

export type { SettingsSection };

export interface SettingsViewProps {
  activeSection: SettingsSection;
  returnLabel: string;
  statusUsageCounts?: Record<string, number>;
  productUsageCounts?: Record<string, number>;
  runningFollowups?: boolean;
  onSelectSection: (section: SettingsSection) => void;
  onRunFollowups?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  onBack: () => void;
  onChanged: () => Promise<void>;
}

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

function generateProductKey(): string {
  const randomPart = Math.random().toString(36).slice(2, 10).replace(/[^a-z0-9]/g, "0");
  return `prod_${randomPart || "item"}`;
}

export function SettingsView({
  activeSection,
  returnLabel,
  statusUsageCounts = {},
  productUsageCounts = {},
  runningFollowups = false,
  onSelectSection,
  onRunFollowups,
  onDirtyChange,
  onBack,
  onChanged,
}: SettingsViewProps) {
  const baseId = useId();
  const toast = useToast();
  const confirm = useConfirm();
  const productTitleRef = useRef<HTMLInputElement>(null);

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

  const [loadingSettings, setLoadingSettings] = useState(true);
  const [general, setGeneral] = useState<BusinessSettings>(EMPTY_SETTINGS);
  const [generalBaseline, setGeneralBaseline] = useState<BusinessSettings>(EMPTY_SETTINGS);
  const [followupDaysText, setFollowupDaysText] = useState("4");
  const [followupDaysBaselineText, setFollowupDaysBaselineText] = useState("4");
  const [emailMode, setEmailMode] = useState<EmailMode>("simulated");
  const [whatsappMode, setWhatsappMode] = useState<WhatsappMode>("simulated");
  const [whatsappFrom, setWhatsappFrom] = useState("");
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
  const [productSubTab, setProductSubTab] = useState<ProductSubTab>("details");

  const [savingGeneral, setSavingGeneral] = useState(false);
  const [sendingTestEmail, setSendingTestEmail] = useState(false);
  const [addingStatus, setAddingStatus] = useState(false);
  const [savingStatusKey, setSavingStatusKey] = useState<string | null>(null);
  const [savingProduct, setSavingProduct] = useState(false);
  const [deletingProduct, setDeletingProduct] = useState(false);
  const [durationLinksError, setDurationLinksError] = useState<string | null>(null);

  const syncProductSelection = useCallback((list: ProductConfig[], preferredKey?: string) => {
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
  }, []);

  const refreshWhatsappSettingsFromServer = useCallback(async () => {
    try {
      const data = await api<SettingsResponse>("GET", "/api/settings");
      setGeneral(data.settings);
      setGeneralBaseline(data.settings);
      setWhatsappMode(data.whatsapp_mode ?? "simulated");
      setWhatsappFrom(data.whatsapp_from ?? "");
    } catch {
      // Non-fatal refresh error
    }
    await onChanged();
  }, [onChanged]);

  useEffect(() => {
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
        setWhatsappMode(data.whatsapp_mode ?? "simulated");
        setWhatsappFrom(data.whatsapp_from ?? "");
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
  }, [syncProductSelection, toast]);

  const isGeneralProfileDirty = useMemo(
    () =>
      general.business_name !== generalBaseline.business_name ||
      general.sender_name !== generalBaseline.sender_name,
    [general.business_name, general.sender_name, generalBaseline.business_name, generalBaseline.sender_name],
  );

  const isTemplatesDirty = useMemo(
    () =>
      general.whatsapp_template !== generalBaseline.whatsapp_template ||
      general.followup_subject !== generalBaseline.followup_subject ||
      general.followup_body !== generalBaseline.followup_body ||
      (general.payment_link_whatsapp_template ?? "") !==
        (generalBaseline.payment_link_whatsapp_template ?? "") ||
      (general.payment_reminder_before_template ?? "") !==
        (generalBaseline.payment_reminder_before_template ?? "") ||
      (general.payment_reminder_after_template ?? "") !==
        (generalBaseline.payment_reminder_after_template ?? ""),
    [general, generalBaseline],
  );

  const isFollowupDaysDirty = followupDaysText !== followupDaysBaselineText;

  const isWhatsappDirty = useMemo(
    () =>
      Boolean(general.whatsapp_auto_reminders_enabled) !==
        Boolean(generalBaseline.whatsapp_auto_reminders_enabled) ||
      (general.whatsapp_send_start_time ?? DEFAULT_WHATSAPP_SEND_START) !==
        (generalBaseline.whatsapp_send_start_time ?? DEFAULT_WHATSAPP_SEND_START) ||
      (general.whatsapp_send_end_time ?? DEFAULT_WHATSAPP_SEND_END) !==
        (generalBaseline.whatsapp_send_end_time ?? DEFAULT_WHATSAPP_SEND_END) ||
      (general.whatsapp_skip_shabbat !== false) !==
        (generalBaseline.whatsapp_skip_shabbat !== false) ||
      (general.whatsapp_friday_cutoff_time ?? DEFAULT_WHATSAPP_FRIDAY_CUTOFF) !==
        (generalBaseline.whatsapp_friday_cutoff_time ?? DEFAULT_WHATSAPP_FRIDAY_CUTOFF) ||
      (general.whatsapp_template_payment_link_name ?? "") !==
        (generalBaseline.whatsapp_template_payment_link_name ?? "") ||
      (general.whatsapp_template_payment_link_lang ?? "he") !==
        (generalBaseline.whatsapp_template_payment_link_lang ?? "he") ||
      JSON.stringify(normalizeWhatsappTemplateVars(general.whatsapp_template_payment_link_vars)) !==
        JSON.stringify(
          normalizeWhatsappTemplateVars(generalBaseline.whatsapp_template_payment_link_vars),
        ) ||
      (general.whatsapp_template_before_name ?? "") !==
        (generalBaseline.whatsapp_template_before_name ?? "") ||
      (general.whatsapp_template_before_lang ?? "he") !==
        (generalBaseline.whatsapp_template_before_lang ?? "he") ||
      JSON.stringify(normalizeWhatsappTemplateVars(general.whatsapp_template_before_vars)) !==
        JSON.stringify(
          normalizeWhatsappTemplateVars(generalBaseline.whatsapp_template_before_vars),
        ) ||
      (general.whatsapp_template_after_name ?? "") !==
        (generalBaseline.whatsapp_template_after_name ?? "") ||
      (general.whatsapp_template_after_lang ?? "he") !==
        (generalBaseline.whatsapp_template_after_lang ?? "he") ||
      JSON.stringify(normalizeWhatsappTemplateVars(general.whatsapp_template_after_vars)) !==
        JSON.stringify(normalizeWhatsappTemplateVars(generalBaseline.whatsapp_template_after_vars)),
    [general, generalBaseline],
  );

  const isProductDirty = useMemo(
    () => !isProductFormEqual(productForm, productBaseline),
    [productBaseline, productForm],
  );

  const hasAnyDirty =
    isGeneralProfileDirty ||
    isTemplatesDirty ||
    isFollowupDaysDirty ||
    isWhatsappDirty ||
    isProductDirty;

  useEffect(() => {
    onDirtyChange?.(hasAnyDirty);
    return () => onDirtyChange?.(false);
  }, [hasAnyDirty, onDirtyChange]);

  const resetWhatsappFieldsToBaseline = useCallback(() => {
    setGeneral((prev) => ({
      ...prev,
      whatsapp_auto_reminders_enabled: generalBaseline.whatsapp_auto_reminders_enabled,
      whatsapp_auto_reminders_enabled_at: generalBaseline.whatsapp_auto_reminders_enabled_at,
      whatsapp_send_start_time: generalBaseline.whatsapp_send_start_time,
      whatsapp_send_end_time: generalBaseline.whatsapp_send_end_time,
      whatsapp_skip_shabbat: generalBaseline.whatsapp_skip_shabbat,
      whatsapp_friday_cutoff_time: generalBaseline.whatsapp_friday_cutoff_time,
      whatsapp_template_payment_link_name: generalBaseline.whatsapp_template_payment_link_name,
      whatsapp_template_payment_link_lang: generalBaseline.whatsapp_template_payment_link_lang,
      whatsapp_template_payment_link_vars: generalBaseline.whatsapp_template_payment_link_vars,
      whatsapp_template_before_name: generalBaseline.whatsapp_template_before_name,
      whatsapp_template_before_lang: generalBaseline.whatsapp_template_before_lang,
      whatsapp_template_before_vars: generalBaseline.whatsapp_template_before_vars,
      whatsapp_template_after_name: generalBaseline.whatsapp_template_after_name,
      whatsapp_template_after_lang: generalBaseline.whatsapp_template_after_lang,
      whatsapp_template_after_vars: generalBaseline.whatsapp_template_after_vars,
    }));
  }, [generalBaseline]);

  const confirmLeaveDirtySection = useCallback(
    async (currentSection: SettingsSection): Promise<boolean> => {
      const dirty =
        (currentSection === "general" && isGeneralProfileDirty) ||
        (currentSection === "templates" && isTemplatesDirty) ||
        (currentSection === "email" && isFollowupDaysDirty) ||
        (currentSection === "whatsapp" && isWhatsappDirty) ||
        (currentSection === "products" && isProductDirty);
      if (!dirty) return true;

      const ok = await confirm({
        title: "שינויים שלא נשמרו",
        message: "לעבור לאזור אחר בלי לשמור?",
        details: "השינויים שערכת באזור הנוכחי יתאפסו.",
        confirmLabel: "עבור בלי לשמור",
        cancelLabel: "הישאר ושמור",
        tone: "danger",
      });
      if (!ok) return false;

      if (currentSection === "general") {
        setGeneral((prev) => ({
          ...prev,
          business_name: generalBaseline.business_name,
          sender_name: generalBaseline.sender_name,
        }));
      } else if (currentSection === "templates") {
        setGeneral((prev) => ({
          ...prev,
          whatsapp_template: generalBaseline.whatsapp_template,
          followup_subject: generalBaseline.followup_subject,
          followup_body: generalBaseline.followup_body,
          payment_link_whatsapp_template: generalBaseline.payment_link_whatsapp_template,
          payment_reminder_before_template: generalBaseline.payment_reminder_before_template,
          payment_reminder_after_template: generalBaseline.payment_reminder_after_template,
        }));
      } else if (currentSection === "email") {
        setFollowupDaysText(followupDaysBaselineText);
      } else if (currentSection === "whatsapp") {
        resetWhatsappFieldsToBaseline();
      } else if (currentSection === "products") {
        setProductForm(productBaseline);
        setDurationLinksError(null);
      }
      return true;
    },
    [
      confirm,
      followupDaysBaselineText,
      generalBaseline,
      isFollowupDaysDirty,
      isGeneralProfileDirty,
      isProductDirty,
      isTemplatesDirty,
      isWhatsappDirty,
      productBaseline,
      resetWhatsappFieldsToBaseline,
    ],
  );

  const handleSwitchSection = async (next: SettingsSection) => {
    if (next === activeSection) return;
    const ok = await confirmLeaveDirtySection(activeSection);
    if (!ok) return;
    onSelectSection(next);
  };

  const handleBackClick = async () => {
    if (savingGeneral || savingProduct || deletingProduct) return;
    if (hasAnyDirty) {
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
    onBack();
  };

  const persistBusinessSettings = async (
    overrides: Partial<BusinessSettings> & { followup_days?: number },
    successMessage: string,
  ) => {
    if (savingGeneral) return;
    const nextDays = overrides.followup_days ?? generalBaseline.followup_days;
    const payload: BusinessSettings = {
      business_name: (overrides.business_name ?? generalBaseline.business_name).trim(),
      sender_name: (overrides.sender_name ?? generalBaseline.sender_name).trim(),
      followup_days: nextDays,
      whatsapp_template: overrides.whatsapp_template ?? generalBaseline.whatsapp_template,
      followup_subject: (overrides.followup_subject ?? generalBaseline.followup_subject).trim(),
      followup_body: overrides.followup_body ?? generalBaseline.followup_body,
      payment_link_whatsapp_template:
        overrides.payment_link_whatsapp_template ??
        generalBaseline.payment_link_whatsapp_template ??
        "",
      payment_reminder_before_template:
        overrides.payment_reminder_before_template ??
        generalBaseline.payment_reminder_before_template ??
        "",
      payment_reminder_after_template:
        overrides.payment_reminder_after_template ??
        generalBaseline.payment_reminder_after_template ??
        "",
      whatsapp_auto_reminders_enabled:
        overrides.whatsapp_auto_reminders_enabled ??
        Boolean(generalBaseline.whatsapp_auto_reminders_enabled),
      whatsapp_send_start_time:
        overrides.whatsapp_send_start_time ??
        generalBaseline.whatsapp_send_start_time ??
        DEFAULT_WHATSAPP_SEND_START,
      whatsapp_send_end_time:
        overrides.whatsapp_send_end_time ??
        generalBaseline.whatsapp_send_end_time ??
        DEFAULT_WHATSAPP_SEND_END,
      whatsapp_skip_shabbat:
        overrides.whatsapp_skip_shabbat ?? (generalBaseline.whatsapp_skip_shabbat !== false),
      whatsapp_friday_cutoff_time:
        overrides.whatsapp_friday_cutoff_time ??
        generalBaseline.whatsapp_friday_cutoff_time ??
        DEFAULT_WHATSAPP_FRIDAY_CUTOFF,
      whatsapp_template_payment_link_name:
        overrides.whatsapp_template_payment_link_name ??
        generalBaseline.whatsapp_template_payment_link_name ??
        "",
      whatsapp_template_payment_link_lang:
        overrides.whatsapp_template_payment_link_lang ??
        generalBaseline.whatsapp_template_payment_link_lang ??
        "he",
      whatsapp_template_payment_link_vars: normalizeWhatsappTemplateVars(
        overrides.whatsapp_template_payment_link_vars ??
          generalBaseline.whatsapp_template_payment_link_vars,
      ),
      whatsapp_template_before_name:
        overrides.whatsapp_template_before_name ??
        generalBaseline.whatsapp_template_before_name ??
        "",
      whatsapp_template_before_lang:
        overrides.whatsapp_template_before_lang ??
        generalBaseline.whatsapp_template_before_lang ??
        "he",
      whatsapp_template_before_vars: normalizeWhatsappTemplateVars(
        overrides.whatsapp_template_before_vars ?? generalBaseline.whatsapp_template_before_vars,
      ),
      whatsapp_template_after_name:
        overrides.whatsapp_template_after_name ??
        generalBaseline.whatsapp_template_after_name ??
        "",
      whatsapp_template_after_lang:
        overrides.whatsapp_template_after_lang ??
        generalBaseline.whatsapp_template_after_lang ??
        "he",
      whatsapp_template_after_vars: normalizeWhatsappTemplateVars(
        overrides.whatsapp_template_after_vars ?? generalBaseline.whatsapp_template_after_vars,
      ),
    };

    if (!payload.business_name || !payload.sender_name) {
      toast("שם העסק ושם השולח הם שדות חובה", "error");
      return;
    }

    setSavingGeneral(true);
    try {
      const saved = await api<BusinessSettings>("PUT", "/api/settings", payload);
      setGeneral(saved);
      setGeneralBaseline(saved);
      const nextDaysText = String(saved.followup_days);
      setFollowupDaysText(nextDaysText);
      setFollowupDaysBaselineText(nextDaysText);
      toast(successMessage, "success");
      await onChanged();
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setSavingGeneral(false);
    }
  };

  const handleGeneralProfileSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    await persistBusinessSettings(
      {
        business_name: general.business_name,
        sender_name: general.sender_name,
      },
      "ההגדרות הכלליות נשמרו",
    );
  };

  const handleTemplatesSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!general.whatsapp_template.trim() || !general.followup_body.trim() || !general.followup_subject.trim()) {
      toast("תבנית הוואטסאפ, נושא מייל המעקב ותוכן מייל המעקב לא יכולים להיות ריקים", "error");
      return;
    }
    await persistBusinessSettings(
      {
        whatsapp_template: general.whatsapp_template,
        followup_subject: general.followup_subject,
        followup_body: general.followup_body,
        payment_link_whatsapp_template: general.payment_link_whatsapp_template ?? "",
        payment_reminder_before_template: general.payment_reminder_before_template ?? "",
        payment_reminder_after_template: general.payment_reminder_after_template ?? "",
      },
      "תבניות ההודעות נשמרו",
    );
  };

  const handleFollowupDaysSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const parsedDays = Number.parseInt(followupDaysText.trim(), 10);
    if (!Number.isInteger(parsedDays) || parsedDays < 1 || parsedDays > 365) {
      toast("מספר ימי המעקב חייב להיות מספר שלם בין 1 ל-365", "error");
      return;
    }
    await persistBusinessSettings(
      { followup_days: parsedDays },
      "תזמון מייל המעקב עודכן",
    );
  };

  const handleWhatsappSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    await persistBusinessSettings(
      {
        whatsapp_auto_reminders_enabled: Boolean(general.whatsapp_auto_reminders_enabled),
        whatsapp_send_start_time:
          general.whatsapp_send_start_time || DEFAULT_WHATSAPP_SEND_START,
        whatsapp_send_end_time:
          general.whatsapp_send_end_time || DEFAULT_WHATSAPP_SEND_END,
        whatsapp_skip_shabbat: general.whatsapp_skip_shabbat !== false,
        whatsapp_friday_cutoff_time:
          general.whatsapp_friday_cutoff_time || DEFAULT_WHATSAPP_FRIDAY_CUTOFF,
        whatsapp_template_payment_link_name:
          (general.whatsapp_template_payment_link_name ?? "").trim(),
        whatsapp_template_payment_link_lang:
          (general.whatsapp_template_payment_link_lang ?? "he").trim() || "he",
        whatsapp_template_payment_link_vars: normalizeWhatsappTemplateVars(
          general.whatsapp_template_payment_link_vars,
        ),
        whatsapp_template_before_name:
          (general.whatsapp_template_before_name ?? "").trim(),
        whatsapp_template_before_lang:
          (general.whatsapp_template_before_lang ?? "he").trim() || "he",
        whatsapp_template_before_vars: normalizeWhatsappTemplateVars(
          general.whatsapp_template_before_vars,
        ),
        whatsapp_template_after_name:
          (general.whatsapp_template_after_name ?? "").trim(),
        whatsapp_template_after_lang:
          (general.whatsapp_template_after_lang ?? "he").trim() || "he",
        whatsapp_template_after_vars: normalizeWhatsappTemplateVars(
          general.whatsapp_template_after_vars,
        ),
      },
      "הגדרות WhatsApp נשמרו",
    );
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
        title: "שינויים שלא נשמרו",
        message: "יש שינויים במופע/שיעור הנוכחי שטרם נשמרו.",
        details: "מעבר לפריט אחר יבטל את השינויים.",
        confirmLabel: "עבור בלי לשמור",
        cancelLabel: "חזור לעריכה",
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
        title: "שינויים שלא נשמרו",
        message: "יש שינויים במופע/שיעור הנוכחי שטרם נשמרו.",
        details: "פתיחת פריט חדש תבטל את השינויים שביצעת.",
        confirmLabel: "צור חדש",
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
    setProductSubTab("details");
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
    if (!title) {
      setProductSubTab("details");
      toast("יש להזין שם למופע או לשיעור", "error");
      queueMicrotask(() => productTitleRef.current?.focus());
      return;
    }

    const rawKey = productForm.key.trim().toLowerCase();
    const key = rawKey || generateProductKey();
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(key)) {
      setProductSubTab("details");
      toast("מזהה הפריט חייב להכיל אותיות אנגליות קטנות, ספרות, מקף או קו תחתון בלבד", "error");
      return;
    }

    const paymentLinksByDuration: Record<string, string> = {};
    for (const row of productForm.payment_links_by_duration) {
      const rawDur = row.duration.trim();
      const rawUrl = row.url.trim();
      if (!rawDur && !rawUrl) continue;
      if (!/^\d+$/.test(rawDur)) {
        const msg = `יש להזין משך תקין במספר דקות (${PAYMENT_LINK_DURATION_MIN}–${PAYMENT_LINK_DURATION_MAX})`;
        setProductSubTab("details");
        setDurationLinksError(msg);
        queueMicrotask(() => document.getElementById(`${row.id}-dur`)?.focus());
        return;
      }
      const mins = Number.parseInt(rawDur, 10);
      if (mins < PAYMENT_LINK_DURATION_MIN || mins > PAYMENT_LINK_DURATION_MAX) {
        const msg = `משך השיעור חייב להיות בין ${PAYMENT_LINK_DURATION_MIN} ל-${PAYMENT_LINK_DURATION_MAX} דקות`;
        setProductSubTab("details");
        setDurationLinksError(msg);
        queueMicrotask(() => document.getElementById(`${row.id}-dur`)?.focus());
        return;
      }
      if (!rawUrl) {
        const msg = `יש להזין קישור תשלום למשך ${mins} דקות (או למחוק את השורה)`;
        setProductSubTab("details");
        setDurationLinksError(msg);
        queueMicrotask(() => document.getElementById(`${row.id}-url`)?.focus());
        return;
      }
      if (!/^https?:\/\/\S+$/i.test(rawUrl)) {
        const msg = `קישור התשלום למשך ${mins} דקות חייב להתחיל ב-https:// או http://`;
        setProductSubTab("details");
        setDurationLinksError(msg);
        queueMicrotask(() => document.getElementById(`${row.id}-url`)?.focus());
        return;
      }
      const durKey = String(mins);
      if (durKey in paymentLinksByDuration) {
        const msg = `קיים יותר מקישור תשלום אחד למשך ${mins} דקות`;
        setProductSubTab("details");
        setDurationLinksError(msg);
        queueMicrotask(() => document.getElementById(`${row.id}-dur`)?.focus());
        return;
      }
      paymentLinksByDuration[durKey] = rawUrl;
    }
    setDurationLinksError(null);

    if (!productForm.email_body.trim()) {
      setProductSubTab("email");
      toast("תוכן מייל ההצעה לא יכול להיות ריק", "error");
      return;
    }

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
      toast(`"${saved.title}" נשמר בהצלחה`, "success");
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
        ? `פריט זה משויך כרגע אצל ${usedCount} לקוחות.`
        : "לא נמצאו לקוחות המשויכים לפריט זה.";
    const ok = await confirm({
      title: `מחיקה – ${prodTitle}`,
      message: `למחוק את "${prodTitle}"?`,
      details,
      confirmLabel: "מחק",
      tone: "danger",
    });
    if (!ok) return;
    setDeletingProduct(true);
    try {
      await api("DELETE", `/api/settings/products/${encodeURIComponent(selectedProdKey)}`);
      const nextProducts = products.filter((p) => p.key !== selectedProdKey);
      setProducts(nextProducts);
      syncProductSelection(nextProducts);
      toast("נמחק בהצלחה", "success");
      await onChanged();
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setDeletingProduct(false);
    }
  };

  const canDeleteStatus = statuses.length > 1;
  const canDeleteProduct =
    !creatingNewProd && selectedProdKey !== "" && selectedProdKey !== "general";

  useEffect(() => {
    const activeBtn = document.getElementById(`settingsNav-${activeSection}`);
    activeBtn?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [activeSection]);

  const navItems: ReadonlyArray<{
    id: SettingsSection;
    label: string;
    icon: "sliders" | "whatsapp" | "mail" | "music" | "list";
    badge?: string;
    badgeTone?: "muted" | "warn";
    dirty?: boolean;
  }> = [
    {
      id: "general",
      label: "כללי ותצוגה",
      icon: "sliders",
      dirty: isGeneralProfileDirty,
    },
    {
      id: "templates",
      label: "תבניות הודעות",
      icon: "whatsapp",
      badge: "5",
      dirty: isTemplatesDirty,
    },
    {
      id: "email",
      label: "מייל ואוטומציה",
      icon: "mail",
      badge: emailMode === "simulated" ? "תרגול" : undefined,
      badgeTone: "warn",
      dirty: isFollowupDaysDirty,
    },
    {
      id: "whatsapp",
      label: "WhatsApp אוטומטי",
      icon: "whatsapp",
      badge: whatsappMode === "real" ? "פעיל" : "תרגול",
      badgeTone: whatsappMode === "real" ? undefined : "warn",
      dirty: isWhatsappDirty,
    },
    {
      id: "products",
      label: "מופעים ושיעורים",
      icon: "music",
      badge: loadingSettings ? undefined : String(products.length),
      dirty: isProductDirty,
    },
    {
      id: "statuses",
      label: "סטטוסים",
      icon: "list",
      badge: loadingSettings ? undefined : String(statuses.length),
    },
  ];

  return (
    <main id="settingsWorkspace" className="settings-page" aria-labelledby={`${baseId}-page-title`}>
      {/* Page Header Bar */}
      <div className="settings-page-topbar">
        <div className="settings-page-title-wrap">
          <h2 id={`${baseId}-page-title`} className="settings-page-title">
            <span className="icon-slot">
              <Icon name="settings" size={20} />
            </span>
            <span>הגדרות מערכת</span>
          </h2>
          <p className="settings-page-subtitle">
            פרטי עסק, תבניות הודעות, אוטומציית מייל, מופעים ושיעורים, וסטטוסים.
          </p>
        </div>

        <button
          id="settingsBackBtn"
          type="button"
          className="ghost settings-back-btn"
          onClick={() => void handleBackClick()}
        >
          <Icon name="chevron-right" size={16} />
          <span>{returnLabel}</span>
        </button>
      </div>

      {/* Main 2-Column Layout: Sidebar Nav + Focused Content */}
      <div className="settings-page-layout">
        <nav className="settings-sidebar" aria-label="קטגוריות הגדרות">
          {navItems.map((item) => {
            const isCurrent = activeSection === item.id;
            return (
              <button
                key={item.id}
                id={`settingsNav-${item.id}`}
                type="button"
                className={isCurrent ? "settings-nav-btn active" : "settings-nav-btn"}
                aria-current={isCurrent ? "page" : undefined}
                onClick={() => void handleSwitchSection(item.id)}
              >
                <span className="settings-nav-main">
                  <span className="icon-slot">
                    <Icon name={item.icon} size={16} />
                  </span>
                  <span>{item.label}</span>
                  {item.dirty && (
                    <span
                      className="settings-dirty-dot"
                      aria-label="יש שינויים שלא נשמרו"
                      title="יש שינויים שלא נשמרו"
                    />
                  )}
                </span>
                {item.badge && (
                  <span
                    className={
                      item.badgeTone === "warn"
                        ? "settings-nav-badge warn"
                        : "settings-nav-badge tabular-nums"
                    }
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="settings-content">
          {loadingSettings ? (
            <div className="settings-card settings-skeleton" aria-busy="true" aria-label="טוען הגדרות">
              <div className="skeleton-block sk-line-lg" />
              <div className="skeleton-block sk-line-md" />
              <div className="skeleton-block sk-box-lg" />
            </div>
          ) : (
            <>
              {/* Section 1: General & Display */}
              {activeSection === "general" && (
                <form
                  id="generalForm"
                  className="settings-section-stack"
                  aria-labelledby={`${baseId}-gen-heading`}
                  onSubmit={(e) => void handleGeneralProfileSubmit(e)}
                >
                  <div className="settings-section-header">
                    <div>
                      <h2 id={`${baseId}-gen-heading`}>כללי ותצוגה</h2>
                      <p className="settings-section-sub">
                        שם העסק והשולח כפי שיופיעו בהודעות ובמיילים ללקוחות, ובחירת ערכת הצבעים.
                      </p>
                    </div>
                  </div>

                  <div className="settings-card">
                    <h3 className="settings-card-title">פרטי העסק</h3>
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
                    </div>
                  </div>

                  <div className="settings-card">
                    <h3 className="settings-card-title">מראה המערכת (בהיר / כהה)</h3>
                    <p className="settings-card-desc">
                      השינוי נשמר מיידית במכשיר הנוכחי ומתאים את צבעי הממשק.
                    </p>
                    <div className="theme-seg settings-theme-seg" role="group" aria-label="בחירת ערכת צבעים">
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

                  <div className="settings-save-bar">
                    <span className="settings-save-status" role="status" aria-live="polite">
                      {isGeneralProfileDirty
                        ? "יש שינויים בפרטי העסק שטרם נשמרו"
                        : "פרטי העסק שמורים ומעודכנים"}
                    </span>
                    <div className="settings-save-actions">
                      {isGeneralProfileDirty && (
                        <button
                          type="button"
                          className="ghost"
                          disabled={savingGeneral}
                          onClick={() =>
                            setGeneral((prev) => ({
                              ...prev,
                              business_name: generalBaseline.business_name,
                              sender_name: generalBaseline.sender_name,
                            }))
                          }
                        >
                          בטל שינויים
                        </button>
                      )}
                      <button
                        type="submit"
                        className="primary"
                        disabled={savingGeneral || !isGeneralProfileDirty}
                      >
                        {savingGeneral ? "שומר…" : "שמור הגדרות כלליות"}
                      </button>
                    </div>
                  </div>
                </form>
              )}

              {/* Section 2: Message Templates Studio */}
              {activeSection === "templates" && (
                <SettingsTemplatesSection
                  general={general}
                  baseline={generalBaseline}
                  products={products}
                  saving={savingGeneral}
                  isDirty={isTemplatesDirty}
                  onChange={setGeneral}
                  onReset={() =>
                    setGeneral((prev) => ({
                      ...prev,
                      whatsapp_template: generalBaseline.whatsapp_template,
                      followup_subject: generalBaseline.followup_subject,
                      followup_body: generalBaseline.followup_body,
                      payment_link_whatsapp_template:
                        generalBaseline.payment_link_whatsapp_template,
                      payment_reminder_before_template:
                        generalBaseline.payment_reminder_before_template,
                      payment_reminder_after_template:
                        generalBaseline.payment_reminder_after_template,
                    }))
                  }
                  onSubmit={(e) => void handleTemplatesSubmit(e)}
                />
              )}

              {/* Section 3: Email & Automation */}
              {activeSection === "email" && (
                <div className="settings-section-stack">
                  <div className="settings-section-header">
                    <div>
                      <h2 id={`${baseId}-email-heading`}>מייל ואוטומציה</h2>
                      <p className="settings-section-sub">
                        תזמון מייל מעקב אוטומטי, בדיקת חיבור תיבת המייל והרצת בדיקה יזומה.
                      </p>
                    </div>
                  </div>

                  <form
                    id="followupDaysForm"
                    className="settings-card"
                    aria-labelledby={`${baseId}-timing-title`}
                    onSubmit={(e) => void handleFollowupDaysSubmit(e)}
                  >
                    <h3 id={`${baseId}-timing-title`} className="settings-card-title">
                      תזמון מייל מעקב אוטומטי
                    </h3>
                    <div className="settings-inline-save-row">
                      <label className="settings-days-field">
                        <span>מייל מעקב אוטומטי אחרי (ימים)</span>
                        <input
                          name="followup_days"
                          type="number"
                          min={1}
                          max={365}
                          required
                          dir="ltr"
                          inputMode="numeric"
                          value={followupDaysText}
                          onChange={(e) => setFollowupDaysText(e.target.value)}
                        />
                        <small className="field-hint">
                          מספר הימים אחרי שליחת מייל הצעה שבהם המערכת שולחת מייל מעקב אוטומטי.
                        </small>
                      </label>
                      <button
                        type="submit"
                        className="primary"
                        disabled={savingGeneral || !isFollowupDaysDirty}
                      >
                        {savingGeneral ? "שומר…" : "שמור תזמון"}
                      </button>
                    </div>
                  </form>

                  <form
                    id="testEmailForm"
                    className="settings-card smtp-box settings-smtp-card"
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
                        autoCorrect="off"
                        autoCapitalize="none"
                        spellCheck={false}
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

              {/* Section 3b: Automatic WhatsApp */}
              {activeSection === "whatsapp" && (
                <SettingsWhatsappSection
                  general={general}
                  baseline={generalBaseline}
                  whatsappMode={whatsappMode}
                  whatsappFrom={whatsappFrom}
                  saving={savingGeneral}
                  isDirty={isWhatsappDirty}
                  onChange={setGeneral}
                  onReset={resetWhatsappFieldsToBaseline}
                  onSubmit={(e) => void handleWhatsappSubmit(e)}
                  onTemplatesAssigned={refreshWhatsappSettingsFromServer}
                />
              )}

              {/* Section 4: Shows & Lessons */}
              {activeSection === "products" && (
                <SettingsProductsSection
                  products={products}
                  selectedProdKey={selectedProdKey}
                  creatingNewProd={creatingNewProd}
                  productForm={productForm}
                  isProductDirty={isProductDirty}
                  canDeleteProduct={canDeleteProduct}
                  savingProduct={savingProduct}
                  deletingProduct={deletingProduct}
                  durationLinksError={durationLinksError}
                  productUsageCounts={productUsageCounts}
                  businessName={general.business_name}
                  senderName={general.sender_name}
                  activeSubTab={productSubTab}
                  onChangeSubTab={setProductSubTab}
                  onSelectProduct={(key) => void handleSelectProduct(key)}
                  onNewProduct={() => void handleNewProduct()}
                  onUpdateForm={setProductForm}
                  onAddDurationLinkRow={handleAddDurationLinkRow}
                  onUpdateDurationLinkRow={handleUpdateDurationLinkRow}
                  onRemoveDurationLinkRow={handleRemoveDurationLinkRow}
                  onResetProduct={() => {
                    setProductForm(productBaseline);
                    setDurationLinksError(null);
                  }}
                  onDeleteProduct={() => void handleDeleteProduct()}
                  onSubmitProduct={(e) => void handleProductSubmit(e)}
                  productTitleRef={productTitleRef}
                />
              )}

              {/* Section 5: Statuses */}
              {activeSection === "statuses" && (
                <div className="settings-section-stack" id="settingsStatuses">
                  <div className="settings-section-header">
                    <div>
                      <h2 id={`${baseId}-statuses-heading`}>סטטוסים</h2>
                      <p className="settings-section-sub">
                        הוסיפי, שני שם או מחקי סטטוסים שיופיעו בכרטיס הלקוח ובסינון הרשימה.
                      </p>
                    </div>
                  </div>

                  <div className="settings-card">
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

                    <div id="statusList" className="status-list settings-status-list">
                      {statuses.map((s) => {
                        const draft = statusDrafts[s.key] ?? s.label;
                        const isChanged = draft.trim() !== s.label && draft.trim() !== "";
                        const isSavingThis = savingStatusKey === s.key;
                        const usedCount = statusUsageCounts[s.key] ?? 0;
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
                            <span className="settings-status-count tabular-nums">
                              {usedCount} לקוחות
                            </span>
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
                                title={
                                  canDeleteStatus
                                    ? "מחק סטטוס"
                                    : "חייב להישאר לפחות סטטוס אחד"
                                }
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
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </main>
  );
}
