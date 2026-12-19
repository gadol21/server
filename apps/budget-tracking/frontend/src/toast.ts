import { render } from "./render";
import { state } from "./state";

let toastTimer: ReturnType<typeof setTimeout> | undefined;

/** Show a lightweight floating status or undo toast above the bottom navigation bar. */
export function showToast(message: string, opts?: { actionLabel?: string; onAction?: () => void; durationMs?: number }) {
  clearTimeout(toastTimer);
  state.toast = { message, actionLabel: opts?.actionLabel, onAction: opts?.onAction };
  render();
  toastTimer = setTimeout(() => {
    state.toast = null;
    toastTimer = undefined;
    render();
  }, opts?.durationMs ?? 5000);
}

export function clearToast() {
  clearTimeout(toastTimer);
  toastTimer = undefined;
  if (state.toast) {
    state.toast = null;
    render();
  }
}

interface PendingDelete {
  id: number;
  timer: ReturnType<typeof setTimeout>;
  commit: () => Promise<void>;
}

let pendingDelete: PendingDelete | undefined;

async function commitDelete(entry: PendingDelete) {
  clearTimeout(entry.timer);
  if (pendingDelete === entry) pendingDelete = undefined;
  try {
    await entry.commit();
  } catch (e) {
    state.pendingDeleteIds.delete(entry.id);
    state.screenError = {
      message: `מחיקת התנועה נכשלה: ${e instanceof Error ? e.message : String(e)}`,
      retry: () => void commitDelete(entry),
    };
    render();
    return;
  }
  state.pendingDeleteIds.delete(entry.id);
  render();
}

/**
 * Optimistically hide a transaction for 5 seconds with an Undo toast before committing the delete.
 * Rapid deletes commit the earlier item immediately so no deletion is ever dropped.
 */
export function scheduleTransactionDelete(id: number, label: string, commit: () => Promise<void>, undoMs = 5000) {
  if (pendingDelete) void commitDelete(pendingDelete);
  state.pendingDeleteIds.add(id);
  const entry: PendingDelete = {
    id,
    commit,
    timer: setTimeout(() => void commitDelete(entry), undoMs),
  };
  pendingDelete = entry;
  showToast(label, {
    durationMs: undoMs,
    actionLabel: "ביטול",
    onAction: () => {
      clearTimeout(entry.timer);
      if (pendingDelete === entry) pendingDelete = undefined;
      state.pendingDeleteIds.delete(id);
      clearToast();
      render();
    },
  });
}

/** Flush any pending delete if the tab is backgrounded or closed before the Undo timer expires. */
export function flushPendingDelete() {
  if (pendingDelete) void commitDelete(pendingDelete);
}

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", flushPendingDelete);
}
