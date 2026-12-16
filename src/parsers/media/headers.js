// Header readers for common binary formats: pure functions over the first bytes, returning [{k,v}] facts.
import { u16, u32, u64, asciiAt, listJoin } from "./util.js";
import { tr, msg, num } from "../../i18n/core.js";

const ELF_TYPE = { 1: msg("relocatable object"), 2: msg("executable"), 3: msg("shared object or PIE executable"), 4: msg("core dump") };
const ELF_MACHINE = { 3: "x86", 8: "MIPS", 20: "PowerPC", 21: "PowerPC 64", 40: "ARM", 62: "x86-64", 183: "AArch64", 243: "RISC-V" };

export function elfFacts(h) {
  const le = h[5] !== 2;
  const is64 = h[4] === 2;
  const type = u16(h, 16, le);
  const machine = u16(h, 18, le);
  const entry = is64 ? u64(h, 24, le) : u32(h, 24, le);
  return [
    { k: tr("Class"), v: is64 ? tr("64-bit") : tr("32-bit") },
    { k: tr("Byte order"), v: le ? tr("little-endian") : tr("big-endian") },
    { k: tr("Object type"), v: ELF_TYPE[type] ? tr(ELF_TYPE[type]) : tr("type {id}", { id: type }) },
    { k: tr("Machine"), v: ELF_MACHINE[machine] || `0x${machine.toString(16)}` },
    { k: tr("Entry point"), v: `0x${entry.toString(16)}` },
    { k: tr("Program headers"), v: String(u16(h, is64 ? 56 : 44, le)) },
    { k: tr("Section headers"), v: String(u16(h, is64 ? 60 : 48, le)) },
  ];
}

const PE_MACHINE = { 0x14c: "x86", 0x8664: "x86-64", 0x1c0: "ARM", 0xaa64: "ARM64", 0x200: "Itanium" };
const PE_SUBSYSTEM = { 1: msg("native"), 2: "Windows GUI", 3: msg("Windows console"), 9: "Windows CE", 10: msg("EFI application") };

function peFormat(magic) {
  if (magic === 0x20b) return "PE32+ (64-bit)";
  return magic === 0x10b ? "PE32 (32-bit)" : tr("optional header 0x{hex}", { hex: magic.toString(16) });
}

export function peFacts(h) {
  const pe = u32(h, 60);
  if (pe + 26 > h.length || asciiAt(h, pe, 4) !== "PE\0\0") return [{ k: tr("Header"), v: tr("DOS stub only (no PE header in the first bytes)") }];
  const machine = u16(h, pe + 4);
  const stamp = u32(h, pe + 8);
  const chars = u16(h, pe + 22);
  const magic = u16(h, pe + 24);
  const out = [
    { k: tr("Machine"), v: PE_MACHINE[machine] || `0x${machine.toString(16)}` },
    { k: tr("Sections"), v: String(u16(h, pe + 6)) },
    { k: tr("Kind"), v: chars & 0x2000 ? tr("DLL (library)") : tr("executable") },
    { k: tr("Format"), v: peFormat(magic) },
  ];
  if (stamp > 0) out.push({ k: tr("Link timestamp"), v: tr("{time} UTC (can be faked or zeroed)", { time: new Date(stamp * 1000).toISOString().slice(0, 19).replace("T", " ") }) });
  const sub = u16(h, pe + 24 + 68);
  if (PE_SUBSYSTEM[sub]) out.push({ k: tr("Subsystem"), v: tr(PE_SUBSYSTEM[sub]) });
  return out;
}

const MACHO_CPU = { 7: "x86", 0x1000007: "x86-64", 12: "ARM", 0x100000c: "ARM64" };
const MACHO_TYPE = { 1: msg("object file"), 2: msg("executable"), 6: msg("dynamic library"), 8: msg("bundle"), 10: msg("debug symbols") };

export function machoFacts(h) {
  const le = h[0] === 0xcf || h[0] === 0xce;
  const cpu = u32(h, 4, le);
  const type = u32(h, 12, le);
  return [
    { k: "CPU", v: MACHO_CPU[cpu] || `0x${cpu.toString(16)}` },
    { k: tr("File type"), v: MACHO_TYPE[type] ? tr(MACHO_TYPE[type]) : tr("type {id}", { id: type }) },
    { k: tr("Load commands"), v: String(u32(h, 16, le)) },
  ];
}

const SQLITE_ENC = { 1: "UTF-8", 2: msg("UTF-16 little-endian"), 3: msg("UTF-16 big-endian") };

function sqlitePages(pageSize, pages, size) {
  const n = num(pages);
  if (!pageSize || !pages) return tr("{n} (unknown)", { n });
  return pageSize * pages === size ? tr("{n} (matches the file size)", { n }) : tr("{n} (header count differs from file size)", { n });
}

export function sqliteFacts(h, size) {
  const rawPage = u16(h, 16, false);
  const pageSize = rawPage === 1 ? 65536 : rawPage;
  const pages = u32(h, 28, false);
  const out = [
    { k: tr("Page size"), v: tr("{n} bytes", { n: pageSize }) },
    { k: tr("Pages"), v: sqlitePages(pageSize, pages, size) },
    { k: tr("Text encoding"), v: tr(SQLITE_ENC[u32(h, 56, false)] || "unknown") },
    { k: tr("Schema version"), v: String(u32(h, 40, false)) },
  ];
  const userVersion = u32(h, 60, false);
  if (userVersion) out.push({ k: "user_version", v: String(userVersion) });
  return out;
}

const WASM_SECTIONS = { 0: "custom", 1: "type", 2: "import", 3: "function", 4: "table", 5: "memory", 6: "global", 7: "export", 8: "start", 9: "element", 10: "code", 11: "data", 12: "data count" };

function readLeb(h, pos) {
  let result = 0;
  let shift = 0;
  let p = pos;
  while (p < h.length && shift < 35) {
    const b = h[p];
    p += 1;
    result += (b & 0x7f) * 2 ** shift;
    shift += 7;
    if ((b & 0x80) === 0) return [result, p];
  }
  return [0, h.length];
}

export function wasmFacts(h) {
  const seen = [];
  let pos = 8;
  while (pos < h.length && seen.length < 24) {
    const id = h[pos];
    const [len, next] = readLeb(h, pos + 1);
    seen.push(WASM_SECTIONS[id] || `id ${id}`);
    pos = next + len;
  }
  return [
    { k: tr("Version"), v: String(u32(h, 4)) },
    { k: tr("Sections seen in the header"), v: listJoin(seen) || tr("none") },
  ];
}

export function fontFacts(h) {
  const tag = asciiAt(h, 0, 4);
  if (tag === "wOFF" || tag === "wOF2") {
    return [
      { k: tr("Container"), v: tag === "wOFF" ? tr("WOFF (zlib-compressed tables)") : tr("WOFF2 (Brotli-compressed tables)") },
      { k: tr("Tables"), v: String(u16(h, 12, false)) },
      { k: tr("Uncompressed font size"), v: tr("{n} bytes", { n: num(u32(h, 16, false)) }) },
    ];
  }
  const n = u16(h, 4, false);
  const tags = [];
  for (let i = 0; i < n && 12 + i * 16 + 4 <= h.length; i += 1) tags.push(asciiAt(h, 12 + i * 16, 4).trim());
  return [
    { k: tr("Flavour"), v: fontFlavour(tag) },
    { k: tr("Tables"), v: `${n}: ${tags.join(", ")}` },
  ];
}

function fontFlavour(tag) {
  if (tag === "OTTO") return tr("OpenType with CFF outlines");
  return tag === "ttcf" ? tr("TrueType collection") : tr("TrueType outlines");
}

export function javaClassFacts(h) {
  const major = u16(h, 6, false);
  return [
    { k: tr("Class file version"), v: `${major}.${u16(h, 4, false)}` },
    { k: tr("Compiled for"), v: major >= 45 ? `Java ${major - 44}` : tr("unknown") },
  ];
}

const READERS = { elf: elfFacts, pe: peFacts, macho: machoFacts, sqlite: sqliteFacts, wasm: wasmFacts, font: fontFacts, "java-class": javaClassFacts };

/** Format specific header facts, or [] when the format has no reader or the head is too short. */
export function headerFacts(family, head, size) {
  const reader = READERS[family];
  if (!reader || head.length < 8) return [];
  try { return reader(head, size); } catch { return []; }
}
