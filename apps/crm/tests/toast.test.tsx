// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ModalDialog } from "../src/client/components/ModalDialog.js";
import { ToastProvider, useToast } from "../src/client/components/Toast.js";

afterEach(() => {
  cleanup();
});

function NestedModalHarness({
  onOuterClose,
  onInnerClose,
  onUndo,
}: {
  onOuterClose?: () => void;
  onInnerClose?: () => void;
  onUndo?: () => void;
}) {
  const toast = useToast();
  const [outerOpen, setOuterOpen] = useState(false);
  const [innerOpen, setInnerOpen] = useState(false);

  return (
    <div>
      <button type="button" onClick={() => toast("הודעה ראשית", "error")}>
        show-root-toast
      </button>
      <button type="button" onClick={() => setOuterOpen(true)}>
        open-outer
      </button>

      <ModalDialog
        id="outerModal"
        open={outerOpen}
        onClose={() => {
          setOuterOpen(false);
          onOuterClose?.();
        }}
        labelledBy="outerTitle"
      >
        <h2 id="outerTitle">Outer</h2>
        <button
          type="button"
          onClick={() => toast("שגיאה בדיאלוג חיצוני", "error")}
        >
          show-outer-error
        </button>
        <button
          type="button"
          onClick={() =>
            toast("פעולה בוצעה", "success", {
              label: "בטל",
              onClick: () => {
                onUndo?.();
              },
            })
          }
        >
          show-outer-undo
        </button>
        <button type="button" onClick={() => setInnerOpen(true)}>
          open-inner
        </button>
        <button type="button" onClick={() => setOuterOpen(false)}>
          close-outer
        </button>
      </ModalDialog>

      <ModalDialog
        id="innerModal"
        open={innerOpen}
        onClose={() => {
          setInnerOpen(false);
          onInnerClose?.();
        }}
        labelledBy="innerTitle"
      >
        <h2 id="innerTitle">Inner</h2>
        <button
          type="button"
          onClick={() => toast("שגיאה בדיאלוג פנימי", "error")}
        >
          show-inner-error
        </button>
        <button type="button" onClick={() => setInnerOpen(false)}>
          close-inner
        </button>
      </ModalDialog>
    </div>
  );
}

describe("ToastProvider modal-layer interactivity", () => {
  it("portals #toast into the topmost open modal dialog so close and action buttons stay non-inert", async () => {
    const user = userEvent.setup();
    const onOuterClose = vi.fn();
    const onInnerClose = vi.fn();
    const onUndo = vi.fn();

    render(
      <ToastProvider>
        <NestedModalHarness
          onOuterClose={onOuterClose}
          onInnerClose={onInnerClose}
          onUndo={onUndo}
        />
      </ToastProvider>,
    );

    const outerDlg = document.getElementById("outerModal") as HTMLDialogElement;
    const innerDlg = document.getElementById("innerModal") as HTMLDialogElement;

    // With no modal open, #toast lives outside dialogs and dismisses cleanly
    await user.click(screen.getByRole("button", { name: "show-root-toast" }));
    let toastEl = document.getElementById("toast")!;
    expect(outerDlg.contains(toastEl)).toBe(false);
    expect(toastEl.classList.contains("show")).toBe(true);
    await user.click(within(toastEl).getByRole("button", { name: "סגור הודעה" }));
    expect(toastEl.classList.contains("show")).toBe(false);

    // Open outer modal: #toast portals into outerDlg so it is not inert
    await user.click(screen.getByRole("button", { name: "open-outer" }));
    await user.click(screen.getByRole("button", { name: "show-outer-error" }));
    toastEl = document.getElementById("toast")!;
    expect(outerDlg.contains(toastEl)).toBe(true);
    expect(toastEl.getAttribute("role")).toBe("alert");

    // Clicking X dismisses the error toast without closing the modal
    await user.click(within(toastEl).getByRole("button", { name: "סגור הודעה" }));
    expect(toastEl.classList.contains("show")).toBe(false);
    expect(toastEl.getAttribute("role")).toBe("status");
    expect(onOuterClose).not.toHaveBeenCalled();

    // Action button inside modal toast fires and dismisses
    await user.click(screen.getByRole("button", { name: "show-outer-undo" }));
    await user.click(within(toastEl).getByRole("button", { name: "בטל" }));
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(toastEl.classList.contains("show")).toBe(false);

    // Open nested inner modal: #toast moves to innerDlg (topmost active modal)
    await user.click(screen.getByRole("button", { name: "open-inner" }));
    await user.click(screen.getByRole("button", { name: "show-inner-error" }));
    toastEl = document.getElementById("toast")!;
    expect(innerDlg.contains(toastEl)).toBe(true);
    expect(outerDlg.contains(toastEl)).toBe(false);
    expect(toastEl.classList.contains("show")).toBe(true);

    // Closing inner modal while toast is visible moves #toast back to outerDlg and keeps it visible
    await user.click(screen.getByRole("button", { name: "close-inner" }));
    toastEl = document.getElementById("toast")!;
    expect(outerDlg.contains(toastEl)).toBe(true);
    expect(toastEl.classList.contains("show")).toBe(true);

    // Closing outer modal returns #toast to document root and keeps it dismissible
    await user.click(screen.getByRole("button", { name: "close-outer" }));
    toastEl = document.getElementById("toast")!;
    expect(outerDlg.contains(toastEl)).toBe(false);
    expect(innerDlg.contains(toastEl)).toBe(false);
    expect(toastEl.classList.contains("show")).toBe(true);
    await user.click(within(toastEl).getByRole("button", { name: "סגור הודעה" }));
    expect(toastEl.classList.contains("show")).toBe(false);
    expect(onInnerClose).not.toHaveBeenCalled();
  });

  it("re-invokes showPopover when moving an active toast across modal boundaries", async () => {
    const user = userEvent.setup();
    const showPopover = vi.fn();
    const hidePopover = vi.fn();

    const proto = HTMLElement.prototype as unknown as {
      showPopover?: () => void;
      hidePopover?: () => void;
    };
    const origShow = proto.showPopover;
    const origHide = proto.hidePopover;
    proto.showPopover = showPopover;
    proto.hidePopover = hidePopover;

    try {
      render(
        <ToastProvider>
          <NestedModalHarness />
        </ToastProvider>,
      );

      await user.click(screen.getByRole("button", { name: "open-outer" }));
      await user.click(screen.getByRole("button", { name: "show-outer-error" }));
      expect(showPopover).toHaveBeenCalledTimes(1);

      // Opening nested modal reparents #toast, so showPopover is called again to stay in top layer
      await user.click(screen.getByRole("button", { name: "open-inner" }));
      expect(showPopover).toHaveBeenCalledTimes(2);

      // Closing inner modal reparents #toast back to outer modal, re-promoting it to top layer
      await user.click(screen.getByRole("button", { name: "close-inner" }));
      expect(showPopover).toHaveBeenCalledTimes(3);
    } finally {
      if (origShow === undefined) {
        Reflect.deleteProperty(proto, "showPopover");
      } else {
        proto.showPopover = origShow;
      }
      if (origHide === undefined) {
        Reflect.deleteProperty(proto, "hidePopover");
      } else {
        proto.hidePopover = origHide;
      }
    }
  });
});
