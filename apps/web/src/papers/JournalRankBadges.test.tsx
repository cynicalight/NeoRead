// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { api } from "@neoread/api";
import type { JournalRankResult } from "@neoread/core";
import { JournalRankBadges } from "./JournalRankBadges";

vi.mock("@neoread/api", () => ({ api: { documentJournalRank: vi.fn() } }));

it("shows every selected subject and omits unselected indicators", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(api.documentJournalRank).mockResolvedValue({
    status: "found",
    badges: [
      { key: "sci", name: "SCI/JCR", value: "Q1" },
      { key: "sciUpSmall", name: "中科院小类", value: "自动化与控制系统4区" },
      { key: "sciUpSmall", name: "中科院小类", value: "计算机：人工智能4区" },
      { key: "jci", name: "JCI", value: "0.94" },
    ],
  });
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <JournalRankBadges
        id="paper"
        venue="Journal of Machine Learning Research"
        config={{
          enabled: true,
          hasKey: true,
          filterMode: "include",
          selected: ["sci", "sciUpSmall"],
          available: [],
        }}
      />,
    ),
  );
  expect(host.textContent).toContain("SCI/JCR Q1");
  expect(host.textContent).toContain("自动化与控制系统4区");
  expect(host.textContent).toContain("计算机：人工智能4区");
  expect(host.textContent).not.toContain("JCI");
  await act(async () => root.unmount());
});

it("hides selected indicators in exclusion mode", async () => {
  vi.mocked(api.documentJournalRank).mockResolvedValue({
    status: "found",
    badges: [
      { key: "sci", name: "SCI/JCR", value: "Q1" },
      { key: "jci", name: "JCI", value: "0.94" },
    ],
  });
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <JournalRankBadges
        id="paper"
        venue="Nature"
        config={{
          enabled: true,
          hasKey: true,
          filterMode: "exclude",
          selected: ["sci"],
          available: [],
        }}
      />,
    ),
  );
  expect(host.textContent).not.toContain("SCI/JCR");
  expect(host.textContent).toContain("JCI 0.94");
  await act(async () => root.unmount());
});

it("omits whole badges when the title column is too narrow", async () => {
  let badgeWidth = 40;
  const oldWidth = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "offsetWidth",
  );
  const oldClientWidth = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "clientWidth",
  );
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
    configurable: true,
    get: () => badgeWidth,
  });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get: () => 60,
  });
  vi.mocked(api.documentJournalRank).mockResolvedValue({
    status: "found",
    badges: [
      { key: "sci", name: "SCI/JCR", value: "Q1" },
      { key: "jci", name: "JCI", value: "0.94" },
    ],
  });
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <JournalRankBadges
          id="paper"
          venue="Nature"
          config={{
            enabled: true,
            hasKey: true,
            filterMode: "include",
            selected: ["sci", "jci"],
            available: [],
          }}
        />,
      ),
    );
    expect(
      host.querySelectorAll('.journal-rank-badge[data-hidden="true"]'),
    ).toHaveLength(1);
    expect(
      host.querySelectorAll(".journal-rank-badge:not([data-hidden])"),
    ).toHaveLength(1);
    badgeWidth = 80;
    await act(async () => window.dispatchEvent(new Event("resize")));
    expect(
      host.querySelectorAll('.journal-rank-badge[data-hidden="true"]'),
    ).toHaveLength(2);
  } finally {
    await act(async () => root.unmount());
    if (oldWidth)
      Object.defineProperty(HTMLElement.prototype, "offsetWidth", oldWidth);
    else delete (HTMLElement.prototype as { offsetWidth?: number }).offsetWidth;
    if (oldClientWidth)
      Object.defineProperty(
        HTMLElement.prototype,
        "clientWidth",
        oldClientWidth,
      );
    else delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
  }
});

it("does not query while the feature is off", async () => {
  vi.mocked(api.documentJournalRank).mockClear();
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <JournalRankBadges
        id="paper"
        venue="Nature"
        config={{ enabled: false, hasKey: true, filterMode: "include", selected: ["sci"], available: [] }}
      />,
    ),
  );
  expect(api.documentJournalRank).not.toHaveBeenCalled();
  expect(host.textContent).toBe("");
  await act(async () => root.unmount());
});

it("reuses the server cache for every lookup", async () => {
  vi.mocked(api.documentJournalRank).mockClear();
  vi.mocked(api.documentJournalRank).mockResolvedValue({
    status: "notFound",
    badges: [],
  });
  const host = document.createElement("div");
  const root = createRoot(host);
  const config = {
    enabled: true,
    hasKey: true,
    filterMode: "include" as const,
    selected: ["sci"],
    available: [],
  };
  for (const id of ["first", "second"]) {
    await act(async () =>
      root.render(<JournalRankBadges id={id} venue="Nature" config={config} />),
    );
  }
  expect(vi.mocked(api.documentJournalRank).mock.calls).toEqual([
    ["first"],
    ["second"],
  ]);
  await act(async () => root.unmount());
});

it("reloads cached ratings when only the venue abbreviation changes and ignores an older response", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(api.documentJournalRank).mockReset();
  let resolveOldRequest!: (value: JournalRankResult) => void;
  const oldRequest = new Promise<JournalRankResult>((resolve) => {
    resolveOldRequest = resolve;
  });
  vi.mocked(api.documentJournalRank)
    .mockReturnValueOnce(oldRequest)
    .mockResolvedValueOnce({
      status: "found",
      badges: [{ key: "ccf", name: "CCF", value: "A" }],
    });
  const host = document.createElement("div");
  const root = createRoot(host);
  const config = {
    enabled: true,
    hasKey: true,
    filterMode: "include" as const,
    selected: ["ccf"],
    available: [],
  };
  await act(async () =>
    root.render(
      <JournalRankBadges
        id="paper"
        venue="International Conference on Long-Tail Engineering"
        venueShort="OLD"
        config={config}
      />,
    ),
  );
  await act(async () =>
    root.render(
      <JournalRankBadges
        id="paper"
        venue="International Conference on Long-Tail Engineering"
        venueShort="ICLTE"
        config={config}
      />,
    ),
  );
  expect(api.documentJournalRank).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain("CCF A");
  await act(async () =>
    resolveOldRequest({
      status: "found",
      badges: [{ key: "ccf", name: "CCF", value: "C" }],
    }),
  );
  expect(host.textContent).toContain("CCF A");
  expect(host.textContent).not.toContain("CCF C");
  await act(async () => root.unmount());
});

it("matches selected indicators through alias keys", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(api.documentJournalRank).mockResolvedValue({
    status: "found",
    badges: [
      { key: "cssci", name: "CSSCI", value: "CSSCI", aliases: ["custom:u-cssci"] },
      { key: "jci", name: "JCI", value: "0.94" },
    ],
  });
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <JournalRankBadges
        id="paper"
        venue="Journal of Machine Learning Research"
        config={{
          enabled: true,
          hasKey: true,
          filterMode: "include",
          selected: ["custom:u-cssci"],
          available: [],
        }}
      />,
    ),
  );
  expect(host.textContent).toContain("CSSCI CSSCI");
  expect(host.textContent).not.toContain("JCI");
  await act(async () => root.unmount());
});

it("hides indicators selected through alias keys in exclusion mode", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(api.documentJournalRank).mockResolvedValue({
    status: "found",
    badges: [
      { key: "cssci", name: "CSSCI", value: "CSSCI", aliases: ["custom:u-cssci"] },
      { key: "jci", name: "JCI", value: "0.94" },
    ],
  });
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <JournalRankBadges
        id="paper"
        venue="Journal of Machine Learning Research"
        config={{
          enabled: true,
          hasKey: true,
          filterMode: "exclude",
          selected: ["custom:u-cssci"],
          available: [],
        }}
      />,
    ),
  );
  expect(host.textContent).not.toContain("CSSCI");
  expect(host.textContent).toContain("JCI 0.94");
  await act(async () => root.unmount());
});

