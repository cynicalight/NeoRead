// @vitest-environment jsdom
import { expect, it } from "vitest";
import { PDFTextLayerScale } from "./pdf-text-scale";

it("pins a text layer at its scale and follows later zooms with a transform", () => {
  const host = document.createElement("div");
  host.innerHTML =
    '<div class="page"><div class="textLayer" data-main-rotation="0"></div></div>' +
    '<div class="page"><div class="textLayer" data-main-rotation="90"></div></div>';
  document.body.append(host);
  const [layer, rotated] = host.querySelectorAll<HTMLElement>(".textLayer");
  layer.style.setProperty("--scale-factor", "1.333");
  layer.style.setProperty("--total-scale-factor", "1.333");
  let scale = 1;
  const text = new PDFTextLayerScale(host, () => scale);
  text.pin(layer);
  text.pin(rotated);
  expect(layer.dataset.fixedScale).toBe("1");
  expect(layer.style.getPropertyValue("--total-scale-factor")).toBe("1.333");
  expect(layer.style.transform).toBe("");
  // Rotated layers keep PDF.js's own placement and re-layout.
  expect(rotated.hasAttribute("data-fixed-scale")).toBe(false);

  scale = 2.5;
  text.update();
  expect(layer.style.transform).toBe("scale(2.5)");
  // A re-render at the new scale keeps the scale the spans were sized for.
  text.pin(layer);
  expect(layer.dataset.fixedScale).toBe("1");
  expect(layer.style.transform).toBe("scale(2.5)");
  scale = 1;
  text.update();
  expect(layer.style.transform).toBe("");
  host.remove();
});
