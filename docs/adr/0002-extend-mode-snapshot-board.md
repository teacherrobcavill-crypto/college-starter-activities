# 0002. Software Snapshot Freezing via Windows Extend & BroadcastChannel

Date: 2026-12-09

## Status

Accepted (supersedes [ADR-0001](./0001-mirrored-projector-teacher-remote.md) for Windows Extend classrooms)

## Context

A web browser cannot send hardware `FREEZE` signals over HDMI/USB-C in Windows Duplicate mode, and teacher phone use is not permitted. However, setting Windows (`Win + P`) to **Extend** once is remembered per projector EDID by Windows 11, keeping the teacher's laptop screen private while giving the **Board** its own external display.

## Decision

1. **Software Snapshot Freezing (`BroadcastChannel`)**: Decouple the **Board** window from live student response streams. The **Board** only renders the last immutable **Board Snapshot** pushed by the **Teacher Console** over `BroadcastChannel`, so it is automatically frozen by default between **Push to Board** actions.
2. **Chromium Window Management (`window.getScreenDetails()`)**: Listen for `screenschange` when the projector is plugged in, show a `"Projector Ready — Press Space to Cast"` bar, and on one user gesture (click or Spacebar) open the **Board** window at the external display's `availLeft, availTop` and call `requestFullscreen({ screen: externalScreen })` first (respecting Chromium popunder ordering).
3. **Optional Zero-Click Windows Helper**: Ship `start-projector-watcher.ps1` for IT/teachers who want HDMI plug-in to launch Edge full-screen on Display 2 with zero clicks.
4. **Graceful Fallback**: Browsers without `getScreenDetails()` (e.g. Safari) or single-screen setups still use `BroadcastChannel` across two windows or fall back to the built-in Classroom Simulator.

## Consequences

- **Positive**: True private moderation on the teacher's laptop, instant zero-network-latency **Board** updates, and automatic snapshot freezing without hardware projector remotes.
- **Negative**: Requires a one-time `Win + P → Extend` on each classroom projector (remembered by Windows 11 thereafter).
