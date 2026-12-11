# Scaffolding Switcher and Comparative Modelling via Single-Source `howToAnswer`

We are evolving the static `answer_guide` ("How to Answer") panel into a live **Scaffolding Switcher** backed by a single structured `how_to_answer_json` column on `questions` (containing `successCriteria`, ordered `steps`, and an optional `comparison` object) while keeping legacy plain-text `answer_guide` functional as a fallback.

To avoid duplicate authoring, **Backward Fading** levels (Level 3 full worked example, Level 2 completion task masking the final step(s), Level 1 structural skeleton of step labels + keywords, and Level 0 hidden) and the strong/accurate primary response for **Comparative Modelling** are all derived from the same `steps` array, paired with `altResponse` and `annotations` (`target`, `quote`, `critique`, `status`, optional `criterionIndex`) for colour-coded criteria reveals.

**Scaffolding Switcher** and **Comparative Modelling** remain **Board**-only teacher-led modelling tools stored in live session state (resetting to Level 0 on question change) and stay separate from **Deconstruct Question**'s editable student rewrite **Exemplars** (`exemplars_json`). Live visualiser actions (per-step reveal, keyword highlight, and criteria highlight) can be triggered from either the **Teacher Console** or directly on an interactive **Board**.
