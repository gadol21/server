import type { CallToolResult } from "@modelcontextprotocol/server";
import { ZodError, z } from "zod";
import { ApiError } from "../db.js";

export const positiveIntIdSchema = z.number().int().positive();

export function jsonToolResult(data: unknown): CallToolResult {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(data, null, 2),
      },
    ],
  };
}

export function errorToolResult(message: string): CallToolResult {
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: message,
      },
    ],
  };
}

/**
 * Executes an MCP tool handler with consistent structured logging and safe error translation.
 * Domain errors (ApiError / ZodError) are surfaced to the caller as MCP tool errors without
 * leaking stack traces, credentials, or raw customer PII to logs.
 */
export async function runTool<T>(toolName: string, fn: () => Promise<T>): Promise<CallToolResult> {
  const start = Date.now();
  try {
    const result = await fn();
    console.log(`[mcp] tool=${toolName} status=ok ${Date.now() - start}ms`);
    return jsonToolResult(result);
  } catch (err) {
    const elapsed = Date.now() - start;
    if (err instanceof ApiError) {
      console.warn(`[mcp] tool=${toolName} status=error code=${err.code} ${elapsed}ms`);
      return errorToolResult(err.message);
    }
    if (err instanceof ZodError) {
      const first = err.issues[0]?.message || "Invalid input";
      console.warn(`[mcp] tool=${toolName} status=validation_error ${elapsed}ms`);
      return errorToolResult(first);
    }
    console.error(`[mcp] tool=${toolName} status=internal_error ${elapsed}ms:`, err);
    return errorToolResult("Internal CRM error while executing tool");
  }
}
