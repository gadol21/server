import type { Customer, StatusConfig } from "../../shared/types.js";
import { fmtDateFull, nextContactUrgency } from "../dateUtils.js";
import type { SortDir, SortKey } from "../filters.js";
import { statusToneClass } from "../statusTone.js";
import { Icon } from "./Icon.js";

export interface CustomerTableProps {
  customers: readonly Customer[];
  totalCount: number;
  statuses: readonly StatusConfig[];
  products: Record<string, { title: string }>;
  todayIso: string;
  sortKey: SortKey;
  sortDir: SortDir;
  hasActiveFilters?: boolean;
  sendingWhatsappId?: number | null;
  onToggleSort: (key: SortKey) => void;
  onCreateCustomer: () => void;
  onOpenImport?: () => void;
  onClearFilters?: () => void;
  onEditCustomer: (customer: Customer) => void;
  onSendWhatsapp: (id: number) => void;
  onSendEmail: (id: number) => void;
  onStatusChange: (id: number, status: string) => void;
}

function NextContactBadge({ iso, todayIso }: { iso: string | null; todayIso: string }) {
  if (!iso) return <span className="muted">—</span>;
  const formatted = fmtDateFull(iso);
  if (iso < todayIso) {
    return (
      <span className="date-pill overdue" title="תאריך יצירת קשר עבר">
        באיחור · {formatted}
      </span>
    );
  }
  if (iso === todayIso) {
    return (
      <span className="date-pill today" title="ליצירת קשר היום">
        היום · {formatted}
      </span>
    );
  }
  return <span className="date-pill upcoming">{formatted}</span>;
}

function StatusOptions({
  statuses,
  currentStatus,
}: {
  statuses: readonly StatusConfig[];
  currentStatus: string;
}) {
  const hasUnknown =
    Boolean(currentStatus) && !statuses.some((s) => s.key === currentStatus);

  return (
    <>
      {hasUnknown && <option value={currentStatus}>{currentStatus}</option>}
      {statuses.map((s) => (
        <option key={s.key} value={s.key}>
          {s.label}
        </option>
      ))}
    </>
  );
}

function ProductTags({
  productKeys,
  products,
  showEmptyDash = false,
  maxVisible,
}: {
  productKeys: readonly string[];
  products: Record<string, { title: string }>;
  showEmptyDash?: boolean;
  maxVisible?: number;
}) {
  if (productKeys.length === 0) {
    return showEmptyDash ? <span className="muted">—</span> : null;
  }

  const limit = maxVisible !== undefined && maxVisible > 0 ? maxVisible : productKeys.length;
  const visibleKeys = productKeys.slice(0, limit);
  const hiddenKeys = productKeys.slice(limit);
  const allTitles = productKeys.map((key) => products[key]?.title || key);
  const hiddenTitles = hiddenKeys.map((key) => products[key]?.title || key);

  return (
    <div
      className={maxVisible !== undefined ? "prod-tags prod-tags-single" : "prod-tags"}
      title={hiddenKeys.length > 0 ? allTitles.join(" · ") : undefined}
    >
      {visibleKeys.map((key) => {
        const title = products[key]?.title || key;
        return (
          <span key={key} className="badge badge-item" title={maxVisible !== undefined ? title : undefined}>
            {title}
          </span>
        );
      })}
      {hiddenKeys.length > 0 && (
        <span
          className="badge badge-more"
          dir="ltr"
          title={hiddenTitles.join(" · ")}
          aria-label={`ועוד ${hiddenKeys.length} מוצרים: ${hiddenTitles.join(", ")}`}
        >
          +{hiddenKeys.length}
        </span>
      )}
    </div>
  );
}

function SortableHeader({
  columnKey,
  label,
  activeKey,
  sortDir,
  onToggleSort,
}: {
  columnKey: SortKey;
  label: string;
  activeKey: SortKey;
  sortDir: SortDir;
  onToggleSort: (key: SortKey) => void;
}) {
  const isActive = activeKey === columnKey;
  const ariaSort = isActive ? (sortDir === "asc" ? "ascending" : "descending") : undefined;

  return (
    <th scope="col" aria-sort={ariaSort}>
      <button
        type="button"
        className="th-sort"
        aria-description="ניתן למיון"
        onClick={() => onToggleSort(columnKey)}
      >
        {label}
        {isActive && (
          <Icon
            name={sortDir === "asc" ? "arrow-up" : "arrow-down"}
            size={13}
            className="sort-icon"
          />
        )}
      </button>
    </th>
  );
}

export function CustomerTable({
  customers,
  totalCount,
  statuses,
  products,
  todayIso,
  sortKey,
  sortDir,
  hasActiveFilters = false,
  sendingWhatsappId = null,
  onToggleSort,
  onCreateCustomer,
  onOpenImport,
  onClearFilters,
  onEditCustomer,
  onSendWhatsapp,
  onSendEmail,
  onStatusChange,
}: CustomerTableProps) {
  if (totalCount === 0) {
    return (
      <main id="tableWrap">
        <div className="empty-state">
          <div className="empty-icon">
            <Icon name="clipboard-list" size={32} />
          </div>
          <h3>עדיין אין לקוחות במערכת</h3>
          <p>לחץ על &quot;יצירת לקוח/ה&quot; כדי להוסיף לקוח ראשון, או ייבא קובץ לקוחות קיים.</p>
          <div className="empty-actions">
            <button type="button" className="primary" onClick={onCreateCustomer}>
              <Icon name="user-plus" size={16} />
              <span>יצירת לקוח/ה</span>
            </button>
            {onOpenImport && (
              <button type="button" className="ghost" onClick={onOpenImport}>
                <Icon name="file-up" size={16} />
                <span>ייבוא לקוחות מקובץ</span>
              </button>
            )}
          </div>
        </div>
      </main>
    );
  }

  const statusLabelMap = Object.fromEntries(statuses.map((s) => [s.key, s.label]));

  return (
    <main id="tableWrap">
      <div className="table-card" tabIndex={0} role="region" aria-label="טבלת לקוחות">
        <table>
          <thead>
            <tr>
              <SortableHeader
                columnKey="full_name"
                label="שם מלא"
                activeKey={sortKey}
                sortDir={sortDir}
                onToggleSort={onToggleSort}
              />
              <th scope="col">טלפון</th>
              <th scope="col">כתובת מייל</th>
              <th scope="col">יישוב</th>
              <SortableHeader
                columnKey="next_contact_date"
                label="התאריך הבא ליצירת קשר"
                activeKey={sortKey}
                sortDir={sortDir}
                onToggleSort={onToggleSort}
              />
              <SortableHeader
                columnKey="status"
                label="סטטוס"
                activeKey={sortKey}
                sortDir={sortDir}
                onToggleSort={onToggleSort}
              />
              <th scope="col">מוצרים / מופעים</th>
              <th scope="col">פעולות</th>
            </tr>
          </thead>
          <tbody>
            {customers.length === 0 ? (
              <tr>
                <td colSpan={8} className="no-results">
                  <div className="no-results-box">
                    <span>לא נמצאו לקוחות התואמים לסינון</span>
                    {hasActiveFilters && onClearFilters && (
                      <button type="button" className="ghost" onClick={onClearFilters}>
                        הצג את כל הלקוחות
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ) : (
              customers.map((c) => {
                const subMeta = [c.role, c.organization].filter(Boolean).join(" · ");
                const waDisabled = !c.phone || sendingWhatsappId === c.id;
                const toneClass = statusToneClass(c.status, statusLabelMap[c.status] ?? c.status);
                return (
                <tr
                  key={c.id}
                  className="clickable-row"
                  onClick={(e) => {
                    const target = e.target as HTMLElement | null;
                    if (target?.closest("button, a, select, input, label")) return;
                    onEditCustomer(c);
                  }}
                >
                  <td className="col-name">
                    <div className="name-cell">
                      <button
                        type="button"
                        className="name-link"
                        title={c.full_name}
                        onClick={() => onEditCustomer(c)}
                      >
                        {c.full_name}
                      </button>
                      {subMeta && (
                        <div className="sub-meta" title={subMeta}>
                          {subMeta}
                        </div>
                      )}
                    </div>
                  </td>
                  <td>{c.phone ? <span dir="ltr">{c.phone}</span> : <span className="muted">—</span>}</td>
                  <td>
                    {c.email ? (
                      <a className="email-link" dir="ltr" href={`mailto:${c.email}`} title={c.email}>
                        {c.email}
                      </a>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td>{c.city || <span className="muted">—</span>}</td>
                  <td>
                    <NextContactBadge iso={c.next_contact_date} todayIso={todayIso} />
                  </td>
                  <td>
                    <select
                      className={`status-inline${toneClass ? ` ${toneClass}` : ""}`}
                      aria-label={`סטטוס עבור ${c.full_name}`}
                      value={c.status}
                      onChange={(e) => onStatusChange(c.id, e.target.value)}
                    >
                      <StatusOptions statuses={statuses} currentStatus={c.status} />
                    </select>
                  </td>
                  <td className="col-prods">
                    <ProductTags
                      productKeys={c.products}
                      products={products}
                      showEmptyDash
                      maxVisible={1}
                    />
                  </td>
                  <td className="col-actions">
                    <div className="row-actions">
                      <button
                        type="button"
                        className="icon-btn btn-wa"
                        disabled={waDisabled}
                        title={c.phone ? "שלח וואטסאפ" : "אין טלפון"}
                        aria-label={`שלח וואטסאפ ל-${c.full_name}`}
                        onClick={() => onSendWhatsapp(c.id)}
                      >
                        <Icon name="whatsapp" size={16} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn btn-mail"
                        disabled={!c.email}
                        title={c.email ? `תצוגה מקדימה ושליחת מייל ל-${c.email}` : "אין אימייל"}
                        aria-label={`שלח מייל ל-${c.full_name}`}
                        onClick={() => onSendEmail(c.id)}
                      >
                        <Icon name="mail" size={16} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        title="פתח כרטיס לקוח"
                        aria-label={`פתח כרטיס לקוח של ${c.full_name}`}
                        onClick={() => onEditCustomer(c)}
                      >
                        <Icon name="panel-open" size={15} />
                      </button>
                    </div>
                  </td>
                </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <div className="mobile-cards">
        {customers.length === 0 ? (
          <div className="no-results-card">
            <div className="no-results-box">
              <span>לא נמצאו לקוחות התואמים לסינון</span>
              {hasActiveFilters && onClearFilters && (
                <button type="button" className="ghost" onClick={onClearFilters}>
                  הצג את כל הלקוחות
                </button>
              )}
            </div>
          </div>
        ) : (
          customers.map((c) => {
            const urgency = nextContactUrgency(c.next_contact_date, todayIso);
            const location = [c.city, c.address].filter(Boolean).join(" · ");
            const phoneHref = c.phone.replace(/[^\d+]/g, "");
            const subMeta = [c.role, c.organization].filter(Boolean).join(" · ");
            const waDisabled = !c.phone || sendingWhatsappId === c.id;
            const toneClass = statusToneClass(c.status, statusLabelMap[c.status] ?? c.status);

            return (
              <article key={c.id} className={urgency ? `m-card ${urgency}` : "m-card"}>
                <div className="m-card-head">
                  <div className="m-card-title">
                    <button
                      type="button"
                      className="name-link m-name"
                      onClick={() => onEditCustomer(c)}
                    >
                      {c.full_name}
                    </button>
                    {subMeta && <div className="sub-meta">{subMeta}</div>}
                  </div>
                  <div className="m-card-date">
                    {c.next_contact_date && (
                      <NextContactBadge iso={c.next_contact_date} todayIso={todayIso} />
                    )}
                  </div>
                </div>

                <div className="m-card-meta">
                  <select
                    className={`status-inline${toneClass ? ` ${toneClass}` : ""}`}
                    aria-label={`סטטוס עבור ${c.full_name}`}
                    value={c.status}
                    onChange={(e) => onStatusChange(c.id, e.target.value)}
                  >
                    <StatusOptions statuses={statuses} currentStatus={c.status} />
                  </select>
                  {c.phone && (
                    <span className="m-meta-item">
                      <Icon name="phone" size={13} />
                      <span dir="ltr">{c.phone}</span>
                    </span>
                  )}
                  {location && (
                    <span className="m-meta-item">
                      <Icon name="map-pin" size={13} />
                      <span>{location}</span>
                    </span>
                  )}
                  {c.email && (
                    <span className="m-meta-item m-email">
                      <Icon name="mail" size={13} />
                      <span className="m-email-text" dir="ltr">
                        {c.email}
                      </span>
                    </span>
                  )}
                  {c.id_number && (
                    <span className="m-meta-item">
                      <span>ת&quot;ז/ח&quot;פ:</span>
                      <span dir="ltr">{c.id_number}</span>
                    </span>
                  )}
                </div>

                <ProductTags productKeys={c.products} products={products} />

                {c.notes && <div className="m-notes">{c.notes}</div>}

                <div className="m-card-actions">
                  {c.phone && (
                    <a
                      className="m-act-btn btn-call"
                      href={`tel:${phoneHref}`}
                      aria-label={`התקשר אל ${c.full_name}`}
                    >
                      <Icon name="phone" size={15} />
                      <span>התקשר</span>
                    </a>
                  )}
                  <button
                    type="button"
                    className="m-act-btn btn-wa"
                    disabled={waDisabled}
                    aria-label={`שלח וואטסאפ ל-${c.full_name}`}
                    onClick={() => onSendWhatsapp(c.id)}
                  >
                    <Icon name="whatsapp" size={15} />
                    <span>וואטסאפ</span>
                  </button>
                  <button
                    type="button"
                    className="m-act-btn btn-mail"
                    disabled={!c.email}
                    aria-label={`שלח מייל ל-${c.full_name}`}
                    onClick={() => onSendEmail(c.id)}
                  >
                    <Icon name="mail" size={15} />
                    <span>מייל</span>
                  </button>
                  <button
                    type="button"
                    className="m-act-btn btn-edit"
                    aria-label={`פתח כרטיס לקוח של ${c.full_name}`}
                    onClick={() => onEditCustomer(c)}
                  >
                    <Icon name="panel-open" size={15} />
                    <span>כרטיס</span>
                  </button>
                </div>
              </article>
            );
          })
        )}
      </div>
    </main>
  );
}
