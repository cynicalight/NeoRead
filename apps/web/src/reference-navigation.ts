import type { DocumentLocation, ReaderAdapter } from "@neoread/core";

type Direction = "back" | "forward";

export class ReferenceNavigation {
  private previous: DocumentLocation[] = [];
  private next: DocumentLocation[] = [];
  private landing?: { target: DocumentLocation; actual: DocumentLocation };
  busy = false;
  constructor(private reader: Pick<ReaderAdapter, "getLocation" | "goTo">) {}

  get canBack() {
    return this.previous.length > 0;
  }
  get canForward() {
    return this.next.length > 0;
  }
  private push(origin: DocumentLocation) {
    this.landing = undefined;
    this.previous.push(origin);
    if (this.previous.length > 50) this.previous.shift();
    this.next.length = 0;
  }
  /** Native links report their origin before moving the viewport. */
  remember(origin: DocumentLocation) {
    if (!this.busy) this.push(structuredClone(origin));
  }
  async visit(
    target: DocumentLocation,
    navigate: (target: DocumentLocation) => Promise<void> = (location) =>
      this.reader.goTo(location),
  ) {
    if (this.busy) return;
    const origin = structuredClone(this.reader.getLocation());
    this.busy = true;
    try {
      await navigate(target);
      this.push(origin);
    } finally {
      this.busy = false;
    }
  }
  async move(direction: Direction) {
    const from = direction === "back" ? this.previous : this.next;
    const to = direction === "back" ? this.next : this.previous;
    const target = from.at(-1);
    if (this.busy || !target) return;
    const current = this.reader.getLocation();
    const actual = this.landing?.actual;
    // PDF goTo leaves space above the target. Reusing the target while the
    // viewport is unchanged keeps that margin from accumulating on each trip.
    const origin =
      this.landing &&
      actual?.type === "pdf" &&
      current.type === "pdf" &&
      actual.page === current.page &&
      actual.x === current.x &&
      actual.y === current.y
        ? this.landing.target
        : structuredClone(current);
    this.busy = true;
    try {
      await this.reader.goTo(target);
      from.pop();
      to.push(origin);
      this.landing =
        target.type === "pdf"
          ? { target, actual: structuredClone(this.reader.getLocation()) }
          : undefined;
    } finally {
      this.busy = false;
    }
  }
}

const editing =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="combobox"], [role="menu"], [role="listbox"]';

export function watchReferenceButtons(move: (direction: Direction) => void) {
  // Windows/Linux may deliver both a DOM press and an Electron app command.
  // Pair only opposite sources so consecutive presses still work.
  // A long press stays paired until release, even if IPC arrives before mouseup.
  let last: { direction: Direction; mouse: boolean; time?: number } | undefined;
  const navigate = (direction: Direction, event?: MouseEvent) => {
    const time = performance.now();
    if (
      last?.direction === direction &&
      last.mouse !== !!event &&
      (last.time === undefined || time - last.time < 250)
    ) {
      last = undefined;
      return;
    }
    last = { direction, mouse: !!event, time: event ? undefined : time };
    if (
      event?.defaultPrevented ||
      document.querySelector(
        'dialog[open], [role="dialog"], [role="alertdialog"]',
      ) ||
      document.activeElement?.closest(editing) ||
      (event?.target instanceof Element && event.target.closest(editing)) ||
      (!event && document.querySelector(`:is(${editing}):hover`))
    )
      return;
    move(direction);
  };
  const mouse = (event: MouseEvent) => {
    if (event.button !== 3 && event.button !== 4) return;
    const direction = event.button === 3 ? "back" : "forward";
    if (event.type === "mousedown") navigate(direction, event);
    if (event.type === "mouseup" && last?.mouse && last.direction === direction)
      last.time = performance.now();
    event.preventDefault();
  };
  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  window.addEventListener("mousedown", mouse, options);
  window.addEventListener("mouseup", mouse, options);
  window.addEventListener("auxclick", mouse, options);
  window.addEventListener(
    "blur",
    () => {
      last = undefined;
    },
    { signal: controller.signal },
  );
  const unsubscribe = window.neoreadDesktop?.onReferenceNavigation?.(navigate);
  return () => {
    controller.abort();
    unsubscribe?.();
  };
}

/** Only count actual movement in the pane driving a user scroll. Native
 * links may still be positioning after remember(), and the other pane can
 * follow programmatically in comparison mode. */
export function watchReferenceScroll(pane: HTMLElement, hide: () => void) {
  let driver: HTMLElement | null = null;
  let last = 0;
  let height = 0;
  let offset = 0;
  let distance = 0;
  let elapsed = false;
  const check = () => {
    if (
      elapsed &&
      height &&
      Math.abs(offset) >= height / 2 &&
      distance >= height
    )
      hide();
  };
  const timer = window.setTimeout(() => {
    elapsed = true;
    check();
  }, 15000);
  const controller = new AbortController();
  const options = { capture: true, passive: true, signal: controller.signal };
  const begin = (event: Event) => {
    if (!(event.target instanceof Element)) return;
    const target =
      event.target.closest(".neoread-overlay-scrollbar")
        ?.previousElementSibling ?? event.target;
    const host = target.closest<HTMLElement>(
      ".neoread-engine, .translation-document",
    );
    if (host && host !== driver) {
      driver = host;
      last = host.scrollTop;
    }
  };
  pane.addEventListener(
    "wheel",
    (event) => {
      if (!event.ctrlKey && event.deltaY) begin(event);
    },
    options,
  );
  pane.addEventListener("touchmove", begin, options);
  // Each instant thumb movement can finish its own scroll before release.
  pane.addEventListener(
    "pointermove",
    (event) => {
      if (
        event.buttons &&
        event.target instanceof Element &&
        event.target.closest(".neoread-overlay-scrollbar[data-dragging]")
      )
        begin(event);
    },
    options,
  );
  pane.addEventListener(
    "pointerdown",
    (event) => {
      if (
        event.target instanceof Element &&
        (event.target.closest(".neoread-overlay-scrollbar") ||
          event.target.matches(".neoread-engine, .translation-document"))
      )
        begin(event);
    },
    options,
  );
  pane.addEventListener(
    "keydown",
    (event) => {
      if (
        [
          "ArrowUp",
          "ArrowDown",
          "PageUp",
          "PageDown",
          "Home",
          "End",
          " ",
        ].includes(event.key)
      )
        begin(event);
    },
    options,
  );
  pane.addEventListener(
    "scroll",
    (event) => {
      if (!driver || event.target !== driver || !driver.clientHeight) return;
      height = driver.clientHeight;
      const delta = driver.scrollTop - last;
      last = driver.scrollTop;
      offset += delta;
      distance += Math.abs(delta);
      check();
    },
    options,
  );
  pane.addEventListener(
    "scrollend",
    (event) => {
      if (event.target === driver) driver = null;
    },
    options,
  );
  return () => {
    controller.abort();
    window.clearTimeout(timer);
  };
}
