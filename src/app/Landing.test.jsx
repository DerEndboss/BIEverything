import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import Landing from "./Landing.jsx";
import { salesPlateData } from "../core/samples.js";

afterEach(cleanup);

const mount = () => render(<Landing dragging={false} theme="dark" onTheme={() => {}} onPick={() => {}} onSample={vi.fn()} />);

describe("Landing hero plate", () => {
  it("is filled with figures measured from the real sales sample, not an empty skeleton", () => {
    const { container } = mount();
    const plate = container.querySelector("svg.plate");
    const data = salesPlateData();
    expect(plate).toHaveAttribute("aria-hidden", "true");
    expect(plate.textContent).toContain("sales.csv");
    expect(plate.textContent).toContain("600 rows");
    expect(plate.textContent).toContain(data.months[data.peak].label);
    expect(plate.textContent).toContain(Math.round(data.revenue).toLocaleString("en-US"));
    expect(plate.querySelectorAll("rect.plate-bar")).toHaveLength(12);
    expect(plate.querySelectorAll("rect.plate-bar-accent")).toHaveLength(1); // only the finding is accented
  });

  it("reads out the month under the pointer, then goes back to the file name", () => {
    const { container } = mount();
    const head = () => container.querySelector(".plate-head").textContent;
    const hits = container.querySelectorAll(".plate-hit");
    fireEvent.pointerEnter(hits[2]);
    expect(head()).toBe("Mar 2025");
    fireEvent.pointerLeave(container.querySelector(".plate-hit").parentNode.parentNode);
    expect(head()).toBe("sales.csv");
  });

  it("keeps the headline text in a column the page grid is masked behind, and the paste hint is a plain element the CSS hides on touch", () => {
    const { container } = mount();
    expect(container.querySelector(".zone-copy h1")).toBeInTheDocument();
    expect(container.querySelector(".zone-copy .hint")).toHaveTextContent("Ctrl+V");
    const css = readFileSync(resolve(import.meta.dirname, "app.css"), "utf8");
    expect(css).toMatch(/\.zone-copy::before/);
    expect(css).toMatch(/@media \(hover: none\), \(pointer: coarse\) \{\s*\.hint/);
    expect(screen.getByRole("button", { name: "Choose a file" })).toBeInTheDocument();
  });
});
