import { describe, expect, it } from "vitest";
import { flushErrorDetail } from "./flush-error";

describe("flushErrorDetail", () => {
  it("shows an Error's message without the Error: prefix", () => {
    expect(flushErrorDetail(new Error("阅读数据保存超时，请重试。"))).toBe(
      "阅读数据保存超时，请重试。",
    );
  });

  it("keeps non-Error rejections readable", () => {
    expect(flushErrorDetail("磁盘已满")).toBe("磁盘已满");
    expect(flushErrorDetail(undefined)).toBe("undefined");
  });

  it("never reports an empty detail, which would close without warning", () => {
    expect(flushErrorDetail(new Error(""))).toBe("Error");
    expect(flushErrorDetail("")).toBe("保存失败");
  });
});
