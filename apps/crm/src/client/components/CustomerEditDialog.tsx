import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import type {
  Customer,
  ProductConfig,
  StatusConfig,
} from "../../shared/types.js";
import { api, getErrorMessage } from "../api.js";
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
  existingCustomers?: readonly Customer[];
  statuses: readonly StatusConfig[];
  products: Record<string, { title: string }>;
  onClose: () => void;
  onSaved: () => Promise<void>;
  onProductAdded: (product: ProductConfig) => void;
  onManageStatuses: () => void;
  onOpenExistingCustomer?: (id: number) => void;
}

function normalizeDigits(phone: string): string {
  return phone.replace(/\D/g, "");
}

export function CustomerEditDialog({
  open,
  customer = null,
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

  const [form, setForm] = useState<CustomerFormState>(() => initialFormState(customer, statuses));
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
    const initial = initialFormState(customer, statuses);
    setForm(initial);
    setBaseline(initial);
    setNewProductTitle("");
    setSaving(false);
    setDeleting(false);

    if (!customer) {
      queueMicrotask(() => fullNameRef.current?.focus());
    }
    // Intentionally re-initialize only when dialog opens or target customer changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, customer?.id]);

  // If statuses arrive/update while creating a new customer and status is empty, pick default.
  useEffect(() => {
    if (open && !customer && !form.status && statuses.length > 0) {
      const def = defaultStatusKey(statuses);
      setForm((prev) => ({ ...prev, status: def }));
      setBaseline((prev) => (prev.status ? prev : { ...prev, status: def }));
    }
  }, [open, customer, form.status, statuses]);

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
