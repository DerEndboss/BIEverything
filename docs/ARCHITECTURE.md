# Architecture

BI Everything is a pure client-side app: Vite, React (JavaScript, no TypeScript), no backend and no network calls at
runtime. A file goes in, a plain-JSON `Profile` comes out of a parser, and a report engine turns that profile into one
standalone HTML string. The app previews that string and offers it as a download.

```
                     ┌──────────────────────── Web Worker ───────────────────────┐
 File ─► readHead ─► detectKind ─► parser (tabular | document | media) ─► partial │
          64 KiB     magic bytes,   + File DNA (every file)                profile │
                     extension,     main thread instead of the worker for          │
                     content        PDF, image, audio, video ──────────────────────┘
                                          │
                                          ▼
                          assembleProfile ─► validateProfile ─► Profile
                                                                   │
                                                  renderReport(profile) ─► one HTML string
                                                         ├─► <iframe srcdoc sandbox>  (preview)
                                                         └─► Blob download            (export)
```

## Principles

- **Never invent data.** Every number is measured from the file. Empty, corrupt or odd files get an honest report
  about what could be measured.
- **Never throw at the user.** A parser error becomes a fallback profile, a render error becomes a fallback profile,
  and only an unreadable file or a cancellation surfaces as an error.
- **Preview is export.** The app shows the exact string that "Download HTML" saves.
- **Complete at rest.** A report is fully readable without animation or script; the script is enhancement only.
- **No network.** No CDN, no web fonts, no analytics. Enforced by Content-Security-Policy (see the README).

## The data contract

`src/core/profile.js` defines the only interface between parsers and the report engine. Everything in a profile is
plain JSON (no typed arrays, no `Date`, no functions) so it can cross a worker boundary and be embedded in the exported
file.

```
Profile   { version: 1, file, kind, title, subtitle?, headline, insights[], tabs[], notes? }
Tab       { id, title, sections[], group? }          first tab = the story, last tab = "File DNA"
Section   { id, type, title, subtitle?, insight?, span?: 3 | 4 | 6 | 8 | 12 (12-column grid), ...type fields }
```

`kind` is one of `tabular`, `pdf`, `text`, `image`, `audio`, `video`, `archive`, `binary`, `empty`.

The 17 section types: `kpis`, `bar`, `histogram`, `line`, `donut`, `heatmap`, `scatter`, `treemap`, `gauge`, `table`,
`keyvalue`, `swatches`, `words`, `image`, `tree`, `callout`, `text`. Their fields are documented in the header comment
of `profile.js`. `validateProfile(profile)` returns a list of human-readable problems (empty when valid) and `section()`
is the small helper parsers use to build sections consistently. Changes to the contract are additive only.

A parser returns a **partial profile**: `{ kind, title?, subtitle?, headline, insights, tabs, notes? }`. The
orchestrator adds `version`, `file` and the File DNA tab.

## Pipeline

`analyzeFile(file, { onProgress, signal })` in `src/core/analyze.js` runs five stages, which the "analysis theatre"
shows live: reading bytes, detecting type, profiling, File DNA, building charts. Progress follows real work; it is never
faked.

1. **Read.** The first 64 KiB are read (`readHead`). An unreadable file raises `AnalysisError("unreadable")`.
2. **Detect.** `detectKind(file, head)` in `src/core/detect.js` returns `{ kind, mime, label, ext, family, source }`.
   Magic-byte signatures win, then the file extension, then content sniffing. A 0-byte file is always `empty`.
3. **Profile.** The kind is routed to a parser through `ROUTES` in `src/core/analyze-steps.js`. Parsers are loaded with
   dynamic `import()`, so the landing page never pays for pdf.js and friends.
4. **File DNA.** `fileDna(bytes, file, meta)` in `src/parsers/dna.js` runs for every file and becomes the last tab.
5. **Finalise.** `assembleProfile` merges the pieces and `validateProfile` checks the result. An invalid profile is
   replaced by a fallback profile.

Several files at once go through `analyzeFiles`, which analyses each file in turn and merges the profiles with
`combineProfiles` (`src/core/analyze-combine.js`): an overview tab plus one tab group per file (up to 24 files per drop).

### Parsers

| Module | Handles | Entry point |
|---|---|---|
| `src/parsers/tabular.js` | CSV, TSV and other delimited text, XLSX, JSON arrays, NDJSON | `analyzeTabular(file, ctx, info)` |
| `src/parsers/document.js` | PDF, text, code, JSON, XML, HTML, Markdown, YAML, logs, Office and OpenDocument packages, EPUB, ZIP, TAR, GZ | `analyzeDocument(file, ctx, info)` |
| `src/parsers/media.js` | image, audio, video, generic binary, the 0-byte file | `analyzeMedia(file, ctx, info)` |
| `src/parsers/dna.js` | every file | `fileDna(bytes, file, meta)` |

`ctx` is `{ onProgress(fraction, message, counters?), signal }`. `info` is the `detectKind` result. Parsers are
import-safe in a Web Worker and on the main thread: no DOM access at module top level.

### Worker routing

| Kind | Parser | Where it runs | Why |
|---|---|---|---|
| tabular, text, archive, binary, empty | tabular / document / media | Web Worker | pure computation |
| pdf | document | main thread | pdf.js starts its own worker |
| image, audio, video | media | main thread | needs canvas, Web Audio or a `<video>` element |
| any kind, File DNA | dna | Web Worker | pure computation |

`src/app/worker-channel.js` creates one module worker per analysis. It forwards progress, and terminates the worker on
abort (the only reliable way to cancel a running parser). If the worker itself fails (the script does not load, a
structured clone fails) the task is retried on the main thread; a normal parser error is not retried.

### Large inputs

Large files are streamed or sampled and every cap is stated in the report. Two layers apply:

- The orchestrator hands File DNA the whole file up to 500 MB. Above that it reads 16 evenly spread 2 MiB slices.
- Inside File DNA, every byte is measured up to 64 MiB; above that a 16 MiB sample (256 chunks of 64 KiB, always
  including the first and last) is used. The SHA-256 always covers the whole file by streaming it, and is skipped,
  with a note, above 2 GiB.

Format-specific caps are listed in [FORMATS.md](FORMATS.md).

## Report engine

`src/report/render.js` exports `renderReport(profile, { theme, mode })` and returns one complete HTML document string.
It is pure and deterministic: no clock, no randomness, no DOM access, so it is safe in a worker and in tests.

1. `normalizeProfile` makes a defensive copy; every field the renderer reads has a safe default.
2. `hero.js` builds the top bar, the headline sentence (with the key number highlighted) and the insight strip.
3. `tabs.js` builds the tab navigation; `sections.js` dispatches each section to a renderer and wraps it in a card.
   A section that cannot be drawn becomes a designed empty state instead of an exception.
4. `charts/*.js` are hand-written SVG string functions (bar, histogram, line, donut, heatmap, scatter, treemap, gauge,
   KPI tiles). `blocks.js` holds the non-chart blocks (table, key-value, swatches, words, image, tree, callout, text).
   Every chart has a table-view fallback.
5. `theme.js` holds the design tokens for both themes; `fonts.js` inlines the Latin subset of the three font families as
   base64; `report.css` is inlined as raw text.
6. `client/runtime.js` is the only script in the report. `client/bundle.js` concatenates it with the chart and format
   sources (module syntax stripped) into one classic inline script. It adds tabs, tooltips and crosshairs, table sort,
   search and CSV export, theme switching and chart resizing. It uses no storage and no network.
7. The profile is embedded as JSON in `<script type="application/json" id="bi-data">`, escaped so it is safe inside a
   script element. Image data URLs live only in the markup, and embedded table rows are capped at 5,000.

The exported document carries its own CSP: `default-src 'none'`, inline script and style only, `data:` and `blob:`
images, `connect-src 'none'`, `form-action 'none'`.

## Export and preview

`src/app/report.js` calls `renderReport` and, if the engine ever fails on a profile, renders a fallback profile for the
same file. The string it returns is what the app previews and what "Download HTML" saves. The only differences:

- The preview adds a style hiding the report's own brand bar (the app shell already shows one) and a tiny script that
  forwards file drags out of the sandboxed frame (`src/app/preview.js`).
- The theme is a root attribute (`data-theme`), so switching it posts a message to the frame instead of reloading it;
  the active tab, scroll position and table search survive. The download uses the theme currently on screen.

The preview iframe is sandboxed (`allow-scripts allow-downloads`, never `allow-same-origin`).

## App shell

`src/app/` is a small React app with four phases: landing, working (analysis theatre), report and error.

- `Field.jsx` and `field.js` draw the canvas particle field behind the drop zone.
- `intake.js` turns drops, pastes and folders into a file list (system litter such as `.DS_Store` is dropped, links are
  never fetched, dropped text is analysed like a paste).
- `useSession.js`, `usePhaseEffects.js`, `useBackStack.js` own the session state, focus and title handling, and Back
  navigation. Escape cancels a running analysis.
- `messages.js` maps failures to designed messages.
- `src/core/samples.js` generates the three sample files in code, so no binary assets are stored.

## Testing

Vitest runs in jsdom (`vite.config.js`). Tests live next to the code as `*.test.js`; fixtures (CSV strings, tiny PDFs,
PNGs, ZIPs built with fflate) are generated inside the tests. `scripts/render-fixtures.mjs` renders the report fixtures
to standalone HTML files for visual checks (default output: `.fixtures-out/`, git-ignored).
