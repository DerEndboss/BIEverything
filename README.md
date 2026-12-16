<p align="center">
  <img src="docs/banner.svg" alt="BI Everything. Drop anything. Get a dashboard." width="100%">
</p>

<p align="center">
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-db62be?style=flat-square&labelColor=0b0e17"></a>
  <img alt="Runs in your browser" src="https://img.shields.io/badge/runs%20in-your%20browser-338ced?style=flat-square&labelColor=0b0e17">
  <img alt="No uploads, no network at runtime" src="https://img.shields.io/badge/uploads-none-0aac23?style=flat-square&labelColor=0b0e17">
  <a href="https://everybi.pixel-cursor.com"><img alt="Website" src="https://img.shields.io/badge/website-everybi.pixel--cursor.com-eaedf6?style=flat-square&labelColor=0b0e17"></a>
</p>

<h3 align="center"><a href="https://everybi.pixel-cursor.com">Try it live: everybi.pixel-cursor.com</a></h3>

BI Everything turns any file into a business-intelligence dashboard, entirely in your browser. A CSV or an Excel
workbook becomes real BI: KPIs, per-column profiles, distributions, correlations, time series and a sortable table.
Everything else becomes BI too: a PDF (even an empty one), an image, a song, a video, a ZIP archive, a JSON document,
source code, a binary blob, even a file with zero bytes. The result downloads as one standalone `.html` file that works
offline and can be sent to anyone.

One rule governs every report: **nothing is invented.** Every number comes from measuring the file you dropped. An empty
PDF gets a dashboard about its emptiness (zero words, zero tables, the page count, the producer, the byte structure),
not made-up figures.

<p align="center">
  <img src="docs/screenshots/landing.png" alt="The landing page: a single drop zone" width="49%">
  <img src="docs/screenshots/report-sales.png" alt="A report for a sales CSV: KPIs, charts and a table" width="49%">
</p>

The app, the findings and the exported report speak English, Deutsch, Español, 简体中文 and हिन्दी.

## What it does

| Input | What the report contains |
|---|---|
| CSV, TSV, Excel (`.xlsx`), JSON arrays, NDJSON | Row, column, missing-value and duplicate KPIs; a data-quality score; one card per column (type, distribution, top values, outliers); correlation heatmap; the strongest relationship as a scatter plot; time series when a date column exists; category breakdowns; the full table with sort and search |
| PDF | Page count, words, reading time, top words, words per page, a text-density map, fonts, producer and dates, detected tables; an honest "emptiness report" for empty or scanned PDFs |
| Text, Markdown, source code, HTML, XML, JSON, YAML, logs | Lines, words and characters; language or code detection; word frequency; line-length histogram; structure tree for JSON and XML; time distribution and levels for logs |
| DOCX, PPTX, ODT, ODS, EPUB, ZIP, TAR, GZ | File tree and treemap by size, compression ratio, type mix; Office and OpenDocument text analysed like text |
| Images | Thumbnail, dimensions, EXIF, dominant colours, RGB and brightness histograms, a tiled brightness and edge map |
| Audio | Duration, sample rate, channels, loudness and peak, waveform, spectrum, silence ratio |
| Video | Container facts, duration, resolution, sampled frames (brightness and colour over time), a contact sheet |
| Anything else | Magic-byte type guess, entropy, byte-value histogram, entropy over offset, byte map, printable strings |
| 0 bytes | One honest callout and the proof: size 0, the hash of nothing, zero of everything |
| Every file | A "File DNA" tab: size, SHA-256, entropy, byte histogram, compressibility estimate |

You can drop several files or a whole folder (up to 24 files) for one combined report, paste a file or spreadsheet text
with Ctrl+V, or start from one of three generated samples on the landing page. The exact output and the limits for each
format are in [docs/FORMATS.md](docs/FORMATS.md).

<p align="center">
  <img src="docs/screenshots/report-empty-pdf.png" alt="Report for an empty PDF" width="49%">
  <img src="docs/screenshots/report-audio.png" alt="Report for an audio file" width="49%">
</p>
<p align="center">
  <img src="docs/screenshots/report-binary.png" alt="Report for a binary file" width="49%">
</p>

## Privacy

Nothing leaves your browser. There is no upload, no account, no analytics and no tracking, and the app makes no network
requests while it runs. Files are read locally and heavy parsing runs in a Web Worker. The downloaded report is a single
HTML file with no external URLs: fonts, styles, scripts and charts are all embedded.

This is enforced, not just promised. `index.html` ships a Content-Security-Policy that limits `connect-src` to the
page's own origin (plus local `blob:` and `data:`), sets `form-action 'none'` and forbids plugins. The report preview
is a sandboxed iframe without `allow-same-origin` and inherits that policy. The exported report carries a stricter
policy of its own (`default-src 'none'`, `connect-src 'none'`). When you host the build, mirror the policy as a response
header and add the headers a `<meta>` tag cannot carry:

```nginx
add_header Content-Security-Policy "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob: data:; font-src 'self' data:; worker-src 'self' blob:; connect-src 'self' blob: data:; frame-src about: blob: data:; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'" always;
add_header X-Content-Type-Options "nosniff" always;
add_header Referrer-Policy "no-referrer" always;
```

## Quick start

Requires Node.js 24 or newer.

```bash
git clone <your-fork-or-clone-url> bi-everything
cd bi-everything
npm install
npm run dev        # http://127.0.0.1:5173
npm run build      # static site in dist/ (relative base, host anywhere)
npm run lint       # ESLint, complexity limit 10
npm run test:run   # Vitest, single run
```

## Architecture

```
 file ──► detectKind ──► parser ──────────────┐
          (magic bytes,   tabular | document |  ├─► Profile (plain JSON) ──► renderReport ──► one HTML string
           extension,     media                 │     17 section types          │
           content)       + File DNA ───────────┘                               ├─► sandboxed iframe preview
                                                                                └─► "Download HTML" (same string)
```

1. `src/core/profile.js` is the data contract: a plain-JSON `Profile` made of tabs and 17 section types.
2. `src/core/analyze.js` orchestrates: read the head bytes, detect the type, run one parser, append the File DNA tab.
3. Parsers live in `src/parsers/` (`tabular`, `document`, `media`, plus `dna.js`) and return a partial profile.
4. Tabular, text, archive, binary and empty files are parsed in a Web Worker; PDF, image, audio and video need DOM
   APIs and run on the main thread.
5. A parser failure never becomes a stack trace: the orchestrator falls back to an honest profile built from the bytes.
6. `src/report/` turns any valid profile into one standalone HTML document with hand-written SVG charts (no chart
   library), the fonts embedded as base64 and a small vanilla script for tabs, tooltips, sorting and the theme.
7. The app previews that exact string in an iframe `srcdoc`, and "Download HTML" saves the same string: no drift.
8. `src/app/` is the React shell: landing page, drop field, analysis theatre, preview, notices.
9. Large inputs are streamed or sampled, and every cap is stated in the report notes. Nothing is silently truncated.
10. Tests sit next to the code and build their fixtures in memory; no binary fixtures are checked in.

More detail: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Extending it

To teach BI Everything a new file type, add a parser:

1. Add detection for the type in `src/core/detect.js` (a magic-byte signature or an extension rule that yields a `kind`).
2. Write `analyzeYourThing(file, ctx, info)` that returns a partial profile
   (`{ kind, title, subtitle, headline, insights, tabs, notes }`) built from sections created with `section()`.
   Report progress through `ctx.onProgress(fraction, message, counters)` and honour `ctx.signal`.
3. Route the kind to your parser in `ROUTES` in `src/core/analyze-steps.js`, and say whether it can run in a worker.
4. Add a test next to it that builds a tiny fixture in memory.

The report engine already renders every section type, so a parser only has to describe what it measured.

## Limitations

- Legacy `.xls` workbooks are not opened as tables. The report says so and still shows the File DNA.
- JSON arrays above 300 MB are not parsed in the browser (NDJSON streams at any size).
- Very large files are sampled rather than read whole: beyond 500 MB the File DNA works from 16 evenly spread slices,
  and each report states exactly what was covered.
- Image, audio and video analysis relies on what the browser can decode. Formats it cannot decode (for example HEIC or
  TIFF in most browsers) fall back to what the file's own headers say.
- PDF text is read from the first 1,500 pages; the page count is always the real one.
- Scanned PDFs are reported as such; there is no OCR.
- Encrypted or corrupt files get a report about what could be measured, not about their hidden content.

## License

MIT. See [LICENSE](LICENSE). Third-party components and fonts are listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
