import { describe, it, expect } from "vitest";
import { esc, fmtNum, fmtCompact, fmtAxis, fmtKpi, fmtPct, fmtBytes, fmtDate, fmtCell, fmtValue, toNum, safeHex, inkOn, clip, fmtTimeTick } from "./format.js";

describe("format helpers", () => {
  it("escapes all HTML-significant characters", () => {
    expect(esc(`<img src=x onerror="a('b')">&`)).toBe("&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&amp;");
    expect(esc(null)).toBe("");
    expect(esc(0)).toBe("0");
  });
  it("formats numbers", () => {
    expect(fmtNum(12408)).toBe("12,408");
    expect(fmtNum(1234.567)).toBe("1,234.57");
    expect(fmtNum(0.12345678)).toBe("0.12346");
    expect(fmtNum(NaN)).toBe("—");
    expect(fmtCompact(12900000)).toBe("12.9M");
    expect(fmtCompact(999)).toBe("999");
    expect(fmtAxis(2500, 500)).toBe("2,500");
    expect(fmtAxis(0.25, 0.05)).toBe("0.25");
    expect(fmtAxis(25000, 5000)).toBe("25K");
    expect(fmtKpi(1500000)).toBe("1.5M");
    expect(fmtKpi(999999)).toBe("999,999");
  });
  it("formats percentages, bytes and dates", () => {
    expect(fmtPct(0.832)).toBe("83%");
    expect(fmtPct(0.832, 1)).toBe("83.2%");
    expect(fmtPct(1)).toBe("100%");
    expect(fmtBytes(0)).toBe("0 B");
    expect(fmtBytes(1536)).toBe("1.5 KB");
    expect(fmtBytes(5 * 1024 * 1024)).toBe("5 MB");
    expect(fmtDate(Date.UTC(2026, 11, 14))).toBe("2026-12-14");
    expect(fmtDate(Date.UTC(2026, 11, 14, 9, 5))).toBe("2026-12-14 09:05");
    expect(fmtDate("2026-01-02")).toBe("2026-01-02");
    expect(fmtDate("not a date")).toBe("not a date");
  });
  it("formats table cells by type", () => {
    expect(fmtCell("number", 1234.5)).toBe("1,234.5");
    expect(fmtCell("number", "abc")).toBe("abc");
    expect(fmtCell("bool", true)).toBe("true");
    expect(fmtCell("bool", "false")).toBe("false");
    expect(fmtCell("string", null)).toBe("—");
    expect(fmtCell("string", { a: 1 })).toBe('{"a":1}');
    expect(fmtValue(2048, "bytes")).toBe("2 KB");
    expect(fmtValue(5, "ms")).toBe("5 ms");
  });
  it("sanitises colours and picks readable ink", () => {
    expect(safeHex("#abc")).toBe("#abc");
    expect(safeHex('#fff" onmouseover="x')).toBeNull();
    expect(safeHex("red")).toBeNull();
    expect(inkOn("#ffffff")).toBe("#0b0b0b");
    expect(inkOn("#102030")).toBe("#ffffff");
  });
  it("converts and clips", () => {
    expect(toNum("12")).toBe(12);
    expect(toNum("")).toBeNull();
    expect(toNum(Infinity)).toBeNull();
    expect(clip("abcdef", 4)).toBe("abc…");
    expect(fmtTimeTick(Date.UTC(2025, 2, 1), 30 * 864e5)).toBe("Mar 2025");
    expect(fmtTimeTick(Date.UTC(2025, 0, 1), 365 * 864e5)).toBe("2025");
  });
});
