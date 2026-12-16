# BI Everything: CLAUDE.md

Drop any file in the browser, get a business-intelligence dashboard, export it as one standalone HTML file. Pure client
app (Vite 8, React 19, JavaScript, Node 24), no backend. Long-form docs are in `docs/`: `ARCHITECTURE.md`, `FORMATS.md`,
`DESIGN.md`, `CONTRIBUTING.md`.

## Commands

- `npm run dev` (127.0.0.1:5173), `npm run build`, `npm run preview`, `npm run lint`, `npm run test:run`
- Targeted: `npx vitest run src/parsers/tabular`, `npx eslint src/report`
- `node scripts/render-fixtures.mjs [outDir]` renders the report fixtures to standalone HTML files for visual checks.
- Done means `npm run lint` (no warnings), `npm run test:run` and `npm run build` are all green.

## Architecture

```
src/core/profile.js      data contract: Profile = tabs of sections (17 section types); validateProfile(), section()
src/core/detect.js       detectKind(file, head) -> { kind, mime, label, ext, family }  (magic bytes, extension, content)
src/core/analyze.js      analyzeFile / analyzeFiles: orchestrator; analyze-steps.js has ROUTES and the read limits
src/core/samples.js      three sample files generated in code (sales.csv, empty.pdf, noise.bin)
src/parsers/tabular.js   CSV, TSV, XLSX, JSON arrays, NDJSON -> partial profile
src/parsers/document.js  PDF, text, code, markup, logs, Office/ODF/EPUB, ZIP, TAR, GZ -> partial profile
src/parsers/media.js     image, audio, video, binary, 0-byte file -> partial profile
src/parsers/dna.js       fileDna(bytes, file, meta): the "File DNA" tab for every file
src/report/              renderReport(profile, { theme, mode }) -> one standalone HTML string
src/report/charts/       hand-written SVG string charts; client/ is the single inline script of every report
src/app/                 React shell: landing, drop field, analysis theatre, preview, worker channel
```

- Flow: `analyzeFile` reads the head bytes, runs `detectKind`, routes the kind to a parser, appends the File DNA tab,
  validates, returns a Profile. Parser errors become an honest fallback profile, never a stack trace.
- A partial profile is `{ kind, title?, subtitle?, headline, insights, tabs, notes? }`; `analyzeFile` adds `version`,
  `file` and the File DNA tab. Parsers receive `ctx = { onProgress(fraction, message, counters?), signal }`.
- Tabular, text, archive, binary and empty files run in a Web Worker (`src/app/analyze.worker.js`); PDF, image, audio
  and video run on the main thread because they need DOM APIs. Keep parsers import-safe in both: no top-level DOM access.
- `renderReport` is pure and deterministic. The app previews its string in a sandboxed `<iframe srcdoc>` and "Download
  HTML" saves the same string.
- Profiles are plain JSON (no typed arrays, Dates or functions). Contract changes are additive only.

## Conventions

- ESLint: `complexity` of 10 or less, no unused variables (names starting with an uppercase letter or `_` are ignored),
  react-hooks rules as errors. Split functions instead of disabling rules.
- Tests sit next to the code as `*.test.js(x)` and run in jsdom. Fixtures are generated inside the test (CSV strings,
  tiny hand-built PDFs, PNGs and ZIPs via fflate). No binary fixtures in the repo.
- Lowercase conventional commits (`feat:`, `fix:`, `docs:`, `chore:` ...).
- Comments and docs are English. UI text is written in English in the code and shown in five languages, see below.
- Design tokens: dark default `#0b0e17`, light paper `#f6f4ef`, UI accent `#db62be` (never a chart series colour).
  Fonts: Bricolage Grotesque, Hanken Grotesk, JetBrains Mono (bundled, no CDN). See `docs/DESIGN.md`.

## Languages

English, German, Spanish, Simplified Chinese, Hindi (`src/i18n/`). The English template is the key:
`tr("{n} findings", { n })`, `trn(n, one, other, vars)`, `msg()` for module-level constants, `num`/`fixed` for displayed numbers.

- Dictionaries are `src/i18n/dict/<area>/<lang>.js`, lazy-loaded and merged per language. **New text needs all four
  entries**; `src/i18n/i18n.test.js` scans the sources and fails otherwise (literals must be double-quoted, on one line).
- The merge is flat: the same English key in two areas gets one translation. Give a second meaning its own key.
- Findings are worded at analysis time. The worker receives the language with every task, and a language switch re-runs
  the analysis of the open files.
- The report's inline client script cannot import the dictionary; its strings are inlined by the renderer.
- Never branch on display text (`info.label` is translated, `info.labelEn` is the original; non-additive charts set `additive: false`).
- The choice is stored in `localStorage["bie:lang"]` only after an active pick; a first visit follows the browser.

## Pitfalls

- **Never invent data.** Empty or odd files get honest, measured dashboards. State every cap or sampling in `notes`.
- **No network at runtime**, no CDN, no web fonts, no analytics. The exported report must contain no external URLs;
  `index.html` carries a CSP with `connect-src 'self' blob: data:`.
- **File names:** avoid `fingerprint`, `track*`, `analytics`, `ads` in module names. Content blockers block such
  scripts and the app shows a white page. The File DNA module is `dna.js` for this reason.
- **react-hooks 7 lint rules** (for example setting state synchronously in an effect, reading refs during render,
  impure calls during render) are errors here. Derive state during render, or move the update into an event handler or
  an external-system subscription.
- **Vite 8 (rolldown):** the object form of `build.rollupOptions.output.manualChunks` is not supported.
- The report script is built by concatenating `format.js`, the chart modules and `client/runtime.js` as raw text with
  module syntax stripped (`src/report/client/bundle.js`). Code in those files must work as a classic script: no
  top-level `import` other than the ones that are stripped, and no dependency on module scope.
- The preview iframe is sandboxed without `allow-same-origin`; its origin is opaque, so messages use `targetOrigin "*"`.
- Large inputs must be streamed or sampled, never read whole into memory without a limit. A 200 MB CSV must not freeze
  the tab.
- Report sections must never throw on odd input; the renderer shows a designed empty state instead.
