import type { ImportStartResponse } from "../shared/types.js";

export class AuthRequiredError extends Error {
  constructor() {
    super("פג תוקף ההתחברות. רענן את הדף כדי להתחבר מחדש");
    this.name = "AuthRequiredError";
  }
}

export function serverDown(): never {
  throw new Error("אין חיבור לשרת. בדוק את חיבור האינטרנט ונסה לרענן את הדף");
}

export function getErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function parseJsonResponse<T>(res: Response): Promise<T> {
  if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) {
    throw new AuthRequiredError();
  }
  const contentType = res.headers.get("content-type") || "";
  if (!contentType.includes("application/json")) {
    if (res.status === 401 || res.status === 403 || res.redirected) {
      throw new AuthRequiredError();
    }
    throw new Error(`תגובה לא צפויה מהשרת (${res.status})`);
  }

  let data: T & { error?: string };
  try {
    data = (await res.json()) as T & { error?: string };
  } catch {
    throw new Error(`שגיאה בפענוח תגובת השרת (${res.status})`);
  }
  if (!res.ok) {
    throw new Error(data.error || `שגיאת שרת (${res.status})`);
  }
  return data;
}

export async function api<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    redirect: "manual",
    headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  }).catch(serverDown);

  return parseJsonResponse<T>(res);
}

export async function uploadImportFile(file: File): Promise<ImportStartResponse> {
  const res = await fetch("/api/import/file", {
    method: "POST",
    redirect: "manual",
    headers: { "X-Filename": encodeURIComponent(file.name) },
    body: file,
  }).catch(serverDown);

  return parseJsonResponse<ImportStartResponse>(res);
}
