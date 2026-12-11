# 0006. Themes via Variables Only, Board Theme Carried in the Snapshot

Date: 2026-12-11

## Status

Accepted (implemented)

## Context

The UI is styled by `public/styles.css`, a separate `:root` in `public/board.html`, and roughly 230 hard-coded hex colours across the HTML and `teacher.js` / `student.js`. We want selectable **Themes** (Classic, High-Contrast Light, Dark, Calm, College Brand) for accessibility, personalisation and QMC branding. The **Board** must be themeable independently of any device, and may be reopened or run in a separate window.

## Decision

1. **Variables only**: every colour and typeface comes from semantic theme variables (e.g. `--bg`, `--surface`, `--primary`, `--success`, `--font-sans`). Hard-coded hex values and font names are not allowed in markup, scripts or stylesheets. The Board keeps its flat `--b-*` variables, but they are defined per theme in `board.html` and the Board also follows the shared `data-theme`. QR code backgrounds stay white so they scan.
2. **Meaning is not colour alone**: Poor/Good/Excellent, correct/incorrect and **Comparative Modelling** highlights always carry an icon or text cue; hues are tuned per theme.
3. **Two scopes**: a **Device Theme** (any theme, stored per device) and a **Board Theme** chosen by the teacher. The Board already had a theme setting (`light`, `dark`, `cream`), so Calm (`cream`) stays available on the Board and Classic and College Brand were added.
4. **Board Theme travels with the session state**: the Board renders the theme named in its state; unknown names fall back to High-Contrast Light (`light`, the existing default).
5. **Quality bar**: WCAG AA for all themes, AAA for High-Contrast Light, and AA minimum for Board text in every Board Theme.
6. **Fonts are self-hosted** (Open Sans, Bebas, Lexend) so themes work offline and make no third-party requests.

## Consequences

- **Positive**: new themes are data, not code; the Board stays consistent with the teacher's choice; accessibility is checkable per theme.
- **Negative**: a one-off migration of ~230 hard-coded colours; the Board and student screens need regression checking in every theme; font files add to the bundle.
