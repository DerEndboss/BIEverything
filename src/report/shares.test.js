import { describe, it, expect } from "vitest";
import { renderReport } from "./render.js";

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const palette = [
  { hex: "#7cc278", share: 0.14 },
  { hex: "#7c3a78", share: 0.14 },
  { hex: "#c87f78", share: 0.13 },
  { hex: "#112233", share: 0.12 },
  { hex: "#445566", share: 0.15 },
  { hex: "#778899", share: 0.12 },
];

function profile(sections) {
  return { version: 1, file: { name: "x.jpg", size: 1, mime: "image/jpeg", ext: "jpg" }, kind: "image", title: "x", headline: "x", insights: [], tabs: [{ id: "t", title: "T", sections }] };
}

describe("palette and swatch shares are raw shares of all pixels", () => {
  it("prints the raw share when the shown colours sum to 0.8", () => {
    const html = renderReport(profile([{ id: "im", type: "image", title: "Pic", dataUrl: PNG, palette }]), {});
    const labels = [...html.matchAll(/<span class="pl-s">([^<]*)<\/span>/g)].map((m) => m[1]);
    expect(labels.slice(0, 6)).toEqual(["14%", "14%", "13%", "12%", "15%", "12%"]);
    expect(html).not.toContain("18%");
  });

  it("swatch strip and table use the same raw shares", () => {
    const colors = palette.map((c, i) => ({ ...c, name: `c${i}` }));
    const html = renderReport(profile([{ id: "sw", type: "swatches", title: "Colours", colors }]), {});
    const strip = [...html.matchAll(/<span>(\d+%)<\/span>/g)].map((m) => m[1]);
    expect(strip).toEqual(["14%", "14%", "13%", "12%", "15%", "12%"]);
    expect(html).not.toContain("17.5%");
    const table = [...html.matchAll(/<td[^>]*>(\d+(?:\.\d+)?%)<\/td>/g)].map((m) => m[1]);
    expect(table.length === 0 || table.slice(0, 6).join() === "14%,14%,13%,12%,15%,12%").toBe(true);
  });

  it("still scales shares that overshoot 1", () => {
    const colors = [{ hex: "#111111", share: 3 }, { hex: "#eeeeee", share: 1 }];
    const html = renderReport(profile([{ id: "sw", type: "swatches", title: "C", colors }]), {});
    expect(html).toContain("75%");
  });
});
