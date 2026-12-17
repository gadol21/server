import type { Performance, PerformanceStatus } from "../shared/types.js";

export const PERFORMANCE_STATUS_META: Record<
  PerformanceStatus,
  { label: string; toneClass: string }
> = {
  scheduled: { label: "מתוכננת", toneClass: "perf-tone-scheduled" },
  completed: { label: "התקיימה", toneClass: "perf-tone-completed" },
  canceled: { label: "בוטלה", toneClass: "perf-tone-canceled" },
};

export function performanceTitle(
  p: Pick<Performance, "product_key" | "customer_name">,
  products: Record<string, { title: string }>,
): string {
  if (p.product_key && p.product_key !== "general" && products[p.product_key]?.title) {
    return products[p.product_key]!.title;
  }
  return "הופעה";
}
