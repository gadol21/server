function escapeAttr(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => {
    switch (ch) {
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
        return ch;
    }
  });
}

export type IconName =
  | "user-plus"
  | "plus"
  | "import"
  | "timer"
  | "settings"
  | "sliders"
  | "calendar-clock"
  | "x"
  | "whatsapp"
  | "mail"
  | "pencil"
  | "phone"
  | "map-pin"
  | "bell"
  | "alert-triangle"
  | "file-up"
  | "clipboard-list"
  | "arrow-up"
  | "arrow-down"
  | "check-circle"
  | "sticky-note"
  | "calendar"
  | "receipt"
  | "history"
  | "trash"
  | "chevron-down"
  | "chevron-left"
  | "chevron-right"
  | "panel-open"
  | "send"
  | "menu"
  | "copy"
  | "info"
  | "help-circle"
  | "search"
  | "sun"
  | "moon"
  | "monitor"
  | "music"
  | "clock"
  | "list"
  | "calendar-days"
  | "refresh-cw"
  | "download"
  | "smartphone"
  | "wifi-off"
  | "share"
  | "rotate-ccw"
  | "sparkles"
  | "more-horizontal"
  | "inbox";

export type SvgPrimitive =
  | { tag: "path"; d: string; fill?: string }
  | { tag: "circle"; cx: number; cy: number; r: number }
  | { tag: "line"; x1: number; y1: number; x2: number; y2: number }
  | { tag: "polyline"; points: string }
  | { tag: "rect"; width: number; height: number; x?: number; y?: number; rx?: number; ry?: number; fill?: string };

export interface IconSpec {
  viewBox: string;
  mode: "stroke" | "fill";
  strokeWidth?: number;
  shapes: readonly SvgPrimitive[];
}

export const ICONS: Record<IconName, IconSpec> = {
  "user-plus": {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      { tag: "path", d: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" },
      { tag: "circle", cx: 9, cy: 7, r: 4 },
      { tag: "line", x1: 19, y1: 8, x2: 19, y2: 14 },
      { tag: "line", x1: 22, y1: 11, x2: 16, y2: 11 },
    ],
  },
  plus: {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      { tag: "path", d: "M5 12h14" },
      { tag: "path", d: "M12 5v14" },
    ],
  },
  import: {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      { tag: "path", d: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" },
      { tag: "polyline", points: "7 10 12 15 17 10" },
      { tag: "line", x1: 12, y1: 15, x2: 12, y2: 3 },
    ],
  },
  timer: {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      { tag: "line", x1: 10, y1: 2, x2: 14, y2: 2 },
      { tag: "line", x1: 12, y1: 14, x2: 15, y2: 11 },
      { tag: "circle", cx: 12, cy: 14, r: 8 },
    ],
  },
  settings: {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      {
        tag: "path",
        d: "M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z",
      },
      { tag: "circle", cx: 12, cy: 12, r: 3 },
    ],
  },
  sliders: {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      { tag: "line", x1: 21, y1: 4, x2: 14, y2: 4 },
      { tag: "line", x1: 10, y1: 4, x2: 3, y2: 4 },
      { tag: "line", x1: 21, y1: 12, x2: 12, y2: 12 },
      { tag: "line", x1: 8, y1: 12, x2: 3, y2: 12 },
      { tag: "line", x1: 21, y1: 20, x2: 16, y2: 20 },
      { tag: "line", x1: 12, y1: 20, x2: 3, y2: 20 },
      { tag: "line", x1: 14, y1: 2, x2: 14, y2: 6 },
      { tag: "line", x1: 8, y1: 10, x2: 8, y2: 14 },
      { tag: "line", x1: 16, y1: 18, x2: 16, y2: 22 },
    ],
  },
  "calendar-clock": {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      { tag: "path", d: "M21 7.5V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h3.5" },
      { tag: "path", d: "M16 2v4" },
      { tag: "path", d: "M8 2v4" },
      { tag: "path", d: "M3 10h5" },
      { tag: "path", d: "M17.5 17.5 16 16.3V14" },
      { tag: "circle", cx: 16, cy: 16, r: 6 },
    ],
  },
  x: {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      { tag: "path", d: "M18 6 6 18" },
      { tag: "path", d: "m6 6 12 12" },
    ],
  },
  whatsapp: {
    viewBox: "0 0 24 24",
    mode: "fill",
    shapes: [
      {
        tag: "path",
        d: "M12.03 2C6.51 2 2.02 6.48 2.02 12c0 1.94.55 3.75 1.51 5.29L2 22l4.85-1.48A9.95 9.95 0 0 0 12.03 22C17.55 22 22 17.52 22 12S17.55 2 12.03 2Zm0 18.18c-1.66 0-3.22-.49-4.53-1.33l-.32-.2-2.88.88.91-2.8-.21-.33a8.12 8.12 0 0 1-1.26-4.4c0-4.51 3.68-8.18 8.2-8.18 2.19 0 4.25.85 5.8 2.4a8.13 8.13 0 0 1 2.4 5.78c0 4.51-3.68 8.18-8.11 8.18Zm4.49-6.13c-.25-.12-1.45-.72-1.68-.8-.22-.08-.39-.12-.55.12-.16.25-.63.8-.78.96-.14.16-.29.18-.53.06-.25-.12-1.04-.38-1.98-1.22-.73-.65-1.23-1.46-1.37-1.71-.14-.25-.02-.38.11-.5.11-.11.25-.29.37-.43.12-.14.16-.25.25-.41.08-.16.04-.31-.02-.43-.06-.12-.55-1.33-.76-1.82-.2-.48-.4-.41-.55-.42h-.47c-.16 0-.43.06-.65.31-.22.25-.86.84-.86 2.04s.88 2.37 1 2.53c.12.16 1.73 2.64 4.19 3.7.59.25 1.04.4 1.4.51.59.19 1.12.16 1.54.1.47-.07 1.45-.59 1.66-1.17.2-.57.2-1.06.14-1.17-.06-.1-.22-.16-.47-.28Z",
      },
    ],
  },
  mail: {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      { tag: "rect", width: 20, height: 16, x: 2, y: 4, rx: 2 },
      { tag: "path", d: "m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" },
    ],
  },
  pencil: {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      {
        tag: "path",
        d: "M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z",
      },
      { tag: "path", d: "m15 5 4 4" },
    ],
  },
  phone: {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      {
        tag: "path",
        d: "M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z",
      },
    ],
  },
  "map-pin": {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      {
        tag: "path",
        d: "M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0",
      },
      { tag: "circle", cx: 12, cy: 10, r: 3 },
    ],
  },
  bell: {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      { tag: "path", d: "M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" },
      { tag: "path", d: "M10.3 21a1.94 1.94 0 0 0 3.4 0" },
    ],
  },
  "alert-triangle": {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      {
        tag: "path",
        d: "m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3",
      },
      { tag: "path", d: "M12 9v4" },
      { tag: "path", d: "M12 17h.01" },
    ],
  },
  "file-up": {
    viewBox: "0 0 24 24",
    mode: "stroke",
    strokeWidth: 1.75,
    shapes: [
      { tag: "path", d: "M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" },
      { tag: "path", d: "M14 2v4a2 2 0 0 0 2 2h4" },
      { tag: "path", d: "M12 12v6" },
      { tag: "path", d: "m15 15-3-3-3 3" },
    ],
  },
  "clipboard-list": {
    viewBox: "0 0 24 24",
    mode: "stroke",
    strokeWidth: 1.75,
    shapes: [
      { tag: "rect", width: 8, height: 4, x: 8, y: 2, rx: 1, ry: 1 },
      { tag: "path", d: "M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" },
      { tag: "path", d: "M12 11h4" },
      { tag: "path", d: "M12 16h4" },
      { tag: "path", d: "M8 11h.01" },
      { tag: "path", d: "M8 16h.01" },
    ],
  },
  "arrow-up": {
    viewBox: "0 0 24 24",
    mode: "stroke",
    strokeWidth: 2.2,
    shapes: [
      { tag: "path", d: "m5 12 7-7 7 7" },
      { tag: "path", d: "M12 19V5" },
    ],
  },
  "arrow-down": {
    viewBox: "0 0 24 24",
    mode: "stroke",
    strokeWidth: 2.2,
    shapes: [
      { tag: "path", d: "M12 5v14" },
      { tag: "path", d: "m19 12-7 7-7-7" },
    ],
  },
  "check-circle": {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      { tag: "circle", cx: 12, cy: 12, r: 10 },
      { tag: "path", d: "m9 12 2 2 4-4" },
    ],
  },
  "sticky-note": {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      { tag: "path", d: "M16 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V8Z" },
      { tag: "path", d: "M15 3v4a2 2 0 0 0 2 2h4" },
    ],
  },
  calendar: {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      { tag: "path", d: "M8 2v4" },
      { tag: "path", d: "M16 2v4" },
      { tag: "rect", width: 18, height: 18, x: 3, y: 4, rx: 2 },
      { tag: "path", d: "M3 10h18" },
    ],
  },
  receipt: {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      { tag: "path", d: "M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1Z" },
      { tag: "path", d: "M8 7h8" },
      { tag: "path", d: "M8 11h8" },
      { tag: "path", d: "M8 15h5" },
    ],
  },
  history: {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      { tag: "path", d: "M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" },
      { tag: "path", d: "M3 3v5h5" },
      { tag: "path", d: "M12 7v5l4 2" },
    ],
  },
  trash: {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      { tag: "path", d: "M3 6h18" },
      { tag: "path", d: "M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" },
      { tag: "path", d: "M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" },
    ],
  },
  "chevron-down": {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      { tag: "path", d: "m6 9 6 6 6-6" },
    ],
  },
  "chevron-left": {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      { tag: "path", d: "m15 18-6-6 6-6" },
    ],
  },
  "chevron-right": {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      { tag: "path", d: "m9 18 6-6-6-6" },
    ],
  },
  "panel-open": {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      { tag: "rect", width: 18, height: 18, x: 3, y: 3, rx: 2 },
      { tag: "path", d: "M9 3v18" },
      { tag: "path", d: "m16 15-3-3 3-3" },
    ],
  },
  send: {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      { tag: "path", d: "m22 2-7 20-4-9-9-4Z" },
      { tag: "path", d: "M22 2 11 13" },
    ],
  },
  menu: {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      { tag: "line", x1: 4, y1: 6, x2: 20, y2: 6 },
      { tag: "line", x1: 4, y1: 12, x2: 20, y2: 12 },
      { tag: "line", x1: 4, y1: 18, x2: 20, y2: 18 },
    ],
  },
  copy: {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      { tag: "rect", width: 14, height: 14, x: 8, y: 8, rx: 2 },
      { tag: "path", d: "M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" },
    ],
  },
  info: {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      { tag: "circle", cx: 12, cy: 12, r: 10 },
      { tag: "path", d: "M12 16v-4" },
      { tag: "path", d: "M12 8h.01" },
    ],
  },
  "help-circle": {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      { tag: "circle", cx: 12, cy: 12, r: 10 },
      { tag: "path", d: "M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" },
      { tag: "path", d: "M12 17h.01" },
    ],
  },
  search: {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      { tag: "circle", cx: 11, cy: 11, r: 7 },
      { tag: "path", d: "m21 21-4.3-4.3" },
    ],
  },
  sun: {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      { tag: "circle", cx: 12, cy: 12, r: 4 },
      { tag: "path", d: "M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" },
    ],
  },
  moon: {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      { tag: "path", d: "M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" },
    ],
  },
  monitor: {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      { tag: "rect", width: 20, height: 14, x: 2, y: 3, rx: 2 },
      { tag: "line", x1: 8, y1: 21, x2: 16, y2: 21 },
      { tag: "line", x1: 12, y1: 17, x2: 12, y2: 21 },
    ],
  },
  music: {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      { tag: "path", d: "M9 18V5l12-2v13" },
      { tag: "circle", cx: 6, cy: 18, r: 3 },
      { tag: "circle", cx: 18, cy: 16, r: 3 },
    ],
  },
  clock: {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      { tag: "circle", cx: 12, cy: 12, r: 10 },
      { tag: "polyline", points: "12 6 12 12 16 14" },
    ],
  },
  list: {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      { tag: "line", x1: 8, y1: 6, x2: 21, y2: 6 },
      { tag: "line", x1: 8, y1: 12, x2: 21, y2: 12 },
      { tag: "line", x1: 8, y1: 18, x2: 21, y2: 18 },
      { tag: "line", x1: 3, y1: 6, x2: 3.01, y2: 6 },
      { tag: "line", x1: 3, y1: 12, x2: 3.01, y2: 12 },
      { tag: "line", x1: 3, y1: 18, x2: 3.01, y2: 18 },
    ],
  },
  "calendar-days": {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      { tag: "path", d: "M8 2v4" },
      { tag: "path", d: "M16 2v4" },
      { tag: "rect", width: 18, height: 18, x: 3, y: 4, rx: 2 },
      { tag: "path", d: "M3 10h18" },
      { tag: "path", d: "M8 14h.01" },
      { tag: "path", d: "M12 14h.01" },
      { tag: "path", d: "M16 14h.01" },
      { tag: "path", d: "M8 18h.01" },
      { tag: "path", d: "M12 18h.01" },
      { tag: "path", d: "M16 18h.01" },
    ],
  },
  "refresh-cw": {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      { tag: "path", d: "M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" },
      { tag: "path", d: "M21 3v5h-5" },
      { tag: "path", d: "M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" },
      { tag: "path", d: "M8 16H3v5" },
    ],
  },
  download: {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      { tag: "path", d: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" },
      { tag: "polyline", points: "7 10 12 15 17 10" },
      { tag: "line", x1: 12, y1: 15, x2: 12, y2: 3 },
    ],
  },
  smartphone: {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      { tag: "rect", width: 14, height: 20, x: 5, y: 2, rx: 2, ry: 2 },
      { tag: "path", d: "M12 18h.01" },
    ],
  },
  "wifi-off": {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      { tag: "path", d: "M12 20h.01" },
      { tag: "path", d: "M8.5 16.429a5 5 0 0 1 7 0" },
      { tag: "path", d: "M5 12.859a10 10 0 0 1 5.17-2.69" },
      { tag: "path", d: "M19 12.859a10 10 0 0 0-2.007-1.523" },
      { tag: "path", d: "M2 8.82a15 15 0 0 1 4.177-2.643" },
      { tag: "path", d: "M22 8.82a15 15 0 0 0-11.288-3.764" },
      { tag: "path", d: "m2 2 20 20" },
    ],
  },
  share: {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      { tag: "path", d: "M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8" },
      { tag: "polyline", points: "16 6 12 2 8 6" },
      { tag: "line", x1: 12, y1: 2, x2: 12, y2: 15 },
    ],
  },
  "rotate-ccw": {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      { tag: "path", d: "M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" },
      { tag: "path", d: "M3 3v5h5" },
    ],
  },
  sparkles: {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      {
        tag: "path",
        d: "M12 3l1.912 5.813a2 2 0 0 0 1.275 1.275L21 12l-5.813 1.912a2 2 0 0 0-1.275 1.275L12 21l-1.912-5.813a2 2 0 0 0-1.275-1.275L3 12l5.813-1.912a2 2 0 0 0 1.275-1.275L12 3z",
      },
      { tag: "path", d: "M5 3v4" },
      { tag: "path", d: "M19 17v4" },
      { tag: "path", d: "M3 5h4" },
      { tag: "path", d: "M17 19h4" },
    ],
  },
  "more-horizontal": {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      { tag: "circle", cx: 12, cy: 12, r: 1.2 },
      { tag: "circle", cx: 19, cy: 12, r: 1.2 },
      { tag: "circle", cx: 5, cy: 12, r: 1.2 },
    ],
  },
  inbox: {
    viewBox: "0 0 24 24",
    mode: "stroke",
    shapes: [
      { tag: "polyline", points: "22 12 16 12 14 15 10 15 8 12 2 12" },
      { tag: "path", d: "M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" },
    ],
  },
};

export const ICON_NAMES = Object.keys(ICONS) as IconName[];

export interface RenderIconOptions {
  size?: number;
  className?: string;
  label?: string;
}

export function isIconName(value: string): value is IconName {
  return Object.prototype.hasOwnProperty.call(ICONS, value);
}

function serializePrimitive(shape: SvgPrimitive): string {
  switch (shape.tag) {
    case "path":
      return `<path d="${escapeAttr(shape.d)}"${shape.fill ? ` fill="${escapeAttr(shape.fill)}"` : ""}/>`;
    case "circle":
      return `<circle cx="${shape.cx}" cy="${shape.cy}" r="${shape.r}"/>`;
    case "line":
      return `<line x1="${shape.x1}" y1="${shape.y1}" x2="${shape.x2}" y2="${shape.y2}"/>`;
    case "polyline":
      return `<polyline points="${escapeAttr(shape.points)}"/>`;
    case "rect": {
      const attrs = [
        `width="${shape.width}"`,
        `height="${shape.height}"`,
        shape.x !== undefined ? `x="${shape.x}"` : "",
        shape.y !== undefined ? `y="${shape.y}"` : "",
        shape.rx !== undefined ? `rx="${shape.rx}"` : "",
        shape.ry !== undefined ? `ry="${shape.ry}"` : "",
        shape.fill ? `fill="${escapeAttr(shape.fill)}"` : "",
      ].filter(Boolean);
      return `<rect ${attrs.join(" ")}/>`;
    }
  }
}

export function renderIcon(name: IconName, options: RenderIconOptions = {}): string {
  const spec = ICONS[name];
  const size = options.size ?? 16;
  const cls = options.className ? `ui-icon ${escapeAttr(options.className)}` : "ui-icon";
  const a11y = options.label
    ? `role="img" aria-label="${escapeAttr(options.label)}"`
    : `aria-hidden="true"`;

  const paintAttrs =
    spec.mode === "stroke"
      ? `fill="none" stroke="currentColor" stroke-width="${spec.strokeWidth ?? 1.9}" stroke-linecap="round" stroke-linejoin="round"`
      : `fill="currentColor"`;

  const body = spec.shapes.map((s) => serializePrimitive(s)).join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="${spec.viewBox}" ${paintAttrs} class="${cls}" ${a11y} focusable="false">${body}</svg>`;
}
