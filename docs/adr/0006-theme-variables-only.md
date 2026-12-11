# 0006. Themes via Variables Only, Board Theme Carried in the Snapshot

Date: 2026-12-11

## Status

Proposed (design only; no code changed yet)

## Context

The UI is styled by `public/styles.css`, a separate `:root` in `public/board.html`, and roughly 230 hard-coded hex colours across the HTML and `teacher.js` / `student.js`. We want selectable **Themes** (Classic, High-Contrast Light, Dark, Calm, College Brand) for accessibility, personalisation and QMC branding. The **Board** must be themeable independently of any device, and may be reopened or run in a separate window.

## Decision

1. **Variables only**: every colour and typeface comes from semantic theme variables (e.g. `--bg`, `--surface`, `--primary`, `--success`, `--font-sans`). Hard-coded hex values and font names are not allowed in markup, scripts or stylesheets. The Board's own `:root` is replaced by the shared theme definitions.
2. **Meaning is not colour alone**: Poor/Good/Excellent, correct/incorrect and **Comparative Modelling** highlights always carry an icon or text cue; hues are tuned per theme.
3. **Two scopes**: a **Device Theme** (any theme, stored per device) and a **Board Theme** (Classic, High-Contrast Light, Dark or College Brand; Calm excluded) chosen by the teacher.
4. **Board Theme travels in the Board Snapshot**: every snapshot names its theme; unknown names fall back to Classic.
5. **Quality bar**: WCAG AA for all themes, AAA for High-Contrast Light, and AA minimum for Board text in every Board Theme.
6. **Fonts are self-hosted** (Open Sans, Bebas, Lexend) so themes work offline and make no third-party requests.

## Consequences

- **Positive**: new themes are data, not code; the Board stays consistent with the teacher's choice; accessibility is checkable per theme.
- **Negative**: a one-off migration of ~230 hard-coded colours; the Board and student screens need regression checking in every theme; font files add to the bundle.
