import { expect, it, vi } from "vitest";
import type { DocumentLocation } from "@neoread/core";
import { destinationPoint, parseDestinationHash } from "./pdf-link-preview";
import { ReferenceNavigation } from "../reference-navigation";

it("parses PDF.js internal link hashes", () => {
  const explicit = [{ num: 12, gen: 0 }, { name: "XYZ" }, 72, 700, null];
  expect(parseDestinationHash("#" + escape(JSON.stringify(explicit)))).toEqual({
    dest: explicit,
  });
  expect(parseDestinationHash("#cite.vaswani2017")).toEqual({
    dest: "cite.vaswani2017",
  });
  expect(parseDestinationHash("#nameddest=fig%3A3")).toEqual({
    dest: "fig:3",
  });
  expect(parseDestinationHash("#page=4&zoom=auto")).toEqual({ page: 4 });
  expect(parseDestinationHash("#")).toEqual({});
});

it("reads the target point of each destination mode", () => {
  const ref = { num: 1, gen: 0 };
  expect(destinationPoint([ref, { name: "XYZ" }, 300, 500, 0])).toEqual({
    left: 300,
    top: 500,
  });
  expect(destinationPoint([ref, { name: "FitH" }, 640])).toEqual({
    left: null,
    top: 640,
  });
  expect(destinationPoint([ref, { name: "FitR" }, 10, 20, 30, 40])).toEqual({
    left: 10,
    top: 40,
  });
  expect(destinationPoint([ref, { name: "Fit" }])).toEqual({
    left: null,
    top: null,
  });
});

it("records each PDF link and drops the forward branch after a new link", async () => {
  const origin: DocumentLocation = { type: "pdf", page: 2, y: 0.3 };
  const reader = {
    getLocation: () => ({ type: "pdf" as const, page: 12 }),
    goTo: vi.fn().mockResolvedValue(undefined),
  };
  const navigation = new ReferenceNavigation(reader);
  navigation.remember(origin);
  navigation.remember({ type: "pdf", page: 9 });
  await navigation.move("back");
  expect(reader.goTo).toHaveBeenLastCalledWith({ type: "pdf", page: 9 });
  expect(navigation.canForward).toBe(true);
  navigation.remember({ type: "pdf", page: 7 });
  expect(navigation.canForward).toBe(false);
  await navigation.move("back");
  await navigation.move("back");
  expect(reader.goTo).toHaveBeenLastCalledWith(origin);
});
