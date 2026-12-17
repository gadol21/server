import { isManualActivityKind, type ManualActivityKind } from "../shared/types.js";

export interface TimelineDraft {
  kind: ManualActivityKind;
  content: string;
  amountIls: string;
  nextContactDate: string;
}

function draftKey(customerId: number): string {
  return `crm:timeline-draft:${customerId}`;
}

export function loadTimelineDraft(customerId: number): TimelineDraft | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(draftKey(customerId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<TimelineDraft> | null;
    if (!parsed || typeof parsed !== "object") return null;

    const kind: ManualActivityKind =
      typeof parsed.kind === "string" && isManualActivityKind(parsed.kind) ? parsed.kind : "note";
    const content = typeof parsed.content === "string" ? parsed.content : "";
    const amountIls = typeof parsed.amountIls === "string" ? parsed.amountIls : "";
    const nextContactDate = typeof parsed.nextContactDate === "string" ? parsed.nextContactDate : "";

    if (!content.trim() && !amountIls.trim() && !nextContactDate) {
      window.sessionStorage.removeItem(draftKey(customerId));
      return null;
    }

    return { kind, content, amountIls, nextContactDate };
  } catch {
    return null;
  }
}

export function saveTimelineDraft(customerId: number, draft: TimelineDraft): void {
  if (typeof window === "undefined") return;
  try {
    if (!draft.content.trim() && !draft.amountIls.trim() && !draft.nextContactDate) {
      window.sessionStorage.removeItem(draftKey(customerId));
      return;
    }
    window.sessionStorage.setItem(draftKey(customerId), JSON.stringify(draft));
  } catch {
    // Ignore storage quota or restricted-context errors
  }
}

export function clearTimelineDraft(customerId: number): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(draftKey(customerId));
  } catch {
    // Ignore storage access errors
  }
}
