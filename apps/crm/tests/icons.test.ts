import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ICON_NAMES, isIconName, renderIcon } from "../src/client/icons.js";

const CLIENT_DIR = path.resolve(process.cwd(), "src/client");

describe("client SVG icons", () => {
  it("renders valid accessible SVG markup for every registered icon", () => {
    expect(ICON_NAMES.length).toBeGreaterThanOrEqual(20);

    for (const name of ICON_NAMES) {
      expect(isIconName(name)).toBe(true);
      const svg = renderIcon(name, { size: 18 });
      expect(svg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" /);
      expect(svg).toContain('width="18" height="18"');
      expect(svg).toContain('viewBox="');
      expect(svg).toContain('class="ui-icon"');
      expect(svg).toContain('aria-hidden="true"');
      expect(svg).toContain('focusable="false"');
      expect(svg).toMatch(/<\/svg>$/);
    }
  });

  it("supports accessible labels and escapes custom attributes safely", () => {
    const svg = renderIcon("mail", {
      size: 20,
      className: 'custom "quoted"',
      label: "שלח <מייל>",
    });
    expect(svg).toContain('role="img" aria-label="שלח &lt;מייל&gt;"');
    expect(svg).toContain('class="ui-icon custom &quot;quoted&quot;"');
    expect(svg).not.toContain('aria-hidden="true"');
  });

  it("validates every data-icon attribute declared in index.html", () => {
    const html = fs.readFileSync(path.join(CLIENT_DIR, "index.html"), "utf8");
    const matches = Array.from(html.matchAll(/data-icon="([^"]+)"/g), (m) => m[1]);
    expect(matches.length).toBeGreaterThan(0);

    for (const name of matches) {
      expect(name && isIconName(name), `Unknown data-icon="${name}" in index.html`).toBe(true);
    }
  });

  it("leaves no legacy emoji or Unicode symbol icons in client UI files", () => {
    const uiFiles = ["index.html", "main.ts", "settings.ts", "import.ts"];
    const legacyIconPattern = /[🎵📥⏱⚙️📄📋📅📞📍✉️💬🔔⚠️✎✕＋↑↓]/u;

    for (const file of uiFiles) {
      const content = fs.readFileSync(path.join(CLIENT_DIR, file), "utf8");
      expect(content, `Unexpected legacy icon in ${file}`).not.toMatch(legacyIconPattern);
    }
  });
});
