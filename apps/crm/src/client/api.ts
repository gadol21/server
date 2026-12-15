import { renderIcon } from "./icons.js";

export function qs<T extends HTMLElement = HTMLElement>(selector: string): T {
  const el = document.querySelector<T>(selector);
  if (!el) throw new Error(`Missing element: ${selector}`);
  return el;
}

export function esc(s: unknown): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) => {
    switch (c) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      case "'":
        return "&#39;";
      default:
        return c;
    }
  });
}

export function serverDown(): never {
  throw new Error("אין חיבור לשרת. בדוק את חיבור האינטרנט ונסה לרענן את הדף");
}

export async function api<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  }).catch(serverDown);

  const contentType = res.headers.get("content-type") || "";
  if (!contentType.includes("application/json")) {
    if (res.status === 401 || res.status === 403 || res.redirected) {
      throw new Error("פג תוקף ההתחברות. רענן את הדף כדי להתחבר מחדש");
    }
    throw new Error(`תגובה לא צפויה מהשרת (${res.status})`);
  }

  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || "שגיאה");
  }
  return data;
}

export type ToastVariant = "default" | "success";

let toastTimer: number | undefined;
export function toast(msg: string, variant?: ToastVariant): void {
  const t = qs("#toast");
  const isSuccess = variant === "success" || (variant === undefined && msg.includes("✓"));
  const cleanMsg = isSuccess ? msg.replace(/\s*✓\s*/g, " ").replace(/\s{2,}/g, " ").trim() : msg;
  t.classList.toggle("toast-success", isSuccess);
  t.innerHTML = isSuccess
    ? `${renderIcon("check-circle", { size: 16, className: "toast-icon" })}<span>${esc(cleanMsg)}</span>`
    : `<span>${esc(cleanMsg)}</span>`;
  t.classList.add("show");
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => t.classList.remove("show"), 3200);
}
