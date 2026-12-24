-- The app has always offered "Clinical reasoning" and "Viva voce" questions,
-- and this rule refused to store either.
ALTER TABLE practice_questions DROP CONSTRAINT IF EXISTS practice_questions_question_type_check;
ALTER TABLE practice_questions ADD CONSTRAINT practice_questions_question_type_check
  CHECK (question_type IN
    ('mcq', 'true_false', 'sba', 'short_answer', 'case_based', 'clinical_reasoning', 'viva'));
