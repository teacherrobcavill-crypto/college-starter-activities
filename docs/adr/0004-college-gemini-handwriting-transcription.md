# ADR 0004: Zero-Key College Gemini Batch Flow for Handwriting Transcription

## Status
Accepted

## Context
Many college classrooms do not have a computer for every student, so learners frequently complete **Open Questions**, **Stretch Questions**, and **Deconstruct Questions** on paper and upload photos from their phones. Teachers need an editable electronic text version of those handwritten responses (for Word, PDF, Google Docs, and CSV export, as well as Before & After diffing between 1st and 2nd drafts) while preserving the original student wording and spelling for accurate marking.

Crucially, the application must remain portable so it can either run on Cloudflare Workers or be self-hosted on college servers with zero paid API keys or cloud vendor lock-in.

## Options Considered
1. **Cloudflare Workers AI (`env.AI` vision model):** Automatic server-side transcription, but ties the feature to Cloudflare Workers and would break or require replacement if self-hosted on college servers.
2. **Browser-only OCR (e.g., Tesseract.js):** Free and portable, but produces poor accuracy on real student handwriting on lined paper.
3. **Zero-key College Gemini Single-PDF Batch Flow (chosen):** Generates a single multi-page PDF containing all un-transcribed handwritten photos (each page labelled with a batch ID and student name under the college Workspace license), copies a verbatim JSON transcription prompt to the clipboard, opens College Gemini, and auto-imports Gemini's JSON reply back into each student's response.

## Decision
Implement the **Zero-Key College Gemini Single-PDF Batch Flow** using a pure-JS, zero-dependency PDF builder (`lib/handwriting-batch.mjs`) and dedicated transcription columns (`initial_photo_transcript`, `photo_transcript`) on `responses`.

- **Terminology-preserving fidelity:** By default, the Gemini prompt lightly tidies obvious handwriting slips in common everyday English words and basic punctuation for clean marking, while **never** rewriting, correcting, or inventing subject-specific key terminology, technical terms, formulas, or factual claims; uncertain readings are marked `[word?]` and unreadable words `[illegible]`. Teachers can untick the checkbox for **strict verbatim** mode (e.g., spelling/literacy marking).
- **Teacher review & caching:** Transcriptions are stored on each response so photos are only transcribed once and teachers can edit any misread word inline before exporting.
- **Export & Board display:** Word, PDF, and Google Doc exports place the editable transcribed text above the original photo for verification (and run word-diff highlighting when both 1st and 2nd photos are transcribed); CSV places the transcribed text directly in the response column; revealed Board cards display the transcribed text alongside the photo for projector readability. On **Deconstruct Questions**, Column 1 (`Original Sample Answer`) strictly holds the teacher's sample answer while Column 2 (`Student Rewritten Answer`) holds all student output (transcribed handwriting diffed against Column 1 + handwritten photo(s)).
- **25-student PDF batching:** Up to 25 photos (or 20 MB of JPEG data) are bundled into 1 single multi-page PDF so teachers bypass Gemini's 10-file upload limit; larger classes automatically split into numbered 25-photo PDF batches.
- **Stretch Question parity:** Photo uploads and export/transcription support are extended to **Stretch Questions** alongside **Open** and **Deconstruct Questions**.

## Consequences
- Works identically on Cloudflare Workers and self-hosted Node.js college servers with zero external API keys, zero npm dependencies, and zero per-request cost.
- Requires one manual drag-and-drop of a single generated PDF into College Gemini and one paste back, matching the existing zero-key "Generate with College Gemini" teacher workflow.
