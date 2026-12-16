import { describe, expect, it } from "vitest";
import { mergeCounters } from "./counters.js";

describe("mergeCounters", () => {
  it("lets a parser's 'bytes' advance the head read's 'bytesRead' instead of showing two byte counters", () => {
    let c = mergeCounters({}, { bytesRead: 0, size: 209715200 });
    c = mergeCounters(c, { bytes: 192937984 });
    expect(c).toEqual({ bytesRead: 192937984, size: 209715200 });
    expect(Object.keys(c)).not.toContain("bytes");
  });

  it("keeps unrelated counters and tolerates missing input", () => {
    expect(mergeCounters({ rows: 5 }, { cols: 3 })).toEqual({ rows: 5, cols: 3 });
    expect(mergeCounters(undefined, null)).toEqual({});
  });
});
