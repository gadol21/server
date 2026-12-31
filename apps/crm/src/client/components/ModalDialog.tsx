import { useEffect, useRef, type PointerEvent, type ReactNode } from "react";
import { registerOpenModal, unregisterOpenModal } from "../modalStack.js";

export interface ModalDialogProps {
  id?: string;
  open: boolean;
  onClose: () => void;
  labelledBy: string;
  className?: string;
  closeOnBackdrop?: boolean;
  children: ReactNode;
}

function isOutsideDialog(clientX: number, clientY: number, dlg: HTMLDialogElement): boolean {
  const r = dlg.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) return false;
  return clientX < r.left || clientX > r.right || clientY < r.top || clientY > r.bottom;
}

/**
 * Native <dialog> modal wrapper.
 * Syncs React `open` state with `showModal()` / `close()` so the browser manages
 * top-layer stacking, focus containment, inert background, and Esc dismissal.
 */
export function ModalDialog({
  id,
  open,
  onClose,
  labelledBy,
  className,
  closeOnBackdrop = true,
  children,
}: ModalDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const pressedOutsideRef = useRef(false);

  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;

    if (open) {
      if (!dlg.open) {
        if (typeof dlg.showModal === "function") {
          dlg.showModal();
        } else {
          dlg.setAttribute("open", "");
        }
      }
      registerOpenModal(dlg);
      return () => {
        unregisterOpenModal(dlg);
      };
    } else if (dlg.open) {
      if (typeof dlg.close === "function") {
        dlg.close();
      } else {
        dlg.removeAttribute("open");
      }
    }
    unregisterOpenModal(dlg);
  }, [open]);

  const handlePointerDown = (e: PointerEvent<HTMLDialogElement>) => {
    const dlg = ref.current;
    if (!dlg || !closeOnBackdrop) {
      pressedOutsideRef.current = false;
      return;
    }
    pressedOutsideRef.current =
      e.target === dlg && isOutsideDialog(e.clientX, e.clientY, dlg);
  };

  return (
    <dialog
      ref={ref}
      id={id}
      className={className}
      aria-labelledby={labelledBy}
      onCancel={(e) => {
        e.preventDefault();
        if (open) onClose();
      }}
      onPointerDown={handlePointerDown}
      onClick={(e) => {
        const dlg = ref.current;
        const wasPressedOutside = pressedOutsideRef.current;
        pressedOutsideRef.current = false;
        if (!closeOnBackdrop || !open || !dlg || e.target !== dlg) return;
        if (wasPressedOutside && isOutsideDialog(e.clientX, e.clientY, dlg)) {
          onClose();
        }
      }}
      onClose={() => {
        if (ref.current) unregisterOpenModal(ref.current);
        if (open) onClose();
      }}
    >
      {open ? children : null}
    </dialog>
  );
}
