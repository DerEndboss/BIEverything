import { describe, it, expect } from "vitest";
import { classify, SHAPE, parseNumber, parseDate, dateShape, serialToMs, isNullToken, reg } from "./values.js";

describe("parseNumber", () => {
  it("handles US and EU grouping", () => {
    expect(parseNumber("1,234.56")).toBe(1234.56);
    expect(parseNumber("1.234,56", true)).toBe(1234.56);
    expect(parseNumber("3,14", true)).toBe(3.14);
    expect(parseNumber("3.14", true)).toBe(3.14);
    expect(parseNumber("-12")).toBe(-12);
    expect(parseNumber("1e3")).toBe(1000);
  });
  it("strips currency and percent decoration", () => {
    expect(parseNumber("$1,200")).toBe(1200);
    expect(parseNumber("€ 5.5")).toBe(5.5);
    expect(parseNumber("12%")).toBe(12);
    expect(parseNumber("-$4")).toBe(-4);
  });
  it("rejects ids with leading zeros, unsafe integers and text", () => {
    expect(parseNumber("007")).toBeNaN();
    expect(parseNumber("01234")).toBeNaN();
    expect(parseNumber("12345678901234567890")).toBeNaN();
    expect(parseNumber("abc")).toBeNaN();
    expect(parseNumber("1e999")).toBeNaN();
    expect(parseNumber("0.5")).toBe(0.5);
  });
  it("keeps huge floats", () => {
    expect(parseNumber("9.99e307")).toBe(9.99e307);
  });
});

describe("parseDate", () => {
  const iso = (ms) => new Date(ms).toISOString();
  it("parses ISO with and without time/zone", () => {
    expect(iso(parseDate("2024-03-05"))).toBe("2024-03-05T00:00:00.000Z");
    expect(iso(parseDate("2024-03-05T10:20:30Z"))).toBe("2024-03-05T10:20:30.000Z");
    expect(iso(parseDate("2024-03-05 10:20"))).toBe("2024-03-05T10:20:00.000Z");
    expect(iso(parseDate("2024-03-05T10:00:00+02:00"))).toBe("2024-03-05T08:00:00.000Z");
  });
  it("parses German and slash formats with a given order", () => {
    expect(iso(parseDate("05.03.2024"))).toBe("2024-03-05T00:00:00.000Z");
    expect(iso(parseDate("03/05/2024", "mdy"))).toBe("2024-03-05T00:00:00.000Z");
    expect(iso(parseDate("03/05/2024", "dmy"))).toBe("2024-05-03T00:00:00.000Z");
    expect(iso(parseDate("2024/03/05"))).toBe("2024-03-05T00:00:00.000Z");
  });
  it("parses month names and 12h clocks", () => {
    expect(iso(parseDate("5 Mar 2024"))).toBe("2024-03-05T00:00:00.000Z");
    expect(iso(parseDate("March 5, 2024"))).toBe("2024-03-05T00:00:00.000Z");
    expect(iso(parseDate("03/05/2024 1:30 PM"))).toBe("2024-03-05T13:30:00.000Z");
    expect(iso(parseDate("2024-03"))).toBe("2024-03-01T00:00:00.000Z");
  });
  it("rejects impossible dates", () => {
    expect(parseDate("2024-02-30")).toBeNaN();
    expect(parseDate("31.04.2024")).toBeNaN();
    expect(parseDate("2023-02-29")).toBeNaN();
    expect(iso(parseDate("2024-02-29"))).toBe("2024-02-29T00:00:00.000Z");
    expect(parseDate("hello")).toBeNaN();
  });
  it("excel serial", () => {
    expect(new Date(serialToMs(45292)).toISOString()).toBe("2024-01-01T00:00:00.000Z");
  });
});

describe("classify", () => {
  it("separates shapes", () => {
    expect(classify("42")).toBe(SHAPE.INT);
    expect(classify("4.2")).toBe(SHAPE.DEC);
    expect(classify("yes")).toBe(SHAPE.BOOL);
    expect(classify("2024-01-02")).toBe(SHAPE.DATE);
    expect(classify("hello world")).toBe(SHAPE.TEXT);
    expect(classify("")).toBe(SHAPE.NULL);
    expect(classify("N/A")).toBe(SHAPE.NULL);
    expect(classify(null)).toBe(SHAPE.NULL);
    expect(classify(NaN)).toBe(SHAPE.NULL);
    expect(classify(true)).toBe(SHAPE.BOOL);
    expect(classify(new Date(0))).toBe(SHAPE.DATE);
    expect(classify(3)).toBe(SHAPE.INT);
    expect(classify(3.5)).toBe(SHAPE.DEC);
    expect(classify({ a: 1 })).toBe(SHAPE.TEXT);
    expect(reg.text).toBe('{"a":1}');
  });
  it("flags ambiguous slash dates and gathers day/month evidence", () => {
    expect(dateShape("03/05/2024")).toBe(2);
    expect(dateShape("25/05/2024")).toBe(1);
    expect(reg.dmy).toBe(true);
    expect(dateShape("05/25/2024")).toBe(1);
    expect(reg.mdy).toBe(true);
  });
  it("keeps zip codes and long ids as text", () => {
    expect(classify("01234")).toBe(SHAPE.TEXT);
    expect(classify("12345678901234567890")).toBe(SHAPE.TEXT);
  });
  it("null tokens", () => {
    expect(isNullToken("NULL")).toBe(true);
    expect(isNullToken("value")).toBe(false);
  });
});
