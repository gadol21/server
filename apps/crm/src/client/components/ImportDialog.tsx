import { useEffect, useId, useRef, useState, type DragEvent, type FormEvent } from "react";
import type {
  ImportCommitResponse,
  ImportField,
  ImportPreviewResponse,
  ImportStartResponse,
} from "../../shared/types.js";
import { api, getErrorMessage, uploadImportFile } from "../api.js";
import { Icon } from "./Icon.js";
import { ModalDialog } from "./ModalDialog.js";
import { useToast } from "./Toast.js";

export interface ImportDialogProps {
  open: boolean;
  products?: Record<string, { title: string }>;
  onClose: () => void;
  onCommitted: () => Promise<void>;
  onFilterNeedsReview?: () => void;
}

type ImportStep = 1 | 2 | 3;

const IMPORT_STEPS: ReadonlyArray<{ step: ImportStep; label: string }> = [
  { step: 1, label: "בחירת קובץ" },
  { step: 2, label: "בדיקה והתאמה" },
  { step: 3, label: "סיכום" },
];

export function ImportDialog({
  open,
  products = {},
  onClose,
  onCommitted,
  onFilterNeedsReview,
}: ImportDialogProps) {
  const titleId = useId();
  const toast = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [step, setStep] = useState<ImportStep>(1);
  const [urlInput, setUrlInput] = useState("");
  const [loadingUrl, setLoadingUrl] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ text: string; isError: boolean }>({
    text: "",
    isError: false,
  });
  const [dragOver, setDragOver] = useState(false);
  const [importData, setImportData] = useState<ImportStartResponse | null>(null);
  const [selectedTables, setSelectedTables] = useState<boolean[]>([]);
  const [committing, setCommitting] = useState(false);
  const [commitResult, setCommitResult] = useState<ImportCommitResponse | null>(null);

  useEffect(() => {
    if (!open) return;
    setStep(1);
    setLoadingUrl(false);
    setStatusMsg({ text: "", isError: false });
    setDragOver(false);
    setImportData(null);
    setSelectedTables([]);
    setCommitting(false);
    setCommitResult(null);
  }, [open]);

  // Prevent browser from opening dropped files outside the drop zone while dialog is open.
  useEffect(() => {
    if (!open) return;
    const preventFileDrop = (e: globalThis.DragEvent) => {
      if (e.dataTransfer?.types.includes("Files")) {
        e.preventDefault();
      }
    };
    document.addEventListener("dragover", preventFileDrop);
    document.addEventListener("drop", preventFileDrop);
    return () => {
      document.removeEventListener("dragover", preventFileDrop);
      document.removeEventListener("drop", preventFileDrop);
    };
  }, [open]);

  const startReview = (data: ImportStartResponse) => {
    setImportData(data);
    setSelectedTables(data.tables.map((t) => t.valid_count > 0));
    setStep(2);
  };

  const handleFileUpload = async (file: File) => {
    setStatusMsg({ text: `קורא את ${file.name}…`, isError: false });
    try {
      const data = await uploadImportFile(file);
      startReview(data);
    } catch (err) {
      setStatusMsg({ text: getErrorMessage(err), isError: true });
    }
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  };

  const handleUrlSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!urlInput.trim() || loadingUrl) return;
    setLoadingUrl(true);
    setStatusMsg({ text: "טוען מגוגל…", isError: false });
    try {
      const data = await api<ImportStartResponse>("POST", "/api/import/url", {
        url: urlInput,
      });
      startReview(data);
    } catch (err) {
      setStatusMsg({ text: getErrorMessage(err), isError: true });
    } finally {
      setLoadingUrl(false);
    }
  };

  const handleFieldMappingChange = async (
    tableIndex: number,
    colIndex: number,
    nextField: ImportField,
  ) => {
    if (!importData) return;
    const targetTable = importData.tables.find((t) => t.index === tableIndex);
    if (!targetTable) return;
    const nextFields = targetTable.fields.map((f, idx) =>
      idx === colIndex ? nextField : f,
    );

    try {
      const res = await api<ImportPreviewResponse>("POST", "/api/import/preview", {
        import_id: importData.import_id,
        fields: { [tableIndex]: nextFields },
      });
      setImportData((prev) => (prev ? { ...prev, tables: res.tables } : prev));
      setSelectedTables((prev) => {
        const next = [...prev];
        next[tableIndex] = (res.tables[tableIndex]?.valid_count ?? 0) > 0;
        return next;
      });
    } catch (err) {
      toast(getErrorMessage(err), "error");
    }
  };

  const handleCommit = async () => {
    if (!importData || committing) return;
    const tables = importData.tables
      .map((t) => t.index)
      .filter((i) => selectedTables[i]);
    setCommitting(true);
    try {
      const res = await api<ImportCommitResponse>("POST", "/api/import/commit", {
        import_id: importData.import_id,
        tables,
      });
      setCommitResult(res);
      setStep(3);
      await onCommitted();
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setCommitting(false);
    }
  };

  const handleDropZoneDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(true);
  };

  const handleDropZoneDragLeave = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
  };

  const handleDropZoneDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files[0];
    if (file) void handleFileUpload(file);
  };

  const totalSelectedRows =
    importData?.tables.reduce(
      (sum, t) => sum + (selectedTables[t.index] ? t.valid_count : 0),
      0,
    ) ?? 0;

  return (
    <ModalDialog
      id="importDlg"
      className={step === 2 ? "wide" : undefined}
      open={open}
      onClose={onClose}
      labelledBy={titleId}
    >
      <div className="dlg-form">
        <div className="dlg-head">
          <h2 id={titleId}>ייבוא לקוחות מקובץ</h2>
          <button
            type="button"
            className="icon-close"
            aria-label="סגור ייבוא"
            onClick={onClose}
          >
            <Icon name="x" size={18} />
          </button>
        </div>

        <ol className="import-stepper" aria-label="שלבי הייבוא">
          {IMPORT_STEPS.map((item) => {
            const isCurrent = step === item.step;
            const isDone = step > item.step;
            return (
              <li
                key={item.step}
                className={`imp-step${isCurrent ? " active" : ""}${isDone ? " done" : ""}`}
                aria-current={isCurrent ? "step" : undefined}
              >
                <span className="imp-step-num" aria-hidden="true">
                  {item.step}
                </span>
                <span className="imp-step-label">{item.label}</span>
              </li>
            );
          })}
        </ol>

        <div className="dlg-scroll">
          {step === 1 && (
            <div id="impStep1">
              <p className="imp-lead">הקובץ נבדק קודם בתצוגה מקדימה — שום דבר לא נשמר לפני האישור שלך.</p>
              <div
                id="dropZone"
                className={dragOver ? "over" : undefined}
                onClick={(e) => {
                  const target = e.target as HTMLElement | null;
                  if (target?.closest("button, input, a")) return;
                  fileInputRef.current?.click();
                }}
                onDragEnter={handleDropZoneDragOver}
                onDragOver={handleDropZoneDragOver}
                onDragLeave={handleDropZoneDragLeave}
                onDrop={handleDropZoneDrop}
              >
                <div className="dz-icon">
                  <span className="icon-slot">
                    <Icon name="file-up" size={28} />
                  </span>
                </div>
                <div>
                  <b>גרור לכאן קובץ</b> או{" "}
                  <button
                    type="button"
                    id="pickBtn"
                    className="link"
                    onClick={() => fileInputRef.current?.click()}
                  >
                    בחר קובץ
                  </button>
                </div>
                <small>Excel (xlsx) · CSV · Word (docx)</small>
                <input
                  ref={fileInputRef}
                  id="fileInput"
                  type="file"
                  aria-label="בחר קובץ לייבוא"
                  accept=".xlsx,.xls,.csv,.docx,.doc"
                  hidden
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void handleFileUpload(file);
                  }}
                />
              </div>

              <div className="or">או הדבק קישור ל-Google Sheets / Docs</div>
              <form id="urlForm" className="urlrow" onSubmit={(e) => void handleUrlSubmit(e)}>
                <input
                  id="urlInput"
                  type="url"
                  dir="ltr"
                  aria-label="קישור ל-Google Sheets או Docs"
                  placeholder="https://docs.google.com/spreadsheets/d/…"
                  required
                  value={urlInput}
                  onChange={(e) => setUrlInput(e.target.value)}
                />
                <button
                  type="submit"
                  className="primary"
                  disabled={!urlInput.trim() || loadingUrl}
                >
                  {loadingUrl ? "טוען…" : "טען"}
                </button>
              </form>
              <small className="hint">ב-Google: שיתוף ← &quot;כל מי שיש לו את הקישור&quot; ← צופה</small>
              <p id="impMsg" className={`imp-msg${statusMsg.isError ? " err" : ""}`}>
                {statusMsg.text}
              </p>
            </div>
          )}

          {step === 2 && importData && (
            <div id="impStep2">
              <p className="imp-sum">
                מקור: <b>{importData.source}</b> ·{" "}
                {importData.tables.length === 1
                  ? "נמצאה טבלה אחת"
                  : `נמצאו ${importData.tables.length} טבלאות`}
                . בדוק שהעמודות זוהו נכון (אפשר לשנות בתפריטים), ואשר.
              </p>

              {importData.tables.map((t) => (
                <section key={t.index} className="imp-table">
                  <header>
                    <label>
                      <input
                        type="checkbox"
                        className="imp-use"
                        checked={Boolean(selectedTables[t.index])}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setSelectedTables((prev) => {
                            const next = [...prev];
                            next[t.index] = checked;
                            return next;
                          });
                        }}
                      />{" "}
                      <b>{t.name}</b>
                    </label>
                    <span className="imp-stats">
                      {t.valid_count} מתוך {t.row_count} שורות תקינות
                      {t.needs_review > 0 && (
                        <>
                          {" · "}
                          <span className="warn">{t.needs_review} לסיווג ידני</span>
                        </>
                      )}
                      {t.warning_count > 0 && ` · ${t.warning_count} עם אזהרות`}
                      {!t.has_header && " · לא נמצאה שורת כותרות"}
                    </span>
                  </header>

                  <div className="map-grid">
                    {t.headers.map((header, colIdx) => {
                      const field = t.fields[colIdx] ?? "ignore";
                      return (
                        <div
                          key={colIdx}
                          className={`map-cell${field === "ignore" ? " dim" : ""}`}
                        >
                          <div className="map-head" title={header}>
                            {header}
                          </div>
                          <select
                            className="map-sel"
                            aria-label={`מיפוי עמודה ${header}`}
                            value={field}
                            onChange={(e) =>
                              void handleFieldMappingChange(
                                t.index,
                                colIdx,
                                e.target.value as ImportField,
                              )
                            }
                          >
                            {Object.entries(importData.field_labels).map(([k, label]) => (
                              <option key={k} value={k}>
                                {label}
                              </option>
                            ))}
                          </select>
                          <small>{t.detail[colIdx]?.reason ?? ""}</small>
                        </div>
                      );
                    })}
                  </div>

                  <div className="prev-wrap">
                    <table className="prev">
                      <thead>
                        <tr>
                          <th scope="col">שורה</th>
                          <th scope="col">שם</th>
                          <th scope="col">ארגון</th>
                          <th scope="col">טלפון</th>
                          <th scope="col">אימייל</th>
                          <th scope="col">עיר</th>
                          <th scope="col">קטגוריה</th>
                          <th scope="col">הערות המערכת</th>
                        </tr>
                      </thead>
                      <tbody>
                        {t.preview.length === 0 ? (
                          <tr>
                            <td colSpan={8}>אין שורות תקינות. בדוק את המיפוי למעלה.</td>
                          </tr>
                        ) : (
                          t.preview.map((p) => (
                            <tr key={p.row}>
                              <td>{p.row}</td>
                              <td>
                                <b>{p.full_name}</b>
                              </td>
                              <td>{p.organization}</td>
                              <td>{p.phone ? <span dir="ltr">{p.phone}</span> : "—"}</td>
                              <td>{p.email ? <span dir="ltr">{p.email}</span> : "—"}</td>
                              <td>{p.city || "—"}</td>
                              <td>
                                <span className={`badge${p.needs_review ? " review" : ""}`}>
                                  {p.product_title}
                                </span>
                                {p.matched.length > 0 && (
                                  <>
                                    <br />
                                    <small>זוהה: {p.matched.join(", ")}</small>
                                  </>
                                )}
                              </td>
                              <td className="warn">{p.warnings.join(" · ")}</td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>

                  {t.skipped_count > 0 && (
                    <div className="imp-skipped">
                      {t.skipped_count} שורות ידולגו:{" "}
                      {t.skipped.map((s) => `שורה ${s.row} (${s.reason})`).join(", ")}
                      {t.skipped_count > t.skipped.length ? "…" : ""}
                    </div>
                  )}
                </section>
              ))}
            </div>
          )}

          {step === 3 && commitResult && (
            <div id="impStep3">
              <div className="res-grid">
                <div className="res ok">
                  <b>{commitResult.created}</b>כרטיסים חדשים
                </div>
                <div className="res">
                  <b>{commitResult.updated}</b>עודכנו (כפילויות)
                </div>
                <div className="res">
                  <b>{commitResult.unchanged}</b>ללא שינוי
                </div>
                <div className={`res${commitResult.skipped.length > 0 ? " bad" : ""}`}>
                  <b>{commitResult.skipped.length}</b>שורות דולגו
                </div>
              </div>

              <p>הכרטיסים החדשים נוספו לטבלת הלקוחות ומוכנים לשליחת וואטסאפ או מייל.</p>

              {Object.keys(commitResult.by_product).length > 0 && (
                <ul className="res-list">
                  {Object.entries(commitResult.by_product).map(([k, count]) => (
                    <li key={k}>
                      {products[k]?.title ?? k}: {count}
                    </li>
                  ))}
                </ul>
              )}

              {commitResult.needs_review > 0 && (
                <div className="imp-review-callout">
                  <p className="warn">
                    {commitResult.needs_review} כרטיסים סומנו &quot;כללי – נדרש סיווג ידני&quot;.
                  </p>
                  {onFilterNeedsReview && (
                    <button
                      type="button"
                      className="ghost"
                      onClick={() => onFilterNeedsReview()}
                    >
                      הצג לקוחות שדורשים סיווג
                    </button>
                  )}
                </div>
              )}

              {commitResult.warnings > 0 && (
                <p>
                  {commitResult.warnings} שורות עם טלפון/אימייל לא תקין. הערכים נשמרו בהערות
                  הכרטיס.
                </p>
              )}

              {commitResult.skipped.length > 0 && (
                <details>
                  <summary>שורות שדולגו</summary>
                  {commitResult.skipped.slice(0, 30).map((s, idx) => (
                    <div key={`${s.table ?? ""}-${s.row}-${idx}`}>
                      {s.table ?? ""} · שורה {s.row}: {s.reason}
                    </div>
                  ))}
                </details>
              )}
            </div>
          )}
        </div>

        <div className="dlg-actions" id="impActions">
          {step === 2 && (
            <button
              type="button"
              className="ghost"
              disabled={committing}
              onClick={() => {
                setStep(1);
                setStatusMsg({ text: "", isError: false });
              }}
            >
              חזור לבחירת קובץ
            </button>
          )}
          <div className="spacer" />
          <button type="button" id="impCancel" className="ghost" onClick={onClose}>
            {step === 3 ? "סגור" : "ביטול"}
          </button>
          {step === 2 && (
            <button
              type="button"
              id="impCommit"
              className="primary"
              disabled={totalSelectedRows === 0 || committing}
              onClick={() => void handleCommit()}
            >
              {committing ? "מייבא…" : `המר וצור ${totalSelectedRows} כרטיסי לקוח`}
            </button>
          )}
        </div>
      </div>
    </ModalDialog>
  );
}
