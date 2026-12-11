# College Starter Activities

A self-contained, college-wide web application for UK FE/sixth-form teachers to author, project, and run 5–10 minute lesson starter activities with live student responses.

## Language

**Starter Activity**:
A lightweight 5–10 minute opening classroom task displayed at the start of a lesson, consisting of one or more **Questions** presented on a **Board** while students respond on their devices.
_Avoid_: Lesson, slide deck, quiz show, bell-ringer

**Board**:
The projected classroom display (ranging from `1024x768` SMART boards to HD projectors) showing the active **Starter Activity** and any responses the teacher chooses to reveal.
_Avoid_: Projector screen, presentation view, TV

**Multiple Choice Question**:
A whole-class **Question** with predefined answer options from which every student selects a choice.
_Avoid_: Poll, MCQ, closed question

**Open Question**:
A whole-class **Question** prompting every student to submit a short free-text response.
_Avoid_: Free text, general question, essay

**Directed Question**:
A **Question** assigned to one or more specific named students rather than the whole class.
_Avoid_: Cold-call, targeted prompt, individual question

**Stretch Question**:
An optional higher-level **Question** discreetly routed to identified more-able students during a **Starter Activity**.
_Avoid_: Extension task, bonus question, G&T question

**Deconstruct Question**:
A **Question** paired with a **How to Answer** guide and three graded **Exemplars** (**Poor**, **Good**, and **Excellent**) that the teacher can selectively project on the **Board** or send to students as an editable copy to critique, fix, and rewrite.
_Avoid_: Rewrite task, error-spotting question, critique mode

**Exemplar**:
One of three graded sample answers (**Poor**, **Good**, or **Excellent**) attached to a **Deconstruct Question**, shown neutrally as a "Sample Answer" to students until the teacher reveals its tier label.
_Avoid_: Model answer, demo answer, sample text

**Mirrored-Safe Mode**:
A fallback single-screen **Teacher Console** mode for classrooms still in Duplicate display mode where incoming response text is hidden behind a live counter until revealed.
_Avoid_: Blurred mode, blind mode, single-screen hack

**Board Snapshot**:
An immutable JSON payload pushed from the **Teacher Console** to the **Board** over `BroadcastChannel`; the **Board** renders only the latest snapshot and stays frozen until the next push.
_Avoid_: Live stream, video freeze, hardware freeze

**Stage Starter**:
Queuing a prepared **Starter Activity** in the **Teacher Console** before connecting to the projector, ready to cast on plug-in without exposing teacher prep.
_Avoid_: Save draft, pre-load

**Cast to Projector**:
Launching the **Board** window onto the external projector coordinates via Chromium's Window Management API (`getScreenDetails()`) and locking it full-screen (`requestFullscreen({ screen })`).
_Avoid_: Share screen, mirror display

**Push to Board**:
Explicitly sending a new **Board Snapshot** (next **Question** or moderated/selected responses) from the **Teacher Console** to update the frozen **Board** and immediately hold static again.
_Avoid_: Unfreeze, refresh, broadcast

**Large QR Overlay**:
A full-screen centred modal on the **Board** displaying an enlarged scannable QR code, join code, and join URL so students anywhere in the classroom can join from their devices, toggleable from either the **Board** or the **Teacher Console**.
_Avoid_: QR popup, big code screen, join modal

**Photo Spotlight**:
A **Board** layout that enlarges one revealed photo response (or a small set of them) to fill the stage so handwriting is legible to the whole class, with the prompt reduced to a single line and any **Handwriting Transcription** shown alongside.
_Avoid_: Zoom mode, lightbox, fullscreen photo

**Handwriting Transcription**:
An editable text copy of a student's handwritten photo response—optionally tidying everyday words and punctuation for readability while preserving subject-specific key terminology untouched, with `[word?]` for uncertain readings and `[illegible]` for unreadable text—stored alongside the original photo for teacher review, Before & After diffing, Board projection, and marking export.
_Avoid_: OCR text, AI rewrite, auto-corrected copy

**Scaffolding Switcher**:
A live **Teacher Console** control that adjusts how much modelling support for a **Question** is projected on the **Board**, switching between **Backward Fading** levels (0–3) and **Comparative Modelling**.
_Avoid_: Scaffold slider, help toggle, hint bar

**Worked Example**:
An ordered sequence of pre-solved reasoning steps and key terms for a **Question** that models how to construct a full-marks answer.
_Avoid_: Model guide, step-by-step hint, answer key

**Backward Fading**:
Progressive removal of **Worked Example** support across four levels—from a full worked example (Level 3), through a completion task with final steps masked (Level 2) and a structural skeleton of step labels and keywords (Level 1), to independent recall (Level 0).
_Avoid_: Gradual release, step hiding, fading slider

**Comparative Modelling**:
A split-screen **Board** mode that places two contrasting sample responses side by side against explicit **Success Criteria** (either Strong vs. Weak or Spot the Error) so the class can evaluate them before revealing colour-coded criteria highlights.
_Avoid_: A/B comparison, exemplar battle, split view

**Success Criteria**:
A short checklist of explicit requirements that a strong response to a **Question** must satisfy, used to anchor **Comparative Modelling** and class evaluation.
_Avoid_: Mark scheme, rubric, checklist


**Theme**:
A named combination of colours and typeface that restyles a screen without changing its content or layout. Meaning (e.g. Poor/Good/Excellent, correct/incorrect) is never carried by colour alone.
_Avoid_: Skin, mode, colour scheme

**Board Theme**:
The **Theme** the teacher selects for the **Board**, chosen for projector legibility and independent of any device's own Theme.
_Avoid_: Projector mode, display mode

**Device Theme**:
The **Theme** a person selects for their own **Teacher Console** or student device, remembered on that device and never affecting the **Board** or anyone else.
_Avoid_: User preference, personal skin

**College Brand Theme**:
The **Theme** that follows Queen Mary's College (QMC) brand guidance: red and grey identity, Open Sans body text, Bebas headings; the colour logo appears only on white and the white logo only on coloured backgrounds.
_Avoid_: QMC skin, corporate mode
