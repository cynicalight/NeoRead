// Leave time for a second click to select text in single-click mode.
export class DeferredBlockFocus {
  private timer?: ReturnType<typeof setTimeout>;

  cancel() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  schedule(detail: number, action: () => void, double = false) {
    this.cancel();
    if (detail === 0) {
      action();
      return;
    }
    if (double && detail === 2) {
      window.getSelection()?.removeAllRanges();
      action();
      return;
    }
    if (double || detail !== 1) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (!window.getSelection()?.toString().trim()) action();
    }, 150);
  }
}
