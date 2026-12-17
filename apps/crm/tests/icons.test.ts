import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Icon } from "../src/client/components/Icon.js";
import { ICON_NAMES, isIconName, renderIcon } from "../src/client/icons.js";

const CLIENT_DIR = path.resolve(process.cwd(), "src/client");

function listClientSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "public") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listClientSourceFiles(full));
    } else if (/\.(html|ts|tsx)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

describe("client SVG icons", () => {
  it("renders valid accessible SVG markup for every registered icon via string and React renderers", () => {
    expect(ICON_NAMES.length).toBeGreaterThanOrEqual(20);
    expect(isIconName("brand")).toBe(false);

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

      const reactSvg = renderToStaticMarkup(createElement(Icon, { name, size: 18 }));
      expect(reactSvg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" /);
      expect(reactSvg).toContain('width="18" height="18"');
      expect(reactSvg).toContain('viewBox="');
      expect(reactSvg).toContain('class="ui-icon"');
      expect(reactSvg).toContain('aria-hidden="true"');
      expect(reactSvg).toContain('focusable="false"');
      expect(reactSvg).toMatch(/<\/svg>$/);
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

    const reactSvg = renderToStaticMarkup(
      createElement(Icon, {
        name: "mail",
        size: 20,
        className: "custom",
        label: "שלח <מייל>",
      }),
    );
    expect(reactSvg).toContain('role="img" aria-label="שלח &lt;מייל&gt;"');
    expect(reactSvg).toContain('class="ui-icon custom"');
    expect(reactSvg).not.toContain('aria-hidden="true"');
  });

  it("validates every Icon component usage across React client files", () => {
    const files = listClientSourceFiles(CLIENT_DIR).filter((f) => f.endsWith(".tsx"));
    let totalMatches = 0;

    for (const file of files) {
      const content = fs.readFileSync(file, "utf8");
      const matches = Array.from(content.matchAll(/<Icon\b[^>]*\bname="([^"]+)"/g), (m) => m[1]);
      totalMatches += matches.length;
      for (const name of matches) {
        expect(name && isIconName(name), `Unknown Icon name="${name}" in ${file}`).toBe(true);
      }
    }

    expect(totalMatches).toBeGreaterThan(0);
  });

  it("leaves no legacy emoji or Unicode symbol icons in client UI files", () => {
    const files = listClientSourceFiles(CLIENT_DIR);
    const legacyIconPattern = /[🎵📥⏱⚙️📄📋📅📞📍✉️💬🔔⚠️✎✕＋↑↓]/u;

    for (const file of files) {
      const content = fs.readFileSync(file, "utf8");
      expect(content, `Unexpected legacy icon in ${path.relative(CLIENT_DIR, file)}`).not.toMatch(
        legacyIconPattern,
      );
    }
  });
});
