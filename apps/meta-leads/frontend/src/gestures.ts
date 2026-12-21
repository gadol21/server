// Pull to refresh (touch screens): the page follows the finger from the top with rubber-band
// resistance, a spinner rides along, a short haptic tick marks the threshold (navigator.vibrate,
// unavailable on iOS Safari) and release glides back with an eased transition.

const THRESHOLD = 72;
const MAX = 120;
export const PULL_LOCK_SLOP = 8;

export type PullDecision = "pending" | "pull" | "ignore";

/** Classifies initial touch movement so horizontal and diagonal swipes belong to native scrolling. */
export function classifyPullGesture(dx: number, dy: number): PullDecision {
  const absX = Math.abs(dx);
  const absY = Math.abs(dy);
  if (absX < PULL_LOCK_SLOP && absY < PULL_LOCK_SLOP) return "pending";
  if (dy <= 0 || absY <= absX * 1.5) return "ignore";
  return "pull";
}

export interface ScrollableElementLike {
  scrollWidth: number;
  clientWidth: number;
  parentElement: ScrollableElementLike | null;
}

/** Returns true when a touch starts inside a horizontally scrollable ancestor (e.g. stage chips or page tabs). */
export function hasHorizontalScrollAncestor(
  start: ScrollableElementLike | null,
  isScrollableOverflow: (el: ScrollableElementLike) => boolean,
  stopAt?: ScrollableElementLike | null,
): boolean {
  let el = start;
  while (el && el !== stopAt) {
    if (el.scrollWidth > el.clientWidth + 1 && isScrollableOverflow(el)) return true;
    el = el.parentElement;
  }
  return false;
}

function isInsideHorizontalScroller(target: EventTarget | null): boolean {
  const start = target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
  return hasHorizontalScrollAncestor(
    start,
    (el) => {
      if (!(el instanceof Element)) return false;
      const overflowX = getComputedStyle(el).overflowX;
      return overflowX === "auto" || overflowX === "scroll";
    },
    document.body,
  );
}

// iOS Safari ignores user-scalable=no and touch-action for pinch, but still fires these events.
if (typeof document !== "undefined") {
  for (const g of ["gesturestart", "gesturechange", "gestureend"]) {
    document.addEventListener(g, (e) => e.preventDefault());
  }
}

/** `refresh` resolves to false when it failed (the user feels a double buzz). */
export function enablePullToRefresh(content: HTMLElement, refresh: () => Promise<boolean>): void {
  const spinner = document.createElement("div");
  spinner.className = "ptr";
  spinner.innerHTML = `<div class="ptr-dot"></div>`;
  document.body.append(spinner);

  const root = document.documentElement.style;
  let startX: number | undefined;
  let startY: number | undefined;
  let locked: PullDecision = "ignore";
  let dist = 0;
  let armed = false;
  let busy = false;

  const setPull = (d: number): void => {
    root.setProperty("--pull", `${d}px`);
    root.setProperty("--pull-p", String(Math.min(1, d / THRESHOLD)));
  };
  const glideTo = (d: number): void => {
    document.body.classList.add("gliding");
    setPull(d);
  };

  document.addEventListener(
    "touchstart",
    (e) => {
      const first = e.touches[0];
      const open = document.querySelector("dialog[open]") !== null;
      const canPull =
        Boolean(first) &&
        e.touches.length === 1 &&
        window.scrollY <= 0 &&
        !open &&
        !busy &&
        !isInsideHorizontalScroller(e.target);
      if (canPull && first) {
        startX = first.clientX;
        startY = first.clientY;
        locked = "pending";
      } else {
        startX = undefined;
        startY = undefined;
        locked = "ignore";
      }
      dist = 0;
      armed = false;
      document.body.classList.remove("gliding");
    },
    { passive: true },
  );

  document.addEventListener(
    "touchmove",
    (e) => {
      if (locked === "ignore" || startX === undefined || startY === undefined) return;
      if (e.touches.length !== 1) {
        locked = "ignore";
        startX = startY = undefined;
        if (dist > 0) glideTo((dist = 0));
        return;
      }
      const touch = e.touches[0];
      if (!touch) return;

      if (locked === "pending") {
        if (window.scrollY > 0 || !e.cancelable) {
          locked = "ignore";
          return;
        }
        const decision = classifyPullGesture(touch.clientX - startX, touch.clientY - startY);
        if (decision === "pending") return;
        locked = decision;
        if (locked === "ignore") return;
      }

      const dy = touch.clientY - startY;
      if (dy <= 0 || window.scrollY > 0) {
        setPull((dist = 0));
        armed = false;
        spinner.classList.remove("ready");
        return;
      }
      if (e.cancelable) e.preventDefault();
      // Rubber band: resistance grows as the page is pulled further.
      const pullDy = Math.max(0, dy - PULL_LOCK_SLOP);
      dist = MAX * (1 - Math.exp(-pullDy / (MAX * 1.6)));
      setPull(dist);
      if (!armed && dist >= THRESHOLD) navigator.vibrate?.(12);
      armed = dist >= THRESHOLD;
      spinner.classList.toggle("ready", armed);
    },
    { passive: false },
  );

  const end = async (): Promise<void> => {
    const wasPulling = locked === "pull";
    locked = "ignore";
    startX = startY = undefined;
    if (!wasPulling) return;
    if (!armed) return glideTo((dist = 0));
    busy = true;
    spinner.classList.add("spin");
    glideTo(THRESHOLD * 0.8);
    // Show the spinner for a moment even when the reload is instant.
    const [ok] = await Promise.all([refresh(), new Promise((r) => setTimeout(r, 600))]);
    if (!ok) navigator.vibrate?.([30, 40, 30]);
    spinner.classList.remove("spin", "ready");
    glideTo((dist = 0));
    armed = false;
    busy = false;
  };
  document.addEventListener("touchend", () => void end());
  document.addEventListener("touchcancel", () => void end());
  content.setAttribute("data-pull", "");
}
