// @vitest-environment jsdom
import { expect, it } from "vitest";
import { replyPreview } from "./native-chat-message-rail-items";
import {
  selectNativeChatRailTicks,
  nativeChatRailTickCapacity,
} from "./native-chat-message-rail-items";
import { filterNativeChatRailItems } from "./native-chat-rail-filter";
import { railWheelSteps, railWheelY } from "./native-chat-rail-wheel";
const prompts = Array.from({ length: 100 }, (_, i) => ({
  id: String(i),
  text: `提问 ${i}`,
  raw: `提问 ${i}`,
  sent: "",
  timestamp: null,
  hasImages: false,
}));
it("keeps both ends and a keyboard target between samples, compressing the hit zones at either end", () => {
  const ticks = selectNativeChatRailTicks({
    items: prompts,
    keepIds: ["13"],
    maxTicks: nativeChatRailTickCapacity(250),
  });
  expect(ticks.map((t) => t.id)).toEqual(
    expect.arrayContaining(["0", "13", "99"]),
  );
  expect(ticks).toHaveLength(15);
  expect(railWheelY(1, 20)).toBeLessThan(
    railWheelY(11, 20) - railWheelY(10, 20),
  );
  expect(railWheelY(1, 20)).toBeCloseTo(
    railWheelY(20, 20) - railWheelY(19, 20),
  );
});
it("preserves signed trackpad fractions and handles physical notches, lines and pages", () => {
  for (const direction of [-1, 1]) {
    const wheel = new WheelEvent("wheel", { deltaY: direction * 12 });
    expect(railWheelSteps(wheel, 20)).toBe(direction / 4);
    Object.defineProperty(wheel, "wheelDeltaY", { value: -120 * direction });
    expect(railWheelSteps(wheel, 20)).toBe(direction);
    expect(
      railWheelSteps(
        new WheelEvent("wheel", { deltaY: direction * 3, deltaMode: 1 }),
        20,
      ),
    ).toBe(direction);
    expect(
      railWheelSteps(
        new WheelEvent("wheel", { deltaY: direction, deltaMode: 2 }),
        20,
      ),
    ).toBe(direction * 20);
  }
});
it("searches unsampled prompts within the cap and maps expanded lowercase offsets", () => {
  expect(filterNativeChatRailItems(prompts, "提问 13")[0]?.item.id).toBe("13");
  const items = [{ ...prompts[0]!, text: "İABC" + "x".repeat(196) + "末尾" }];
  expect(filterNativeChatRailItems(items, "abc")[0]?.match).toEqual({
    start: 1,
    end: 4,
  });
  expect(filterNativeChatRailItems(items, "末尾")).toEqual([]);
  expect(replyPreview("## **摘要**\n```js\nignore()\n```\n- 结论")).toBe(
    "摘要 结论",
  );
});
