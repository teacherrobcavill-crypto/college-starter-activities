# Themes

Design spec for selectable **Themes** (see [GLOSSARY](../GLOSSARY.md) and [ADR-0006](adr/0006-theme-variables-only.md)). Open [themes-preview.html](themes-preview.html) to see each theme on a mock Board, Teacher Console and student screen.

## Scopes

- **Device Theme**: any of the five themes, chosen per device (Teacher Console and student), remembered in `localStorage`, default Classic.
- **Board Theme**: chosen by the teacher in the Live Session bar from Classic, High-Contrast Light (the default, id `light`), Dark, Calm (id `cream`, kept from the original Board) and College Brand. Stored on the session and delivered with every Board state; unknown names are ignored by the server and the Board falls back to High-Contrast Light. The Board's own `T` key cycles a local override.
- Themes change colours and typeface only. Text size and layout are not themed.

## Fonts

Self-hosted (no third-party requests): Open Sans, Bebas, Lexend. Verdana is the brand body fallback.

| Theme | Typeface | Board? |
|---|---|---|
| Classic | system fonts (-apple-system, Segoe UI, Roboto) | Yes |
| High-Contrast Light | Lexend | Yes |
| Dark | system fonts | Yes |
| Calm (low-glare) | Lexend | Yes (existing `cream`) |
| College Brand (QMC) | Open Sans (body), Bebas (headings), Verdana fallback | Yes |

## Palette

`--accent` is the decorative brand colour (header rules, headings). Buttons use `--primary`. In College Brand primary is charcoal so red never reads as an error.

| Variable | Classic | High-Contrast Light | Dark | Calm (low-glare) | College Brand (QMC) |
|---|---|---|---|---|---|
| `--bg` | `#f4f6f9` | `#ffffff` | `#0f172a` | `#f6f0e4` | `#f2f2f2` |
| `--surface` | `#ffffff` | `#ffffff` | `#1e293b` | `#fffaf0` | `#ffffff` |
| `--surface-alt` | `#f8fafc` | `#f2f2f2` | `#162033` | `#f1e9d8` | `#f7f7f7` |
| `--border` | `#dde3ec` | `#000000` | `#334155` | `#d6c9ae` | `#d4d4d4` |
| `--text` | `#0f172a` | `#000000` | `#f1f5f9` | `#2e2a24` | `#2b2b2b` |
| `--text-muted` | `#526074` | `#333333` | `#a8b5c8` | `#5c5446` | `#555555` |
| `--primary` | `#2563eb` | `#0000cc` | `#60a5fa` | `#3d6b7d` | `#3a3a3a` |
| `--on-primary` | `#ffffff` | `#ffffff` | `#0f172a` | `#ffffff` | `#ffffff` |
| `--primary-hover` | `#1d4ed8` | `#000099` | `#93c5fd` | `#2f5564` | `#1f1f1f` |
| `--primary-soft` | `#eff6ff` | `#e6e6ff` | `#1e3a5f` | `#dfeaee` | `#ececec` |
| `--accent` | `#2563eb` | `#0000cc` | `#60a5fa` | `#3d6b7d` | `#d7282f` |
| `--success` | `#15803d` | `#004d00` | `#4ade80` | `#3f6b3a` | `#27692b` |
| `--success-soft` | `#dcfce7` | `#e0f5e0` | `#14351f` | `#e1ecd8` | `#e3f1e3` |
| `--warning` | `#b45309` | `#7a3e00` | `#fbbf24` | `#8a5a14` | `#8a5a00` |
| `--warning-soft` | `#fef3c7` | `#fff0cc` | `#3b2f0b` | `#f5e6c4` | `#fdf0d0` |
| `--danger` | `#b91c1c` | `#860000` | `#f87171` | `#9a3b34` | `#a3151b` |
| `--danger-soft` | `#fee2e2` | `#ffe0e0` | `#411818` | `#f3dcd6` | `#fbe0e0` |
| `--purple` | `#6d28d9` | `#4b0082` | `#c4b5fd` | `#66548a` | `#a3277a` |
| `--purple-soft` | `#ede9fe` | `#efe0ff` | `#2e2457` | `#e6e0f0` | `#f6e1ef` |

> College Brand values are **provisional**, estimated from the QMC brand-guide screenshot (red ≈ `#d7282f`). Replace with exact hex codes from the brand files.

## Semantic cues (all themes)

Meaning is never carried by colour alone (partly implemented; see Implementation status):

| State | Icon / text cue | Colour role |
|---|---|---|
| Poor | ✖ "Poor" label | danger |
| Good | ◐ "Good" label | warning |
| Excellent | ✔ "Excellent" label | success |
| Correct / Incorrect | ✔ / ✖ with text | success / danger |
| Comparative Modelling highlights | ✔ / ✖ / ⚠ marker beside each criterion | success / danger / warning |

## Contrast (WCAG)

Targets: AA (4.5:1 text) in every theme; AAA (7:1) for High-Contrast Light; Board text at least AA in every Board Theme; borders 3:1 in High-Contrast Light. Computed ratios:

| Pair | Classic | High-Contrast Light | Dark | Calm (low-glare) | College Brand (QMC) |
|---|---|---|---|---|---|
| text on bg | 16.5 | 21.0 | 16.3 | 12.6 | 12.6 |
| text on surface | 17.9 | 21.0 | 13.4 | 13.7 | 14.2 |
| text-muted on surface | 6.4 | 12.6 | 7.0 | 7.2 | 7.5 |
| on-primary on primary | 5.2 | 11.2 | 7.0 | 5.8 | 11.4 |
| primary on surface | 5.2 | 11.2 | 5.8 | 5.6 | 11.4 |
| accent on surface | 5.2 | 11.2 | 5.8 | 5.6 | 5.0 |
| success on success-soft | 4.6 | 8.9 | 7.7 | 5.1 | 5.7 |
| warning on warning-soft | 4.5 | 7.4 | 7.9 | 4.8 | 5.2 |
| danger on danger-soft | 5.3 | 8.4 | 5.5 | 5.3 | 6.3 |
| purple on purple-soft | 6.0 | 10.3 | 7.6 | 5.1 | 5.4 |
| border on surface | 1.3 | 21.0 | 1.4 | 1.6 | 1.5 |

Decorative borders in non-High-Contrast themes are exempt from the 3:1 target.

## College Brand rules (from QMC guidance)

- Header: white background with the **colour** logo, plus a red accent rule. Never place the colour logo on a coloured background; use the white logo there.
- Do not use the rainbow swoosh or colour-stripe elements on new projects.
- Headings Bebas, body Open Sans (Verdana fallback). Logo shown only in this theme; the logo file is still to be supplied.

## Implementation status

Implemented:

- `public/themes.css`: one `html[data-theme=...]` block per theme (palette + typeface); `public/styles.css` `:root` keeps Classic as the default and defines every variable.
- `public/fonts.css` + `public/fonts/`: self-hosted Lexend, Open Sans and Bebas Neue (latin subsets, licences alongside).
- `public/theme.js`: Device Theme, remembered in `localStorage` (`starter_device_theme`); picker mounts into any `[data-theme-picker]` (Teacher Console header, student top bar).
- Board Theme: `BOARD_THEMES` in `lib/starter-session.mjs`, buttons in the Live Session bar, `body.theme-*` plus `html[data-theme]` in `board.js`. The Board keeps its flat `--b-*` variables, defined per theme in `board.html`.
- Roughly 230 hard-coded hex colours in `styles.css`, `teacher.html`, `student.html`, `index.html`, `teacher.js` and `student.js` were replaced by theme variables.

Deliberate exceptions: QR code backgrounds (must stay white to scan), the white fill of the handwriting-photo canvas, and `college-starter-activities-standalone.html` / root `index.html` (a separate offline copy, not yet themed). The Simulator Hub page (`public/index.html`) always uses the Classic variables.

Still to do: the exact QMC colours and logo file, a visual contrast pass on the Board in every theme, and the non-colour cues for Poor/Good/Excellent where they are still colour-only.
