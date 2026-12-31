/**
 * Tracks currently open native modal `<dialog>` elements in top-layer open order.
 *
 * When a `<dialog>` is opened via `showModal()`, the browser makes everything outside
 * that active modal `<dialog>` inert — including top-layer popovers rendered as
 * siblings outside the dialog. Portal consumers (such as `ToastProvider`) subscribe
 * to the topmost open modal so their UI mounts inside it and stays interactive.
 */

const openModals: HTMLDialogElement[] = [];
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function registerOpenModal(dialog: HTMLDialogElement): void {
  const existingIdx = openModals.indexOf(dialog);
  if (existingIdx !== -1) {
    if (existingIdx === openModals.length - 1) return;
    openModals.splice(existingIdx, 1);
  }
  openModals.push(dialog);
  notify();
}

export function unregisterOpenModal(dialog: HTMLDialogElement): void {
  const idx = openModals.indexOf(dialog);
  if (idx === -1) return;
  openModals.splice(idx, 1);
  notify();
}

export function getTopOpenModal(): HTMLDialogElement | null {
  for (let i = openModals.length - 1; i >= 0; i -= 1) {
    const dlg = openModals[i];
    if (dlg && dlg.isConnected && (dlg.open || dlg.hasAttribute("open"))) {
      return dlg;
    }
  }
  return null;
}

export function subscribeOpenModals(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
