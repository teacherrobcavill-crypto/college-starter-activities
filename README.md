# College Starter Activities

A **100% self-contained, zero-dependency** lightweight web application for UK FE / sixth-form teachers to run 5–10 minute lesson starter activities across `1024×768` SMART boards and HD projectors, with live student responses (**Multiple Choice**, **Open**, **Directed**, and discreet **Stretch Questions**).

No external SaaS, no `npm install`, no API keys, and **zero runtime connections to GitHub**.

---

## 1. Instant GUI Testing (Any Windows PC or Mac — Zero Install)

Open the live standalone simulator directly in Chrome, Edge, or Safari:

- **Live Preview (GitHub Pages):** https://teacherrobcavill-crypto.github.io/college-starter-activities/
- Or download `index.html` and double-click it offline on any computer.

Features in the standalone simulator:
- **Projected Board** preview with `SMART 1024×768 (4:3)` vs `HD 1920×1080 (16:9)` toggle, `Light` / `Dark` / `Cream` themes, and **Full-Screen Board** mode
- **Teacher Console** with private response inbox, moderation (`Hide` / `Selected` / `Reveal All`, `Anonymise`, `Highlight`, `Mute`), **Directed Question** targeting, and discreet **Stretch Question** delivery
- **Generate with College Gemini**: Copy tailored prompt → paste Gemini's JSON reply → immediately updates all editor boxes and the live Board
- **Simulated Student Phones** (standard & Stretch-flagged)

---

## 2. Live Multi-Device Classroom Server (Real Student Phones + Board)

Requires **Node.js 22+** (uses built-in `node:http` and `node:sqlite` — **zero npm packages**).

- **Windows:** Download the repo ZIP, extract it, and double-click `start-windows.bat`.
- **macOS:** Double-click `start-mac.command` (or run `node server.mjs` in Terminal).
- **Linux / College VM:** Run `node server.mjs` (default port `3000`, override with `PORT=8080 node server.mjs`).

### Classroom URLs (once running)
- `/` — Classroom Simulator Hub
- `/teacher` — Teacher Console (Private Screen)
- `/board/DEMO` — Classroom Board Projection (`1024×768` & HD)
- `/join/DEMO` — Student Join (Phones on Wi-Fi or Wired Lab PCs)
