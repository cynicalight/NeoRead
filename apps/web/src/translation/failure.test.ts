// @vitest-environment jsdom
import { expect, it } from "vitest";
import { setLanguage } from "../i18n";
import { translationDetail } from "./failure";

it("localizes saved causes after switching languages without inferring a policy block", async () => {
  const detail = "自动重试 2 次后仍失败：未收到模型的完整响应，请稍后重试";
  expect(translationDetail(detail)).toBe(detail);
  await setLanguage("en");
  try {
    expect(translationDetail(detail)).toContain(
      "2 automatic retries: The model response ended before completion",
    );
    expect(
      translationDetail("模型拒绝翻译，未说明原因。请查看原文或联系服务商"),
    ).toContain("without giving a reason");
    expect(
      translationDetail(
        "模型服务因内容安全策略停止翻译，请查看原文或联系服务商",
      ),
    ).toContain("content policy");
  } finally {
    await setLanguage("zh");
  }
});
