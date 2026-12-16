# Supported formats

BI Everything detects a file by its magic bytes first, then its extension, then its content. The detected `kind` picks
the parser; every file additionally gets a **File DNA** tab. Nothing in a report is invented: when something cannot be
measured, the report says so in its notes.

This page lists what each input produces and the limits that apply. Limits are constants in the source; the report notes
state when one was reached.

## Tabular: CSV, TSV, Excel, JSON arrays, NDJSON

| Input | Notes |
|---|---|
| CSV, TSV and other delimited text (`.csv`, `.tsv`, `.tab`, `.psv`, `.dsv`, `.txt`) | Delimiter, quoting, decimal comma and header row are sniffed from the first 256 KiB. Streamed in 4 MiB chunks. |
| Excel `.xlsx`, `.xlsm` | Every sheet is read. The report covers the largest visible sheet that holds data and lists all sheets in a "Workbook sheets" table. Merged cells, time-of-day values, percent formats, total rows and footnote rows are handled, and everything changed or dropped is reported. |
| JSON array of objects | Parsed whole, so files above 300 MB are refused with an explanation. |
| NDJSON, JSON Lines (`.ndjson`, `.jsonl`) | Streamed line by line; works at any size. |

**Produces:** an "At a glance" KPI row (rows, columns, missing values, duplicates, quality), a data-quality gauge with
its breakdown, a column-type donut, one card per column (type, distribution histogram or top values, outliers), a
correlation heatmap, the strongest numeric pair as a scatter plot with a trend line, a time series when a date column is
found, category breakdowns, findings about the data (for example derived columns and suspicious values), and the table.

**Limits and sampling**

- Totals and statistics are computed over all rows wherever feasible, not over a sample.
- The table embeds the first 2,000 rows and says how many exist in total. The report document embeds at most 5,000 rows
  of any table.
- Up to 400 columns are read (further keys of a JSON file are left out and counted); the table shows up to 60 columns.
- A column tracks at most 20,000 distinct values (fewer on very wide files); duplicates are detected up to 2,000,000 rows.
- Correlations consider at most 60 columns; pair statistics use up to 30,000 rows.
- Cell text is cut at 300 characters in the table.
- Legacy `.xls` workbooks are not opened. The report explains this and still shows File DNA.

## PDF

**Produces:** page count, word count, reading time, top words, words per page, a text-density heatmap per page, fonts,
producer, creation and modification dates, outline and document metadata, and tables detected from text positions.
Structure facts are also read straight from the bytes (objects, streams, filters). A PDF without text (empty, scanned or
image-only) gets an honest "emptiness report": zero words, zero tables, the real page count and the measured structure.

**Limits**

- Text is read from the first 1,500 pages. The page count is always the real one, and a note states how many pages the
  other figures cover.
- Operator lists (fonts and drawing operations) are inspected on the first 30 pages.
- Raw byte structure is scanned up to 96 MiB.
- There is no OCR. A scanned PDF is reported as having no text layer.
- PDFs are processed on the main thread through pdf.js.

## Text, code, markup, logs

Plain text, Markdown, source code, HTML, XML, JSON (non-array), YAML and log files.

**Produces:** lines, words and characters, reading time, encoding, language or programming language, comment/blank/code
line split for code, word frequency, a line-length histogram, a character-class donut, a structure tree with key
statistics for JSON, XML and similar formats, and for logs the events over time, levels, repeated messages and HTTP
status classes when timestamps parse.

**Limits**

- Text is scanned up to 128 MiB; beyond that the report says how much was read.
- Structured formats (JSON, XML) are collected for the structure tree up to 64 MiB.
- Word frequency tracks up to 200,000 distinct words; single tokens longer than 48 characters are not counted as words.
- Lines above 1,000 characters share the last histogram slot; exact lengths of very long lines are kept up to a cap so
  percentiles stay exact.
- Logs keep up to 2,000,000 events and 20,000 distinct message patterns.
- A "text" file that is more than 5 percent NUL bytes is analysed as binary data instead.

## Packages and archives

ZIP and ZIP-based packages (JAR, WAR, APK, DOCX, PPTX, XLSX, ODT, ODS, ODP, EPUB and others), TAR and GZIP.

**Produces:** a file tree, a treemap by size, the compression ratio, a type mix donut and package metadata. DOCX, PPTX,
ODT, ODP and EPUB text is extracted and analysed like text. ODS sheet content is read from the package as rows.
Password-protected Office files are recognised as encrypted OLE2 wrappers.

**Limits**

- Nested archives are opened up to 4 levels deep and 64 MiB of data in total; a single nested file may be at most 16 MiB.
- Office package parts are read up to 96 MiB each; ODS content up to 96 MiB and 500,000 rows.
- GZIP payloads are inflated up to 192 MiB.
- Password-protected entries are flagged in the report and are not opened.

## Images

PNG, JPEG, GIF, WebP, BMP, ICO, AVIF, HEIC, TIFF, SVG, PSD and more.

**Produces:** a thumbnail, dimensions and aspect ratio, colour mode, embedded metadata (EXIF, ICC and similar, with
location data left out), dominant colour swatches, RGB and luminance histograms, brightness and contrast KPIs and a
tiled brightness and edge-density heatmap.

**Limits**

- Pixel statistics need the browser's image decoder. For formats the browser cannot decode (often HEIC and TIFF), the
  report keeps to what the file's own headers say and notes this.
- Colour statistics are computed on a downscaled copy for large images.
- Only the first 64 MiB are read for header facts.
- Animated images are measured on their first frame.
- Runs on the main thread (canvas).

## Audio

WAV, MP3, FLAC, Ogg (Vorbis, Opus), M4A and others.

**Produces:** duration, sample rate, channels, bitrate, tags, peak and loudness, silence share, a waveform envelope, a
spectrum, strongest spectral peaks (not a melody detector) and a clipping check.

**Limits**

- WAV is decoded in pure JavaScript up to 160 MiB. A larger WAV is measured on 48 evenly spread one-second windows, and
  the report says that peak, loudness, silence and spectrum are then estimates.
- Compressed audio is decoded by the browser's Web Audio decoder up to 48 MiB and 45 minutes. Above that, the report
  shows header facts only.
- A file whose header declares more audio than it holds is flagged as cut off.
- Runs on the main thread.

## Video

MP4, MOV, WebM, Matroska and others.

**Produces:** container facts (duration, tracks, codecs, resolution, frame rate where known, tags), up to 24 sampled
frames with a brightness line and a dominant-colour timeline, and a contact sheet of 160-pixel-wide thumbnails. The
audio track is analysed like audio where the browser can decode it.

**Limits**

- Frames are sampled through a hidden `<video>` element, so only codecs the browser plays can be sampled; otherwise the
  report keeps to the container header.
- Sampling has a total budget of 20 seconds and gives up after two consecutive failed seeks (typical for a cut-off file).
- Runs on the main thread.

## Binary and unknown files

Executables (ELF, PE, Mach-O), WebAssembly, SQLite databases, fonts, legacy Office (OLE2) files and anything else.

**Produces:** a magic-byte type guess, header facts where a reader exists (for example machine type and sections for
ELF, table and encoding facts for SQLite, tables for WebAssembly), entropy, a byte-value histogram, entropy over offset,
a byte map image, printable strings and structure hints.

## Empty files (0 bytes)

A single honest callout and the proof: size 0, the SHA-256 of nothing, and zero of everything else.

## File DNA (every file)

Size, SHA-256, Shannon entropy, a chi-square randomness hint, byte histogram, byte-class mix, magic bytes, dates, name
parts, encoding guess, strings and a compressibility estimate (deflate through fflate on a 1 MiB sample).

**Sampling rules**

- The orchestrator reads the whole file for File DNA up to 500 MB. Above that it reads 16 evenly spread 2 MiB slices and
  the report states that the DNA covers a sample.
- Within the DNA module, every byte is measured up to 64 MiB. Above that, a 16 MiB sample of 256 evenly spread 64 KiB
  chunks (always including the first and last) is used for entropy, histogram and strings.
- SHA-256 always covers the whole file by streaming it, and is skipped with a note above 2 GiB.

## Several files, folders and paste

- Up to 24 files per drop. Several files produce one combined report: an overview tab plus a tab group per file.
- A dropped folder is walked recursively; system litter (`.DS_Store`, `Thumbs.db`, `desktop.ini`) is skipped.
- Pasted files are analysed like dropped ones; pasted text is analysed as a text or table file. A dropped link is never
  fetched.
