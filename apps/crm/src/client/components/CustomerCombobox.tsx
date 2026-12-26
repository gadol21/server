import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import type { AppConfigProductSummary, Customer } from "../../shared/types.js";
import { isVocalStudent } from "../performanceLabels.js";
import { Icon } from "./Icon.js";

export interface CustomerComboboxProps {
  customers: readonly Customer[];
  products?: Record<string, AppConfigProductSummary>;
  value: number | null;
  onChange: (customer: Customer | null) => void;
  /** Optional ref to focus the search input programmatically */
  inputRef?: RefObject<HTMLInputElement | null>;
  id?: string;
  label?: string;
  placeholder?: string;
  disabled?: boolean;
  /** Prioritize vocal students above other active customers */
  prioritizeStudents?: boolean;
  /**
   * When set, renders as a compact searchable picker where `value === null`
   * represents an "all" option (e.g., Sumit filter) rather than a chip + replace flow.
   */
  allOptionLabel?: string;
  /** Optional customer IDs to boost at the top (e.g., customers with open events) */
  priorityCustomerIds?: ReadonlySet<number>;
  /** Maximum options rendered in the dropdown before showing the narrow-search hint */
  maxResults?: number;
  /** Optional slot rendered next to the search box when unselected (e.g., "+ חדש") */
  trailingSlot?: ReactNode;
  /** Optional slot rendered in the selected-chip header when `allOptionLabel` is unset */
  selectedActions?: ReactNode;
  /** Label for the replace button when a customer chip is shown */
  replaceLabel?: string;
}

interface ComboboxOption {
  kind: "all" | "customer";
  key: string;
  customer: Customer | null;
}

function matchesCustomer(c: Customer, q: string, qDigits: string): boolean {
  if (!q) return true;
  if (
    c.full_name.toLowerCase().includes(q) ||
    c.organization.toLowerCase().includes(q) ||
    c.city.toLowerCase().includes(q) ||
    (c.payer_name ?? "").toLowerCase().includes(q) ||
    (c.payer_email ?? "").toLowerCase().includes(q)
  ) {
    return true;
  }
  if (
    qDigits &&
    (c.phone.replace(/\D/g, "").includes(qDigits) ||
      (c.payer_phone ?? "").replace(/\D/g, "").includes(qDigits))
  ) {
    return true;
  }
  return false;
}

export function CustomerCombobox({
  customers,
  products,
  value,
  onChange,
  inputRef,
  id,
  label,
  placeholder = "חיפוש לפי שם, משלם, טלפון או ארגון…",
  disabled = false,
  prioritizeStudents = false,
  allOptionLabel,
  priorityCustomerIds,
  maxResults = 30,
  trailingSlot,
  selectedActions,
  replaceLabel = "החלף",
}: CustomerComboboxProps) {
  const autoId = useId();
  const inputId = id ?? `${autoId}-input`;
  const listboxId = `${autoId}-listbox`;
  const rootRef = useRef<HTMLDivElement>(null);
  const internalInputRef = useRef<HTMLInputElement>(null);
  const resolvedInputRef = inputRef ?? internalInputRef;
  const optionRefs = useRef<Map<number, HTMLButtonElement>>(new Map());

  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);

  const selectedCustomer = useMemo(
    () => (value !== null ? customers.find((c) => c.id === value) ?? null : null),
    [customers, value],
  );

  // Close on outside click (capture phase works reliably inside native <dialog>)
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: globalThis.PointerEvent) => {
      const target = e.target as Node | null;
      if (target && rootRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [open]);

  const sortedCustomers = useMemo(() => {
    return [...customers].sort((a, b) => {
      if (priorityCustomerIds) {
        const aPri = priorityCustomerIds.has(a.id) ? 0 : 1;
        const bPri = priorityCustomerIds.has(b.id) ? 0 : 1;
        if (aPri !== bPri) return aPri - bPri;
      }
      const aArchived = a.status === "irrelevant" ? 1 : 0;
      const bArchived = b.status === "irrelevant" ? 1 : 0;
      if (aArchived !== bArchived) return aArchived - bArchived;
      if (prioritizeStudents && products) {
        const aStudent = isVocalStudent(a, products) ? 0 : 1;
        const bStudent = isVocalStudent(b, products) ? 0 : 1;
        if (aStudent !== bStudent) return aStudent - bStudent;
      }
      return a.full_name.localeCompare(b.full_name, "he");
    });
  }, [customers, priorityCustomerIds, prioritizeStudents, products]);

  const { filteredTotal, shownCustomers } = useMemo(() => {
    const q = query.trim().toLowerCase();
    const qDigits = q.replace(/\D/g, "");
    const matched = q
      ? sortedCustomers.filter((c) => matchesCustomer(c, q, qDigits))
      : sortedCustomers;
    return {
      filteredTotal: matched.length,
      shownCustomers: matched.slice(0, maxResults),
    };
  }, [query, sortedCustomers, maxResults]);

  const options = useMemo<ComboboxOption[]>(() => {
    const list: ComboboxOption[] = [];
    if (allOptionLabel && !query.trim()) {
      list.push({ kind: "all", key: "all", customer: null });
    }
    for (const c of shownCustomers) {
      list.push({ kind: "customer", key: String(c.id), customer: c });
    }
    return list;
  }, [allOptionLabel, query, shownCustomers]);

  // Keep active index within bounds whenever options change
  useEffect(() => {
    setActiveIndex((prev) => {
      if (options.length === 0) return -1;
      if (prev < 0 || prev >= options.length) return 0;
      return prev;
    });
  }, [options.length]);

  // Keep highlighted option visible while navigating with arrow keys
  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const el = optionRefs.current.get(activeIndex);
    el?.scrollIntoView?.({ block: "nearest" });
  }, [open, activeIndex]);

  const selectOption = (opt: ComboboxOption) => {
    onChange(opt.customer);
    setQuery("");
    setOpen(false);
    setActiveIndex(0);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (disabled) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        setActiveIndex(0);
        return;
      }
      if (options.length > 0) {
        setActiveIndex((prev) => (prev + 1) % options.length);
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        setActiveIndex(Math.max(0, options.length - 1));
        return;
      }
      if (options.length > 0) {
        setActiveIndex((prev) => (prev <= 0 ? options.length - 1 : prev - 1));
      }
    } else if (e.key === "Home" && open && options.length > 0) {
      e.preventDefault();
      setActiveIndex(0);
    } else if (e.key === "End" && open && options.length > 0) {
      e.preventDefault();
      setActiveIndex(options.length - 1);
    } else if (e.key === "Enter" && open) {
      if (activeIndex >= 0 && activeIndex < options.length) {
        e.preventDefault();
        selectOption(options[activeIndex]!);
      }
    } else if (e.key === "Escape" && open) {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    }
  };

  const activeDescendantId =
    open && activeIndex >= 0 && activeIndex < options.length
      ? `${listboxId}-opt-${activeIndex}`
      : undefined;

  const isInlineFilterMode = Boolean(allOptionLabel);
  const inputDisplayValue = isInlineFilterMode
    ? open
      ? query
      : selectedCustomer
        ? selectedCustomer.full_name
        : ""
    : query;

  const effectivePlaceholder = isInlineFilterMode
    ? selectedCustomer
      ? selectedCustomer.full_name
      : allOptionLabel!
    : placeholder;

  return (
    <div className="customer-combobox-field">
      {label ? (
        <label className="field-label-text" htmlFor={inputId}>
          {label}
        </label>
      ) : (
        <label htmlFor={inputId} className="visually-hidden">
          חיפוש ובחירת לקוח או תלמיד
        </label>
      )}

      {!isInlineFilterMode && selectedCustomer ? (
        <div className="perf-selected-customer">
          <div className="perf-selected-customer-info">
            <strong>{selectedCustomer.full_name}</strong>
            <span className="muted">
              {[
                selectedCustomer.payer_name ? `משלם: ${selectedCustomer.payer_name}` : "",
                selectedCustomer.organization,
                selectedCustomer.city,
                selectedCustomer.phone,
              ]
                .filter(Boolean)
                .join(" · ") || "ללא פרטים נוספים"}
            </span>
          </div>
          <div className="perf-selected-customer-actions">
            {selectedActions}
            {!disabled && (
              <button
                type="button"
                className="ghost btn-sm"
                onClick={() => {
                  onChange(null);
                  setQuery("");
                  setOpen(true);
                  queueMicrotask(() => resolvedInputRef.current?.focus());
                }}
              >
                {replaceLabel}
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="perf-combobox-row">
          <div className="perf-combobox" ref={rootRef}>
            <div className="combobox-input-wrap">
              <Icon name="search" size={14} className="combobox-search-icon" />
              <input
                ref={resolvedInputRef}
                id={inputId}
                type="text"
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={open}
                aria-controls={open ? listboxId : undefined}
                aria-activedescendant={activeDescendantId}
                autoComplete="off"
                disabled={disabled}
                placeholder={effectivePlaceholder}
                value={inputDisplayValue}
                onFocus={() => {
                  if (!disabled) {
                    setOpen(true);
                    setActiveIndex(0);
                  }
                }}
                onClick={() => {
                  if (!disabled) {
                    setOpen(true);
                  }
                }}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setOpen(true);
                  setActiveIndex(0);
                }}
                onKeyDown={handleKeyDown}
              />
              {!disabled &&
                (query.length > 0 || (isInlineFilterMode && selectedCustomer !== null)) && (
                  <button
                    type="button"
                    className="input-clear-btn"
                    aria-label="נקה בחירה"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setQuery("");
                      if (isInlineFilterMode && selectedCustomer !== null) {
                        onChange(null);
                      }
                      setOpen(true);
                      setActiveIndex(0);
                      resolvedInputRef.current?.focus();
                    }}
                  >
                    <Icon name="x" size={13} />
                  </button>
                )}
            </div>

            {open && (
              <div
                className="perf-combobox-menu"
                role="listbox"
                id={listboxId}
                aria-label="רשימת לקוחות לבחירה"
              >
                {options.length === 0 ? (
                  <div className="perf-combobox-empty">
                    לא נמצאו תוצאות עבור &quot;{query.trim()}&quot;
                  </div>
                ) : (
                  options.map((opt, idx) => {
                    const isActive = idx === activeIndex;
                    const isSelected =
                      opt.kind === "all" ? value === null : opt.customer?.id === value;
                    const optId = `${listboxId}-opt-${idx}`;

                    if (opt.kind === "all") {
                      return (
                        <button
                          key={opt.key}
                          ref={(el) => {
                            if (el) optionRefs.current.set(idx, el);
                            else optionRefs.current.delete(idx);
                          }}
                          id={optId}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          className={`perf-combobox-option combobox-all-option${isActive ? " is-active" : ""}${isSelected ? " is-selected" : ""}`}
                          onMouseEnter={() => setActiveIndex(idx)}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => selectOption(opt)}
                        >
                          <strong>{allOptionLabel}</strong>
                        </button>
                      );
                    }

                    const c = opt.customer!;
                    const isArchived = c.status === "irrelevant";
                    const student = products ? isVocalStudent(c, products) : false;
                    const meta = [
                      c.payer_name ? `משלם: ${c.payer_name}` : "",
                      c.organization,
                      c.city,
                      c.phone,
                      isArchived ? "ארכיון" : "",
                    ]
                      .filter(Boolean)
                      .join(" · ");

                    return (
                      <button
                        key={opt.key}
                        ref={(el) => {
                          if (el) optionRefs.current.set(idx, el);
                          else optionRefs.current.delete(idx);
                        }}
                        id={optId}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        className={`perf-combobox-option${isActive ? " is-active" : ""}${isSelected ? " is-selected" : ""}`}
                        onMouseEnter={() => setActiveIndex(idx)}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => selectOption(opt)}
                      >
                        <span className="combobox-opt-head">
                          <strong>{c.full_name}</strong>
                          {student && <span className="combobox-student-tag">תלמיד/ה</span>}
                        </span>
                        {meta && <span className="muted">{meta}</span>}
                      </button>
                    );
                  })
                )}
                {filteredTotal > shownCustomers.length && (
                  <div className="perf-combobox-footer">
                    מציג {shownCustomers.length} מתוך {filteredTotal} — הקלידי לצמצום
                  </div>
                )}
              </div>
            )}
          </div>
          {trailingSlot}
        </div>
      )}
    </div>
  );
}
