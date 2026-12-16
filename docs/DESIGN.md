# Design language

The character is an instrument panel from a film about data: calm, precise and expensive. Large confident type,
generous space, thin hairlines and one signature move: the **hero headline sentence**, set large above the dashboard
with the key number highlighted.

The design tokens live in `src/report/theme.js` (report) and `src/app/app.css` (app shell). Both themes are designed,
not inverted.

## Type

| Role | Family | Use |
|---|---|---|
| Display | Bricolage Grotesque (variable, weights 200 to 800) | wordmark, hero headline, KPI values, section titles |
| Body | Hanken Grotesk (variable, weights 100 to 900) | paragraphs, labels, UI text |
| Numbers | JetBrains Mono (variable, weights 100 to 800) | tabular figures in tables, axes, tooltips |

All three come from `@fontsource-variable/*` and are bundled; there is no CDN and no web font request. In the exported
report the Latin subset is inlined as base64, so the file stays standalone. Numbers use `tabular-nums` wherever they
line up in columns. The three families are SIL OFL 1.1 licensed, see [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md).

## Colour tokens

Surfaces

| Token | Dark | Light |
|---|---|---|
| `bg` | `#0b0e17` (ink with a blue bias) | `#f6f4ef` (paper) |
| `raised` (cards) | `#121726` | `#fffefb` |
| `line` (hairlines) | `#222a3d` | `#e4dfd2` |
| `ink` (text) | `#eaedf6` | `#14161f` |
| `ink2` (secondary text) | `#a4aec6` | `#50566a` |
| `accent` | `#db62be` | `#b8268f` |

The accent (electric violet-pink) is for the interface only: buttons, focus rings, the hero highlight, the logo's rising
point. It is never a chart series colour.

Chart colours

- **Categorical**: eight slots in a fixed order, with separate dark and light steps. Dark:
  `#338ced #e76624 #00a888 #d28e05 #e24d8b #0aac23 #9887ef #eb6263`. Light:
  `#257de0 #f47230 #00b894 #f2a600 #ee7fac #008a17 #6a4ce2 #ec4647`. The palette was validated for lightness band,
  chroma and colour-vision separation against the real card surfaces.
- **Sequential**: a nine-step blue ramp. In dark mode the low end recedes toward the surface.
- **Diverging**: blue to red around a neutral gray midpoint, used for correlations.
- **Status**: green `#0aac23`, amber `#fbb315`, orange `#f18a59`, red `#dc3c3d`. Status colours are used for status only.

## Chart rules

Charts are hand-written SVG string functions (`src/report/charts/`). There is no chart library: the export has to stay
small and standalone.

- Thin marks, rounded data ends, a 2 px gap in surface colour between touching marks.
- Direct labels when there are few series, a legend from two series up.
- A recessive grid (hairline colour), and all text in text tokens, never in series colours.
- Colour is never the only carrier of meaning; where a light-theme colour is below 3:1 contrast, direct labels and the
  table view relieve it.
- Every chart has a table-view fallback, an `aria-label`, and a hover crosshair with a tooltip (a tiny vanilla script
  embedded in the report).
- Charts re-render at their real container width on the client; the server-side string assumes a width per grid span.

## Layout

- A responsive 12-column grid. Sections have a `span` of 3, 4, 6, 8 or 12 columns; KPI rows, tables and callouts are
  always full width. Vary widths (4/8, 6/6, 12) instead of repeating identical cards.
- Thin 1 px hairlines, no heavy shadows, a few full-bleed moments.
- Avoid: a purple-to-blue gradient hero, Inter, emoji as markers, centred-everything dashboards.

## Motion

- Staggered reveals, count-up numbers, bars that grow and lines that draw, all at 60 fps.
- The analysis theatre shows real pipeline stages with real counters. Progress is never faked.
- Every animation is disabled under `prefers-reduced-motion` and in print. The page is **complete at rest**: the
  exported report, thumbnails and print output show the final state without any script.

## Accessibility

- Keyboard-focusable tabs and tables, visible focus rings, `aria-label` on charts.
- Contrast is checked for both themes.
- Focus, the page title and a polite live region follow every phase of the app (landing, analysis, report, error).
- Light and dark are both first-class. The app defaults to dark and stores only an active theme choice in `localStorage`
  (no cookie). The exported report stores nothing.

## Brand marks

`public/logo.svg` is the one mark (`favicon.svg` is a copy, `favicon.png` is rendered from it, the app and report glyphs reuse its shapes): a rounded square in ink (`#0b0e17`) with three ascending bars and a rising accent line
ending in a point. It is drawn to stay legible at 16 px and at 512 px. `public/logo-wordmark.svg` adds the wordmark as
outlines, so it renders without the fonts. `docs/banner.svg` (README banner) and `docs/social-preview.svg` (repository
social preview, 1280x640, with a PNG export next to each) follow the same palette.
