/**
 * THE DATA CONTRACT. Every parser produces a PartialProfile, the report engine
 * (src/report/render.js) turns a Profile into one standalone HTML document.
 * Everything here is plain JSON (no typed arrays, no Dates, no functions) so a
 * profile can cross a Web Worker boundary and be embedded in the exported HTML.
 *
 * @typedef {Object} Profile
 * @property {1} version
 * @property {FileInfo} file
 * @property {string} kind          'tabular'|'pdf'|'text'|'image'|'audio'|'video'|'archive'|'binary'|'empty'
 * @property {string} title         headline of the report, usually the file name
 * @property {string} [subtitle]    one line, e.g. "CSV · 12,408 rows · 14 columns"
 * @property {string} headline      ONE strong plain-English insight sentence
 * @property {Insight[]} insights   3-8 short findings, ordered by interest
 * @property {Tab[]} tabs           first tab = the story, last tab = "File DNA"
 * @property {string[]} [notes]     honest caveats (truncation, sampling, unsupported parts)
 *
 * @typedef {Object} FileInfo
 * @property {string} name @property {number} size @property {string} mime
 * @property {string} ext @property {number} [lastModified]
 *
 * @typedef {Object} Insight
 * @property {string} text @property {'info'|'good'|'warning'|'critical'|'fun'} [tone]
 *
 * @typedef {Object} Tab  @property {string} id @property {string} title @property {Section[]} sections
 *
 * Every Section: { id, type, title, subtitle?, insight?, span?: 3|4|6|8|12 (12-col grid, default 6), ...type fields }
 *
 * SECTION TYPES (fields besides the common ones):
 * kpis      { items:[{label,value,unit?,hint?,spark?:number[],status?:'good'|'warning'|'serious'|'critical'}] }   value is number|string
 * bar       { orientation?:'h'|'v', data:[{label,value,group?}], valueLabel?, stacked? }
 * histogram { bins:[{x0,x1,count}], unit?, markers?:[{x,label}] }
 * line      { series:[{name,points:[{x,y}]}], xType:'time'|'linear'|'category', xLabel?, yLabel?, area? }   time x = epoch ms
 * donut     { data:[{label,value,color?}], centerLabel? }
 * heatmap   { rows:string[], cols:string[], values:(number|null)[][], scale?:'sequential'|'diverging', valueLabel? }
 * scatter   { points:[{x,y,label?,group?}], xLabel, yLabel, trend?:{slope,intercept,r} }
 * treemap   { nodes:[{label,value,group?}] }
 * gauge     { value:number (0..1), label, bands?:[{to,status}] }
 * table     { columns:[{key,label,type:'number'|'string'|'date'|'bool',align?}], rows:object[], totalRows:number, note? }
 * keyvalue  { pairs:[{k,v}] }
 * swatches  { colors:[{hex,share,name?}] }
 * words     { data:[{word,count}] }
 * image     { dataUrl, alt, caption? }          thumbnails only, keep each under ~400 KB
 * tree      { root:{name,value?,children?:[...]} }
 * callout   { tone:'info'|'warning'|'empty'|'fun', headline, body }
 * text      { paragraphs:string[] }
 */

export const SECTION_TYPES = [
  "kpis", "bar", "histogram", "line", "donut", "heatmap", "scatter", "treemap",
  "gauge", "table", "keyvalue", "swatches", "words", "image", "tree", "callout", "text",
];

export const KINDS = ["tabular", "pdf", "text", "image", "audio", "video", "archive", "binary", "empty"];

function validateHead(p) {
  const errors = [];
  if (p.version !== 1) errors.push("version must be 1");
  if (!p.file || typeof p.file.name !== "string") errors.push("file.name missing");
  if (!KINDS.includes(p.kind)) errors.push(`unknown kind ${p.kind}`);
  if (!p.title) errors.push("title missing");
  if (!p.headline) errors.push("headline missing");
  if (!Array.isArray(p.insights)) errors.push("insights must be an array");
  return errors;
}

function validateTab(tab) {
  const errors = [];
  if (!tab.id || !tab.title || !Array.isArray(tab.sections)) return [`bad tab ${tab.id}`];
  for (const s of tab.sections) {
    if (!SECTION_TYPES.includes(s.type)) errors.push(`unknown section type ${s.type} in ${tab.id}`);
    if (!s.id || !s.title) errors.push(`section without id/title in ${tab.id}`);
  }
  return errors;
}

/** Returns a list of human readable problems, empty array when the profile is valid. */
export function validateProfile(p) {
  if (!p || typeof p !== "object") return ["profile is not an object"];
  const errors = validateHead(p);
  if (!Array.isArray(p.tabs) || p.tabs.length === 0) errors.push("tabs must be a non-empty array");
  else for (const tab of p.tabs) errors.push(...validateTab(tab));
  try { JSON.stringify(p); } catch { errors.push("profile is not JSON serialisable"); }
  return errors;
}

/** Small helper so parsers build sections consistently. */
export function section(type, id, title, fields = {}) {
  return { type, id, title, ...fields };
}
