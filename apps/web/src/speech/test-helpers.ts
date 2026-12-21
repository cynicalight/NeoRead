import { vi } from "vitest";

export function deferred<Value>() {
  let resolve!: (value: Value) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<Value>((success, failure) => {
    resolve = success;
    reject = failure;
  });
  return { promise, resolve, reject };
}

export function mockClips(firstPlay?: Promise<void>) {
  const clips: Clip[] = [];
  class Clip {
    paused = true;
    ended = false;
    currentTime = 0;
    onended?: () => void;
    onerror?: () => void;
    playbackRate = 1;
    constructor() {
      if (firstPlay && !clips.length) this.play.mockReturnValueOnce(firstPlay);
      clips.push(this);
    }
    play = vi.fn(async () => {
      this.paused = false;
    });
    pause() {
      this.paused = true;
    }
  }
  vi.stubGlobal("Audio", Clip);
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL() {
        return "blob:local";
      }
      static revokeObjectURL = vi.fn();
    },
  );
  return clips;
}
