# Local Markdown Issue Tracker

Conventions for Wayfinder maps and decision tickets in this workspace:

- **Map**: `000-map.md` (label `wayfinder:map`)
- **Child tickets**: `NNN-<slug>.md` with YAML frontmatter:
  - `id`: ticket number (e.g. `001`)
  - `title`: human-readable ticket name
  - `parent`: `000`
  - `label`: one of `wayfinder:grilling`, `wayfinder:prototype`, `wayfinder:research`, `wayfinder:task`
  - `status`: `open` | `closed`
  - `assignee`: `null` (unclaimed) or claimant identifier
  - `blocked_by`: list of ticket IDs that must be `closed` before this ticket enters the frontier
- **Frontier**: open, unassigned tickets whose `blocked_by` list contains no open tickets.
- **Resolution**: recorded under a `## Resolution` section appended when closing the ticket, and gisted in `000-map.md` under `## Decisions so far`.
