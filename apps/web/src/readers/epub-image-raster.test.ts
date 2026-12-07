// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { svgSize } from "./epub-image-raster";

const root = (attributes: string) =>
  new DOMParser().parseFromString(
    `<svg xmlns="http://www.w3.org/2000/svg" ${attributes}/>`,
    "image/svg+xml",
  ).documentElement;

describe("svgSize", () => {
  it("uses the viewBox when width and height are missing", () => {
    expect(svgSize(root('viewBox="0.0 0.0 1050.0 640.0"'))).toEqual({
      width: 1050,
      height: 640,
    });
  });
  it("keeps the viewBox ratio when only one side is given", () => {
    expect(svgSize(root('width="200" viewBox="0 0 100 50"'))).toEqual({
      width: 200,
      height: 100,
    });
  });
  it("ignores relative lengths and fails without any size", () => {
    expect(
      svgSize(root('width="100%" height="100%" viewBox="0,0,40,30"')),
    ).toEqual({ width: 40, height: 30 });
    expect(svgSize(root('width="100%"'))).toBeUndefined();
  });
});
