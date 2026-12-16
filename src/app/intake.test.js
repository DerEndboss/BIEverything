import { describe, expect, it } from "vitest";
import {
  filesFromClipboard, filesFromDataTransfer, filesFromDroppedText, filesFromInput, hasFiles, hasTextOrLink, isJunk, nameForPastedText,
} from "./intake.js";

const dirEntry = (name, children) => ({
  isDirectory: true, isFile: false, name, fullPath: `/${name}`,
  createReader() {
    let done = false;
    return { readEntries: (ok) => { ok(done ? [] : children); done = true; } };
  },
});
const fileEntry = (name, path) => ({ isDirectory: false, isFile: true, name, fullPath: path, file: (ok) => ok(new File(["x"], name)) });

describe("intake", () => {
  it("names pasted text so the right reader is chosen", () => {
    expect(nameForPastedText('{"a":1}')).toBe("pasted.json");
    expect(nameForPastedText("[1,2,3]")).toBe("pasted.json");
    expect(nameForPastedText("a\tb\n1\t2\n3\t4")).toBe("pasted.tsv");
    expect(nameForPastedText("a,b\n1,2\n3,4")).toBe("pasted.csv");
    expect(nameForPastedText("just words\nand more words")).toBe("pasted.txt");
    expect(nameForPastedText("{broken")).toBe("pasted.txt");
  });

  it("clipboard: files win over text, empty text yields nothing", () => {
    const f = new File(["x"], "a.png");
    expect(filesFromClipboard({ files: [f], getData: () => "ignored" }).files).toEqual([f]);
    expect(filesFromClipboard({ files: [], getData: () => "  " }).files).toEqual([]);
    expect(filesFromClipboard(null).files).toEqual([]);
  });

  it("walks dropped folders recursively, keeps relative paths, skips junk and reports the cap", async () => {
    const tree = dirEntry("pack", [fileEntry("a.csv", "/pack/a.csv"), fileEntry(".DS_Store", "/pack/.DS_Store"), dirEntry("sub", [fileEntry("b.csv", "/pack/sub/b.csv"), fileEntry("c.csv", "/pack/sub/c.csv")])]);
    const dt = { items: [{ kind: "file", webkitGetAsEntry: () => tree }], files: [] };
    const { files, skipped } = await filesFromDataTransfer(dt, 2);
    expect(files.map((f) => f.name)).toEqual(["pack/a.csv", "pack/sub/b.csv"]);
    expect(skipped).toBe(1);
  });

  it("plain multi-file drops pass through and the input helper caps too", async () => {
    const list = [new File(["1"], "a"), new File(["2"], "b"), new File(["3"], "c")];
    expect((await filesFromDataTransfer({ items: [], files: list })).files).toHaveLength(3);
    expect(filesFromInput(list, 2)).toMatchObject({ skipped: 1 });
  });

  it("filters system files by their last path segment, also when a folder input prefixes the folder name", () => {
    expect(["a/.DS_Store", "Thumbs.db", "x\\y\\desktop.ini"].map(isJunk)).toEqual([true, true, true]);
    expect(isJunk("junk/data.csv")).toBe(false);
    const named = (path) => Object.defineProperty(new File(["x"], path.split("/").pop()), "webkitRelativePath", { value: path });
    const picked = filesFromInput([named("junk/.DS_Store"), named("junk/Thumbs.db")]);
    expect(picked).toMatchObject({ files: [], ignored: 2 });
    const mixed = filesFromInput([named("junk/.DS_Store"), named("junk/sales.csv")]);
    expect(mixed.files.map((f) => f.name)).toEqual(["junk/sales.csv"]);
    expect(mixed.ignored).toBe(1);
  });

  it("counts junk skipped while walking a dropped folder", async () => {
    const tree = dirEntry("pack", [fileEntry(".DS_Store", "/pack/.DS_Store"), fileEntry("Thumbs.db", "/pack/Thumbs.db")]);
    const out = await filesFromDataTransfer({ items: [{ kind: "file", webkitGetAsEntry: () => tree }], files: [] });
    expect(out).toMatchObject({ files: [], ignored: 2 });
  });

  it("recognises file drags and text or link drags separately", () => {
    expect(hasFiles({ types: ["Files"] })).toBe(true);
    expect(hasFiles({ types: ["text/plain"] })).toBe(false);
    expect(hasTextOrLink({ types: ["text/uri-list"] })).toBe(true);
    expect(hasTextOrLink({ types: ["Files"] })).toBe(false);
    expect(hasTextOrLink(null)).toBe(false);
  });

  it("a dropped link is flagged and never turned into a file; dropped text is analysed like a paste", () => {
    const data = (map) => ({ getData: (type) => map[type] || "" });
    expect(filesFromDroppedText(data({ "text/uri-list": "https://example.com/x.csv", "text/plain": "https://example.com/x.csv" }))).toMatchObject({ files: [], link: true });
    expect(filesFromDroppedText(data({ "text/uri-list": "# comment\r\nhttps://example.com/a" }))).toMatchObject({ files: [], link: true });
    const text = filesFromDroppedText(data({ "text/plain": "a,b\n1,2\n3,4\n" }));
    expect(text.link).toBe(false);
    expect(text.files.map((f) => f.name)).toEqual(["pasted.csv"]);
    expect(filesFromDroppedText(data({}))).toMatchObject({ files: [], link: false });
  });
});
