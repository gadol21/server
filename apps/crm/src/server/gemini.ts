import type { GeminiConfig } from "./config.js";

export interface GeminiInteractionStep {
  type?: string;
  content?: Array<{ type?: string; text?: string }>;
  error?: { message?: string };
}

export interface GeminiInteractionResponse {
  status?: string;
  error?: { message?: string };
  steps?: GeminiInteractionStep[];
}

export interface GeminiStructuredCallOptions {
  cfg: GeminiConfig;
  systemInstruction: string;
  input: string;
  responseSchema: Record<string, unknown>;
  thinkingLevel?: "minimal" | "low" | "medium" | "high";
  timeoutMs?: number;
  logPrefix?: string;
  fetchImpl?: typeof fetch;
}

export interface GeminiStructuredCallResult {
  text: string | null;
  error: string | null;
}

const GEMINI_INTERACTIONS_URL = "https://generativelanguage.googleapis.com/v1/interactions";
const GEMINI_API_REVISION = "2026-05-20";

export function extractInteractionOutputText(data: GeminiInteractionResponse): string | null {
  const steps = Array.isArray(data.steps) ? data.steps : [];
  let lastModelIdx = -1;
  for (let i = steps.length - 1; i >= 0; i--) {
    if (steps[i]?.type === "model_output") {
      lastModelIdx = i;
      break;
    }
  }
  if (lastModelIdx === -1) return null;
  let firstModelIdx = lastModelIdx;
  while (firstModelIdx > 0 && steps[firstModelIdx - 1]?.type === "model_output") {
    firstModelIdx--;
  }
  const chunks: string[] = [];
  for (let i = firstModelIdx; i <= lastModelIdx; i++) {
    const content = steps[i]?.content;
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      if (part?.type === "text" && typeof part.text === "string") {
        chunks.push(part.text);
      }
    }
  }
  const combined = chunks.join("");
  return combined.length > 0 ? combined : null;
}

/**
 * Calls the Gemini Interactions API (`v1/interactions`) with structured JSON output.
 * Always passes `store: false` because CRM requests may contain customer PII.
 */
export async function callGeminiStructuredJson(
  opts: GeminiStructuredCallOptions,
): Promise<GeminiStructuredCallResult> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const logPrefix = opts.logPrefix ?? "[gemini]";
  const model = opts.cfg.model.trim().replace(/^models\//, "");

  try {
    const resp = await fetchImpl(GEMINI_INTERACTIONS_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": opts.cfg.apiKey,
        "Api-Revision": GEMINI_API_REVISION,
      },
      body: JSON.stringify({
        model,
        store: false,
        system_instruction: opts.systemInstruction,
        input: opts.input,
        generation_config: {
          thinking_level: opts.thinkingLevel ?? "medium",
        },
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema: opts.responseSchema,
        },
      }),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 45_000),
    });

    if (!resp.ok) {
      const body = await resp.text().catch(() => "");
      let detail = "";
      try {
        const errJson = JSON.parse(body) as { error?: { message?: string } };
        detail = errJson.error?.message?.trim() ?? "";
      } catch {
        detail = body.trim().slice(0, 140);
      }
      const errorMsg =
        resp.status === 401 || resp.status === 403
          ? `מפתח GEMINI_API_KEY לא תקין או ללא הרשאה (HTTP ${resp.status})`
          : resp.status === 429
            ? "חריגה זמנית ממכסת Gemini AI (HTTP 429)"
            : `שגיאת Gemini AI (HTTP ${resp.status}${detail ? `: ${detail}` : ""})`;
      console.warn(`${logPrefix} ${errorMsg}`);
      return { text: null, error: errorMsg };
    }

    const data = (await resp.json()) as GeminiInteractionResponse;
    if (data.status === "failed" || data.error?.message) {
      const detail = data.error?.message?.trim() || "interaction failed";
      const errorMsg = `שגיאת Gemini AI (${detail})`;
      console.warn(`${logPrefix} ${errorMsg}`);
      return { text: null, error: errorMsg };
    }

    const text = extractInteractionOutputText(data);
    if (!text) {
      return { text: null, error: "Gemini החזיר תגובה ריקה" };
    }
    return { text, error: null };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`${logPrefix} Gemini request failed:`, msg);
    return {
      text: null,
      error: `חיבור ל-Gemini AI נכשל: ${msg}`,
    };
  }
}
