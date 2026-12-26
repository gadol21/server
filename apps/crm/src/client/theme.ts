export type ThemePreference = "system" | "light" | "dark";

const STORAGE_KEY = "color-scheme";

export function readThemePreference(): ThemePreference {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === "light" || raw === "dark") return raw;
  } catch {
    // Ignore storage access errors in restricted browsing modes
  }
  return "system";
}

export const THEME_COLOR_LIGHT = "#2643A8";
export const THEME_COLOR_DARK = "#171C26";

export function applyThemePreference(pref: ThemePreference): void {
  const metaContent = pref === "system" ? "light dark" : pref;
  let meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (!meta && document.head) {
    meta = document.createElement("meta");
    meta.name = "color-scheme";
    document.head.appendChild(meta);
  }
  if (meta) {
    meta.content = metaContent;
  }
  const themeMetas = document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]');
  for (const tm of themeMetas) {
    if (pref === "light") {
      tm.content = THEME_COLOR_LIGHT;
    } else if (pref === "dark") {
      tm.content = THEME_COLOR_DARK;
    } else {
      tm.content =
        tm.dataset.themeScheme === "dark" ? THEME_COLOR_DARK : THEME_COLOR_LIGHT;
    }
  }
  try {
    if (pref === "system") {
      window.localStorage.removeItem(STORAGE_KEY);
    } else {
      window.localStorage.setItem(STORAGE_KEY, pref);
    }
  } catch {
    // Theme still applies to current session even if persistence is blocked
  }
}

export function detectSystemScheme(): "light" | "dark" {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return "light";
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}
