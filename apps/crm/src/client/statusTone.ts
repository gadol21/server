export type StatusTone = "hot" | "active" | "interested" | "new" | "muted" | "default";

export function getStatusTone(statusKey: string, label = ""): StatusTone {
  const key = statusKey.trim().toLowerCase();
  const text = label.trim().toLowerCase();
  if (key === "hot" || text.includes("חם")) return "hot";
  if (key === "active" || text.includes("פעיל") || text.includes("סגור")) return "active";
  if (key === "interested" || text.includes("מתעניין") || text.includes("הצעה")) return "interested";
  if (key === "new" || text.includes("חדש")) return "new";
  if (key === "irrelevant" || text.includes("לא רלוונטי")) return "muted";
  return "default";
}

export function statusToneClass(statusKey: string, label = ""): string {
  const tone = getStatusTone(statusKey, label);
  return tone === "default" ? "" : `tone-${tone}`;
}
