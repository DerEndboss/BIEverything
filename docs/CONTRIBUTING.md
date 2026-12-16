# Contributing

Thanks for taking a look. The project is small on purpose: one job, done carefully, with no backend.

## Setup

Requires Node.js 24 or newer.

```bash
npm install
npm run dev        # http://127.0.0.1:5173
```

## Scripts

| Command | Purpose |
|---|---|
| `npm run dev` | Vite dev server on 127.0.0.1 |
| `npm run build` | Production build into `dist/` |
| `npm run preview` | Serve the production build locally |
| `npm run lint` | ESLint over the whole repo |
| `npm run test:run` | Vitest, single run |

Run a subset while working: `npx vitest run src/parsers/tabular`, `npx eslint src/report`.

Before opening a pull request, `npm run lint`, `npm run test:run` and `npm run build` must all pass.

## Conventions

- JavaScript with JSX, no TypeScript. ES modules only.
- ESLint enforces a cyclomatic **complexity of 10 or less** per function, no unused variables, and the React hooks
  rules as errors. Split a function rather than disabling the rule.
- Parsers must be import-safe in a Web Worker and on the main thread: no DOM access at module top level. Parsers that
  need the DOM (canvas, Web Audio, `<video>`) feature-detect it and run on the main thread.
- **Never invent data.** Every number in a report is measured from the file. When something cannot be measured, say so
  in the report notes. Never truncate silently; state every cap.
- No network access at runtime: no CDN, no web fonts, no analytics, no `fetch` to remote hosts. The exported report must
  contain no external URLs.
- Keep file names neutral. Avoid names such as `fingerprint`, `track`, `analytics` or `ads`; some content blockers
  block such scripts and leave a blank page. The File DNA module is called `dna.js` for this reason.
- Charts are hand-written SVG string functions. Do not add a chart library: the export must stay small and standalone.
- Section and profile shapes are defined in `src/core/profile.js`. Contract changes are additive only.

## Tests

- Tests live next to the code as `*.test.js` (or `*.test.jsx`) and run in jsdom.
- Build fixtures inside the test: CSV strings, tiny hand-built PDFs, PNGs and ZIPs (fflate is available). Do not commit
  binary fixtures; the repository stays small.
- A new parser needs at least one test with a generated fixture and one test with a corrupt or empty input.

## Commit style

Lowercase conventional commits, imperative and short:

```
feat(parsers): read tsv files with quoted newlines
fix(report): keep table search after a theme switch
docs: explain worker routing
chore: bump vite
```

Types in use: `feat`, `fix`, `docs`, `refactor`, `test`, `chore`, `perf`. One logical change per commit.

## Adding a parser

See "Extending it" in the [README](../README.md) and [ARCHITECTURE.md](ARCHITECTURE.md). Document what the parser
produces and its limits in [FORMATS.md](FORMATS.md).

## Reporting problems

Bugs and ideas go through the issue templates. Security issues: see [SECURITY.md](../.github/SECURITY.md).
