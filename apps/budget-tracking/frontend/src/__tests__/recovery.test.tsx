// @vitest-environment jsdom
import { cleanup, fireEvent, render as rtlRender, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { emptyProducts } from "../business";

let Delta: typeof import("../views/insights").Delta;
let businessDashboard: typeof import("../views/business").businessDashboard;

describe("business delta and overview accuracy (F17)", () => {
  beforeAll(async () => {
    document.body.innerHTML = '<div id="app"></div>';
    ({ Delta } = await import("../views/insights"));
    ({ businessDashboard } = await import("../views/business"));
  });

  afterEach(() => {
    cleanup();
  });

  it("shows a red negative delta when a loss deepens from negative base", () => {
    const { container } = rtlRender(<Delta cur={-62200} base={-7400} higherIsBad={false} />);
    const el = container.querySelector(".delta")!;
    expect(el.classList.contains("bad")).toBe(true);
    expect(el.textContent).toContain("-741%");
    expect(el.textContent).toContain("▼");
  });

  it("shows a green positive delta when a loss shrinks toward zero", () => {
    const { container } = rtlRender(<Delta cur={-7400} base={-62200} higherIsBad={false} />);
    const el = container.querySelector(".delta")!;
    expect(el.classList.contains("good")).toBe(true);
    expect(el.textContent).toContain("+88%");
    expect(el.textContent).toContain("▲");
  });

  it("labels the positive-only business donut explicitly when loss products exist and draws 0% bar for zero profit", () => {
    const cats = [
      { id: 1, name: "הכנסה", is_income: true, parent_id: null, from_paamonim: true, linked_to: null },
      { id: 2, name: "הוצאה", is_income: false, parent_id: null, from_paamonim: true, linked_to: null },
    ];
    const products = {
      ...emptyProducts(),
      products: [
        { id: 1, name: "כללי", is_general: true },
        { id: 2, name: "ייעוץ", is_general: false },
        { id: 3, name: "קורס", is_general: false },
      ],
      cat: new Map([[1, 2], [2, 1]]),
    };
    const txs = [
      { id: 1, date: "2026-12-05", amount_agorot: 585000, category_id: 1, payment_method_id: null, note: "", sync_state: "synced" },
      { id: 2, date: "2026-12-06", amount_agorot: -62150, category_id: 2, payment_method_id: null, note: "", sync_state: "synced" },
    ];
    const { container } = rtlRender(
      businessDashboard({
        txs,
        cats,
        products,
        period: { kind: "month", month: "2026-12" },
        view: { tab: "overview", scope: "all" },
        setView: () => {},
      }),
    );
    expect(container.textContent).toContain("רווחיים בלבד");
    const rows = [...container.querySelectorAll(".catsgrid .row")];
    const zeroRow = rows.find((r) => r.textContent?.includes("קורס"))!;
    const barFill = zeroRow.querySelector<HTMLElement>(".bar > span")!;
    expect(barFill.style.width).toBe("0%");
  });
});

describe("offline queue preservation (F2)", () => {
  it("preserves server-rejected items with error details instead of silently deleting them", async () => {
    vi.resetModules();
    const queue = [
      { qid: 1, tx: { date: "2026-12-10", amount_agorot: -5000, category_id: 1, payment_method_id: null, note: "bad" }, business: null },
      { qid: 2, tx: { date: "2026-12-11", amount_agorot: -2000, category_id: 1, payment_method_id: null, note: "ok" }, business: null },
    ];
    const dequeue = vi.fn(async () => {});
    const markQueueError = vi.fn(async () => {});

    vi.doMock("../offline", () => ({
      queuedList: vi.fn(async () => queue),
      dequeue,
      markQueueError,
      clearQueueError: vi.fn(async () => {}),
      clearAllQueueErrors: vi.fn(async () => {}),
      isNetworkError: (e: unknown) => e instanceof TypeError,
      loadSnapshot: vi.fn(async () => undefined),
      saveSnapshot: vi.fn(async () => {}),
      requestPersistence: () => {},
    }));
    vi.doMock("../render", () => ({ render: () => {} }));
    vi.doMock("../api", async (orig) => ({
      ...(await orig<typeof import("../api")>()),
      api: {
        addTransaction: vi
          .fn()
          .mockRejectedValueOnce(new Error("invalid category"))
          .mockResolvedValueOnce(99),
        tagTransactions: vi.fn(async () => {}),
      },
    }));

    const { flushQueue } = await import("../sync");
    await flushQueue();

    expect(markQueueError).toHaveBeenCalledWith(1, "invalid category");
    expect(dequeue).not.toHaveBeenCalledWith(1);
    expect(dequeue).toHaveBeenCalledWith(2);
  });

  it("stops flushing on AuthRequiredError without marking error or deleting the queued transaction", async () => {
    vi.resetModules();
    const queue = [{ qid: 3, tx: { date: "2026-12-12", amount_agorot: -3000, category_id: 1, payment_method_id: null, note: "auth" }, business: null }];
    const dequeue = vi.fn(async () => {});
    const markQueueError = vi.fn(async () => {});

    vi.doMock("../offline", () => ({
      queuedList: vi.fn(async () => queue),
      dequeue,
      markQueueError,
      clearQueueError: vi.fn(async () => {}),
      clearAllQueueErrors: vi.fn(async () => {}),
      isNetworkError: (e: unknown) => e instanceof TypeError,
      loadSnapshot: vi.fn(async () => undefined),
      saveSnapshot: vi.fn(async () => {}),
      requestPersistence: () => {},
    }));
    vi.doMock("../render", () => ({ render: () => {} }));
    const { AuthRequiredError } = await import("../api");
    vi.doMock("../api", async (orig) => ({
      ...(await orig<typeof import("../api")>()),
      api: {
        addTransaction: vi.fn().mockRejectedValueOnce(new AuthRequiredError()),
      },
    }));

    const { flushQueue } = await import("../sync");
    await flushQueue();

    expect(markQueueError).not.toHaveBeenCalled();
    expect(dequeue).not.toHaveBeenCalled();
  });
});

describe("confirm dialog and screen integration (F6, F7, F10)", () => {
  it("supports styled confirmDialog cancel and confirm flows", async () => {
    const { confirmDialog } = await import("../components/ConfirmDialog");
    const p1 = confirmDialog({ title: "מחיקת תנועה", body: "למחוק?", confirmLabel: "מחיקה", danger: true });
    const dlg1 = document.querySelector("dialog.confirm")!;
    expect(dlg1.textContent).toContain("מחיקת תנועה");
    fireEvent.click(within(dlg1 as HTMLElement).getByRole("button", { name: "ביטול" }));
    expect(await p1).toBe(false);

    const p2 = confirmDialog({ title: "מחיקת תנועה", body: "למחוק?", confirmLabel: "מחיקה", danger: true });
    const dlg2 = document.querySelector("dialog.confirm")!;
    const dangerBtn = within(dlg2 as HTMLElement).getByRole("button", { name: "מחיקה" });
    expect(dangerBtn.classList.contains("danger")).toBe(true);
    fireEvent.click(dangerBtn);
    expect(await p2).toBe(true);
    await waitFor(() => expect(document.querySelector("dialog.confirm")).toBeNull());
  });
});
