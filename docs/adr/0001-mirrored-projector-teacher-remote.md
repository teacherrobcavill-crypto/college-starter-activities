# 0001. Mirrored-Safe Mode for Single-Screen Classrooms

Date: 2026-12-09

## Status

Accepted (supersedes Teacher Remote / Host PIN)

## Context

Most college classrooms run Windows laptops with **mirrored** projectors (duplicate display), teachers cannot change Windows display settings before a 5-minute starter, and **use of teacher phones is not allowed**. Therefore, only one physical screen exists, and any unmoderated text rendered on the laptop is immediately visible to the class.

## Decision

1. **Mirrored-Safe Mode (Default for mirrored rooms)**: While students submit answers, the laptop shows only the **Board** question and a live response counter (`14 / 22 answered`) — no free-text responses are rendered. When ready, the teacher clicks **Reveal All (Anonymised)**, which runs responses through a built-in profanity/blocklist filter and provides a **1-click Mute** button on each projected card.
2. **Projector Blank / Freeze Workflow**: Teachers who have a **Blank / Freeze** button on their classroom projector remote or wall panel can blank the projector, switch to the **Teacher Console** to selectively **Show on Board**, and unblank.

## Consequences

- **Positive**: Works on a single mirrored Windows laptop with zero display-setting changes and zero teacher phone use.
- **Negative**: Without blanking the projector, teachers cannot selectively pre-screen individual free-text answers before revealing them; safeguarding relies on anonymisation, the profanity filter, and 1-click Mute.
