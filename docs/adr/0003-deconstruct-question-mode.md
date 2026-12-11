# Deconstruct Question Mode with Independent Board & Student Exemplar Controls

We added `deconstruct` as a first-class question type alongside `mcq`, `open`, `directed`, and `stretch`, storing a `How to Answer` guide and three graded exemplars (`poor`, `good`, `excellent`) on each question via `exemplars_json` (migrating the SQLite `questions` table `CHECK` constraint safely in place).

During a live session, **Board** display (`deconstruct_board_tiers` + `show_answer_guide`) is controlled independently from the editable exemplar sent to students (`deconstruct_student_tier`), and tier labels (`Poor` / `Good` / `Excellent`) are hidden by default (`deconstruct_show_labels = 0`, shown neutrally as "Sample Answer") so teachers can project guidance or compare exemplars on the Board without revealing grades or overwriting students' in-progress rewrites.
