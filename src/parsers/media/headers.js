// Header readers for common binary formats: pure functions over the first bytes, returning [{k,v}] facts.
import { u16, u32, u64, asciiAt } from "./util.js";

const ELF_TYPE = { 1: "relocatable object", 2: "executable", 3: "shared object or PIE executable", 4: "core dump" };
const ELF_MACHINE = { 3: "x86", 8: "MIPS", 20: "PowerPC", 21: "PowerPC 64", 40: "ARM", 62: "x86-64", 183: "AArch64", 243: "RISC-V" };

export function elfFacts(h) {
  const le = h[5] !== 2;
  const is64 = h[4] === 2;
  const type = u16(h, 16, le);
  const machine = u16(h, 18, le);
  const entry = is64 ? u64(h, 24, le) : u32(h, 24, le);
  return [
    { k: "Class", v: is64 ? "64-bit" : "32-bit" },
    { k: "Byte order", v: le ? "little-endian" : "big-endian" },
    { k: "Object type", v: ELF_TYPE[type] || `type ${type}` },
    { k: "Machine", v: ELF_MACHINE[machine] || `0x${machine.toString(16)}` },
    { k: "Entry point", v: `0x${entry.toString(16)}` },
    { k: "Program headers", v: String(u16(h, is64 ? 56 : 44, le)) },
    { k: "Section headers", v: String(u16(h, is64 ? 60 : 48, le)) },
  ];
}

const PE_MACHINE = { 0x14c: "x86", 0x8664: "x86-64", 0x1c0: "ARM", 0xaa64: "ARM64", 0x200: "Itanium" };
const PE_SUBSYSTEM = { 1: "native", 2: "Windows GUI", 3: "Windows console", 9: "Windows CE", 10: "EFI application" };

export function peFacts(h) {
  const pe = u32(h, 60);
  if (pe + 26 > h.length || asciiAt(h, pe, 4) !== "PE\0\0") return [{ k: "Header", v: "DOS stub only (no PE header in the first bytes)" }];
  const machine = u16(h, pe + 4);
  const stamp = u32(h, pe + 8);
  const chars = u16(h, pe + 22);
  const magic = u16(h, pe + 24);
  const out = [
    { k: "Machine", v: PE_MACHINE[machine] || `0x${machine.toString(16)}` },
    { k: "Sections", v: String(u16(h, pe + 6)) },
    { k: "Kind", v: chars & 0x2000 ? "DLL (library)" : "executable" },
    { k: "Format", v: magic === 0x20b ? "PE32+ (64-bit)" : magic === 0x10b ? "PE32 (32-bit)" : `optional header 0x${magic.toString(16)}` },
  ];
  if (stamp > 0) out.push({ k: "Link timestamp", v: new Date(stamp * 1000).toISOString().slice(0, 19).replace("T", " ") + " UTC (can be faked or zeroed)" });
  const sub = u16(h, pe + 24 + 68);
  if (PE_SUBSYSTEM[sub]) out.push({ k: "Subsystem", v: PE_SUBSYSTEM[sub] });
  return out;
}

const MACHO_CPU = { 7: "x86", 0x1000007: "x86-64", 12: "ARM", 0x100000c: "ARM64" };
const MACHO_TYPE = { 1: "object file", 2: "executable", 6: "dynamic library", 8: "bundle", 10: "debug symbols" };

export function machoFacts(h) {
  const le = h[0] === 0xcf || h[0] === 0xce;
  const cpu = u32(h, 4, le);
  const type = u32(h, 12, le);
  return [
    { k: "CPU", v: MACHO_CPU[cpu] || `0x${cpu.toString(16)}` },
    { k: "File type", v: MACHO_TYPE[type] || `type ${type}` },
    { k: "Load commands", v: String(u32(h, 16, le)) },
  ];
}

const SQLITE_ENC = { 1: "UTF-8", 2: "UTF-16 little-endian", 3: "UTF-16 big-endian" };

export function sqliteFacts(h, size) {
  const rawPage = u16(h, 16, false);
  const pageSize = rawPage === 1 ? 65536 : rawPage;
  const pages = u32(h, 28, false);
  const out = [
    { k: "Page size", v: `${pageSize} bytes` },
    { k: "Pages", v: `${pages.toLocaleString("en-US")} (${pageSize && pages ? (pageSize * pages === size ? "matches the file size" : "header count differs from file size") : "unknown"})` },
    { k: "Text encoding", v: SQLITE_ENC[u32(h, 56, false)] || "unknown" },
    { k: "Schema version", v: String(u32(h, 40, false)) },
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
    { k: "Version", v: String(u32(h, 4)) },
    { k: "Sections seen in the header", v: seen.join(", ") || "none" },
  ];
}

export function fontFacts(h) {
  const tag = asciiAt(h, 0, 4);
  if (tag === "wOFF" || tag === "wOF2") {
    return [
      { k: "Container", v: tag === "wOFF" ? "WOFF (zlib-compressed tables)" : "WOFF2 (Brotli-compressed tables)" },
      { k: "Tables", v: String(u16(h, 12, false)) },
      { k: "Uncompressed font size", v: `${u32(h, 16, false).toLocaleString("en-US")} bytes` },
    ];
  }
  const n = u16(h, 4, false);
  const tags = [];
  for (let i = 0; i < n && 12 + i * 16 + 4 <= h.length; i += 1) tags.push(asciiAt(h, 12 + i * 16, 4).trim());
  return [
    { k: "Flavour", v: tag === "OTTO" ? "OpenType with CFF outlines" : tag === "ttcf" ? "TrueType collection" : "TrueType outlines" },
    { k: "Tables", v: `${n}: ${tags.join(", ")}` },
  ];
}

export function javaClassFacts(h) {
  const major = u16(h, 6, false);
  return [
    { k: "Class file version", v: `${major}.${u16(h, 4, false)}` },
    { k: "Compiled for", v: major >= 45 ? `Java ${major - 44}` : "unknown" },
  ];
}

const READERS = { elf: elfFacts, pe: peFacts, macho: machoFacts, sqlite: sqliteFacts, wasm: wasmFacts, font: fontFacts, "java-class": javaClassFacts };

/** Format specific header facts, or [] when the format has no reader or the head is too short. */
export function headerFacts(family, head, size) {
  const reader = READERS[family];
  if (!reader || head.length < 8) return [];
  try { return reader(head, size); } catch { return []; }
}
