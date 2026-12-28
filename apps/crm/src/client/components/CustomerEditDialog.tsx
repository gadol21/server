import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import type {
  AppConfigProductSummary,
  Customer,
  ProductConfig,
  StatusConfig,
} from "../../shared/types.js";
import { api, getErrorMessage } from "../api.js";
import { isLessonProductKey } from "../performanceLabels.js";
import type { NewCustomerDraft } from "../pwa.js";
import { useConfirm } from "./ConfirmDialog.js";
import {
  buildCustomerLessonPayload,
  CustomerFormFields,
  defaultStatusKey,
  initialFormState,
  isFormStateEqual,
  isPayerPhoneMissing,
  isValidOptionalEmail,
  type CustomerFormState,
} from "./CustomerFormFields.js";
import { Icon } from "./Icon.js";
import { ModalDialog } from "./ModalDialog.js";
import { useToast } from "./Toast.js";

export interface CustomerEditDialogProps {
  open: boolean;
  customer?: Customer | null;
  initialDraft?: NewCustomerDraft | null;
  existingCustomers?: readonly Customer[];
  statuses: readonly StatusConfig[];
  products: Record<string, AppConfigProductSummary>;
  onClose: () => void;
  onSaved: () => Promise<void>;
  onProductAdded: (product: ProductConfig) => void;
  onManageStatuses: () => void;
  onOpenExistingCustomer?: (id: number) => void;
}

function normalizeDigits(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  if (digits.startsWith("00972") && digits.length >= 13) return `0${digits.slice(5)}`;
  if (digits.startsWith("972") && digits.length >= 11) return `0${digits.slice(3)}`;
  return digits;
}

function resolveVocalLessonProductKey(
  products: Record<string, AppConfigProductSummary>,
): string | null {
  if (products.vocal_lesson && isLessonProductKey("vocal_lesson", products)) {
    return "vocal_lesson";
  }
  const lessonKey = Object.keys(products).find((k) => isLessonProductKey(k, products));
  if (lessonKey) return lessonKey;
  // Before /api/state finishes loading, optimistically pre-select the default vocal_lesson key.
  return Object.keys(products).length === 0 ? "vocal_lesson" : null;
}

function resolveDraftWithProducts(
  draft: NewCustomerDraft | null | undefined,
  products: Record<string, AppConfigProductSummary>,
): NewCustomerDraft | null {
  if (!draft) return null;
  const resolved = new Set(draft.products ?? []);
  if (draft.vocal_student) {
    const lessonKey = resolveVocalLessonProductKey(products);
    if (lessonKey) resolved.add(lessonKey);
  }
  return {
    ...draft,
    products: Array.from(resolved),
  };
}

export function CustomerEditDialog({
  open,
  customer = null,
  initialDraft = null,
  existingCustomers = [],
  statuses,
  products,
  onClose,
  onSaved,
  onProductAdded,
  onManageStatuses,
  onOpenExistingCustomer,
}: CustomerEditDialogProps) {
  const titleId = useId();
  const orgListId = useId();
  const roleListId = useId();
  const toast = useToast();
  const confirm = useConfirm();
  const fullNameRef = useRef<HTMLInputElement>(null);
  const notesRef = useRef<HTMLTextAreaElement>(null);
  const productsTouchedRef = useRef(false);

  const [form, setForm] = useState<CustomerFormState>(() =>
    initialFormState(customer, statuses, resolveDraftWithProducts(initialDraft, products)),
  );
  const [baseline, setBaseline] = useState<CustomerFormState>(() =>
    initialFormState(customer, statuses),
  );
  const [newProductTitle, setNewProductTitle] = useState("");
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [addingProduct, setAddingProduct] = useState(false);

  const isEditing = customer !== null;
  const isDirty = useMemo(() => !isFormStateEqual(form, baseline), [form, baseline]);

  const duplicateMatch = useMemo(() => {
    if (isEditing || existingCustomers.length === 0) return null;
    const digits = normalizeDigits(form.phone);
    const emailLower = form.email.trim().toLowerCase();
    if (digits.length < 7 && !emailLower) return null;
    return (
      existingCustomers.find((c) => {
        if (digits.length >= 7 && normalizeDigits(c.phone) === digits) return true;
        if (emailLower && c.email.trim().toLowerCase() === emailLower) return true;
        return false;
      }) ?? null
    );
  }, [existingCustomers, form.email, form.phone, isEditing]);

  useEffect(() => {
    if (!open) return;
    const resolvedDraft = customer ? null : resolveDraftWithProducts(initialDraft, products);
    const initial = initialFormState(customer, statuses, resolvedDraft);
    const cleanBaseline = initialFormState(customer, statuses);
    productsTouchedRef.current = false;
    setForm(initial);
    setBaseline(cleanBaseline);
    setNewProductTitle("");
    setSaving(false);
    setDeleting(false);

    if (!customer) {
      queueMicrotask(() => {
        if (resolvedDraft?.full_name) {
          notesRef.current?.focus();
        } else {
          fullNameRef.current?.focus();
        }
      });
    }
    // Intentionally re-initialize only when dialog opens, target customer changes, or draft changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, customer?.id, initialDraft]);

  // If statuses arrive/update while creating a new customer and status is empty, pick default.
  useEffect(() => {
    if (open && !customer && !form.status && statuses.length > 0) {
      const def = defaultStatusKey(statuses);
      setForm((prev) => ({ ...prev, status: def }));
      setBaseline((prev) => (prev.status ? prev : { ...prev, status: def }));
    }
  }, [open, customer, form.status, statuses]);

  // If products arrive asynchronously while creating a prefilled vocal student, resolve the configured lesson product key.
  useEffect(() => {
    if (
      !open ||
      customer ||
      !initialDraft?.vocal_student ||
      productsTouchedRef.current ||
      Object.keys(products).length === 0
    ) {
      return;
    }
    const lessonKey = resolveVocalLessonProductKey(products);
    setForm((prev) => {
      if (lessonKey && prev.products.includes(lessonKey)) return prev;
      const filtered = prev.products.filter((k) => k !== "vocal_lesson" || Boolean(products.vocal_lesson));
      const next = lessonKey ? Array.from(new Set([...filtered, lessonKey])) : filtered;
      if (
        next.length === prev.products.length &&
        next.every((k, i) => k === prev.products[i])
      ) {
        return prev;
      }
      return { ...prev, products: next };
    });
  }, [open, customer, initialDraft, products]);

  const requestClose = useCallback(async () => {
    if (saving || deleting) return;
    if (isDirty) {
      const ok = await confirm({
        title: "שינויים שלא נשמרו",
        message: "יש פרטים שמולאו ועדיין לא נשמרו.",
        details: "יציאה עכשיו תמחק את הפרטים שהזנת.",
        confirmLabel: "צא בלי לשמור",
        cancelLabel: "חזור לטופס",
        tone: "danger",
      });
      if (!ok) return;
    }
    onClose();
  }, [confirm, deleting, isDirty, onClose, saving]);

  const updateField = <K extends keyof CustomerFormState>(
    key: K,
    value: CustomerFormState[K],
  ) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const toggleProduct = (key: string) => {
    productsTouchedRef.current = true;
    setForm((prev) => {
      const exists = prev.products.includes(key);
      return {
        ...prev,
        products: exists
          ? prev.products.filter((k) => k !== key)
          : [...prev.products, key],
      };
    });
  };

  const handleAddInlineProduct = async () => {
    const title = newProductTitle.trim();
    if (!title || addingProduct) return;
    setAddingProduct(true);
    try {
      const saved = await api<ProductConfig>("POST", "/api/settings/products", { title });
      onProductAdded(saved);
      setForm((prev) => ({
        ...prev,
        products: prev.products.includes(saved.key)
          ? prev.products
          : [...prev.products, saved.key],
      }));
      setNewProductTitle("");
      toast(`המוצר "${saved.title}" נוסף ונבחר`, "success");
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setAddingProduct(false);
    }
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (saving) return;
    if (!isValidOptionalEmail(form.email)) {
      toast("הזן כתובת מייל תקינה", "error");
      return;
    }
    if (!isValidOptionalEmail(form.payer_email)) {
      toast("הזן כתובת מייל תקינה למשלם", "error");
      return;
    }
    if (isPayerPhoneMissing(form)) {
      toast("יש להזין טלפון משלם כאשר הוזן שם משלם", "error");
      return;
    }
    setSaving(true);

    const payload: Record<string, unknown> = {
      full_name: form.full_name,
      role: form.role,
      id_number: form.id_number,
      phone: form.phone,
      email: form.email,
      address: form.address,
      city: form.city,
      region: form.region,
      organization: form.organization,
      status: form.status,
      products: form.products,
      next_contact_date: form.next_contact_date || null,
      tags: form.tags,
      notes: form.notes,
      ...buildCustomerLessonPayload(form),
    };
    if (isEditing) {
      payload.followup_due_at = form.followup_due_at || null;
    }

    try {
      if (!isEditing) {
        await api<Customer>("POST", "/api/customers", payload);
        toast("הלקוח נוסף", "success");
      } else {
        await api<Customer>("PUT", `/api/customers/${customer.id}`, payload);
        toast("השינויים נשמרו", "success");
      }
      onClose();
      await onSaved();
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!customer || deleting) return;
    const ok = await confirm({
      title: `מחיקת לקוח – ${customer.full_name}`,
      message: `למחוק את ${customer.full_name} לצמיתות?`,
      details: "הלקוח, היסטוריית ההודעות והפעילויות שלו יימחקו לצמיתות.",
      confirmLabel: "מחק לקוח לצמיתות",
      tone: "danger",
    });
    if (!ok) return;
    setDeleting(true);
    try {
      await api("DELETE", `/api/customers/${customer.id}`);
      onClose();
      toast("הלקוח נמחק", "success");
      await onSaved();
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setDeleting(false);
    }
  };

  return (
    <ModalDialog id="editDlg" open={open} onClose={() => void requestClose()} labelledBy={titleId}>
      <form id="editForm" className="dlg-form" onSubmit={(e) => void handleSubmit(e)}>
        <div className="dlg-head">
          <h2 id={titleId}>
            {isEditing ? `כרטיס לקוח – ${customer.full_name}` : "יצירת לקוח/ה"}
          </h2>
          <button
            type="button"
            id="closeEditX"
            className="icon-close"
            aria-label="סגור"
            onClick={() => void requestClose()}
          >
            <span className="icon-slot">
              <Icon name="x" size={18} />
            </span>
          </button>
        </div>

        <div className="dlg-scroll">
          {duplicateMatch && (
            <div className="duplicate-notice" role="status">
              <Icon name="info" size={16} />
              <span>
                נמצא לקוח קיים עם פרט זה: <strong>{duplicateMatch.full_name}</strong>
              </span>
              {onOpenExistingCustomer && (
                <button
                  type="button"
                  className="link-inline"
                  onClick={() => {
                    onClose();
                    onOpenExistingCustomer(duplicateMatch.id);
                  }}
                >
                  פתח כרטיס קיים
                </button>
              )}
            </div>
          )}

          <CustomerFormFields
            form={form}
            statuses={statuses}
            products={products}
            isEditing={isEditing}
            quickCapture={!isEditing}
            notesLabel={isEditing ? "הערה נעוצה / סיכום" : "הערה קצרה / מה הלקוח מחפש"}
            notesPlaceholder="למשל: מחפשת מופע ליום האישה במתנ״ס, לחזור מחר בבוקר…"
            fullNameRef={fullNameRef}
            notesRef={notesRef}
            newProductTitle={newProductTitle}
            addingProduct={addingProduct}
            onUpdateField={updateField}
            onToggleProduct={toggleProduct}
            onNewProductTitleChange={setNewProductTitle}
            onAddInlineProduct={() => void handleAddInlineProduct()}
            onManageStatuses={onManageStatuses}
            orgListId={orgListId}
            roleListId={roleListId}
          />
        </div>

        <div className="dlg-actions">
          {isEditing && (
            <button
              type="button"
              id="delBtn"
              className="danger"
              disabled={deleting || saving}
              onClick={() => void handleDelete()}
            >
              מחק
            </button>
          )}
          <div className="spacer" />
          <button type="button" id="cancelBtn" className="ghost" onClick={() => void requestClose()}>
            ביטול
          </button>
          <button type="submit" className="primary" disabled={saving}>
            {saving ? "שומר…" : "שמור"}
          </button>
        </div>
      </form>
    </ModalDialog>
  );
}
