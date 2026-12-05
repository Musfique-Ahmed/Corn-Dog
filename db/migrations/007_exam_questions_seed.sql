-- TrustCal AI — Exam question seed loader (Phase 4)
-- Inlines 10 hand-curated MBBS exam items so the new Library tab is not
-- empty on day one. The rows also exist as a reference fixture in
-- db/seed/exam_questions_seed.sql.
--
-- Real-world banks (USMLE-Rx style corpora, Bangla MCQ banks, etc.) are
-- loaded via POST /api/practice/exam/ingest, not via SQL.
--
-- Idempotent: each row is matched via a NOT EXISTS clause on (topic, question)
-- so re-running the migration is a no-op.

INSERT INTO practice_questions
  (user_id, pool_type, topic, subtopic, difficulty, question_type,
   question, options, correct_answer, explanation,
   exam_years, frequency, probability, importance, most_recent_year)
SELECT u.id, 'exam', q.topic, q.subtopic, q.difficulty, 'mcq',
       q.question, q.options, q.correct_answer, q.explanation,
       q.exam_years, q.frequency, q.probability, q.importance, q.most_recent_year
FROM users u
CROSS JOIN (VALUES
  ('Cardiology','Valvular disease','medium',
   'Most common cause of mitral stenosis in a 35-year-old Bangladeshi patient?',
   '["A. Rheumatic fever","B. Degenerative calcification","C. Infective endocarditis","D. Congenital malformation"]'::jsonb,
   '"A"'::jsonb,
   'Rheumatic heart disease remains the dominant cause of mitral stenosis in South-Asia.',
   ARRAY[2018,2019,2020,2021,2022,2023]::INTEGER[], 6, 0.86, 0.71, 2023),
  ('Pulmonology','Asthma','easy',
   'First-line maintenance therapy for moderate persistent asthma in an adult?',
   '["A. Short-acting beta-2 agonist alone","B. Inhaled corticosteroid + LABA","C. Oral theophylline","D. Leukotriene receptor antagonist alone"]'::jsonb,
   '"B"'::jsonb,
   'GINA step 3-4 recommends low-dose ICS-formoterol as maintenance and reliever; ICS+LABA controls inflammation and bronchodilation.',
   ARRAY[2019,2020,2021,2022,2023]::INTEGER[], 5, 0.71, 0.65, 2023),
  ('Pediatrics','Neonatology','medium',
   'A 2-day-old newborn has bilious vomiting. Most likely diagnosis?',
   '["A. Pyloric stenosis","B. Duodenal atresia","C. Hirschsprung disease","D. Tracheoesophageal fistula"]'::jsonb,
   '"B"'::jsonb,
   'Bilious vomiting within the first 48 hours of life suggests obstruction distal to the ampulla of Vater; duodenal atresia classically presents with the "double-bubble" sign.',
   ARRAY[2018,2019,2020,2021,2022,2023]::INTEGER[], 6, 0.86, 0.71, 2023),
  ('Gastroenterology','Hepatobiliary','hard',
   'A patient with chronic liver disease has flapping tremor, confusion, and asterixis. Best next step?',
   '["A. IV albumin","B. Lactulose","C. Vitamin K","D. Proton pump inhibitor"]'::jsonb,
   '"B"'::jsonb,
   'Hepatic encephalopathy is managed with lactulose (reduces ammonia absorption) and rifaximin; the asterixis reflects metabolic dysfunction of the brain.',
   ARRAY[2020,2021,2022,2023]::INTEGER[], 4, 0.57, 0.57, 2023),
  ('Infectious Disease','Tuberculosis','medium',
   'Most appropriate initial diagnostic test for suspected pulmonary tuberculosis in an adult?',
   '["A. Tuberculin skin test","B. Sputum AFB smear","C. Chest X-ray","D. Interferon-gamma release assay"]'::jsonb,
   '"B"'::jsonb,
   'Sputum AFB smear microscopy is the first-line rapid diagnostic in high-burden settings; it is cheap, fast, and confirms infectivity.',
   ARRAY[2017,2018,2019,2020,2021,2022,2023]::INTEGER[], 7, 1.0, 0.79, 2023),
  ('Neurology','Stroke','hard',
   'A 60-year-old presents with sudden right hemiparesis and aphasia within 90 minutes. Best initial therapy?',
   '["A. Aspirin","B. Intravenous thrombolysis","C. Heparin","D. Warfarin"]'::jsonb,
   '"B"'::jsonb,
   'Within the 4.5-hour window, IV alteplase (or tenecteplase) is first-line for acute ischemic stroke without contraindications.',
   ARRAY[2019,2020,2021,2022,2023]::INTEGER[], 5, 0.71, 0.65, 2023),
  ('Hematology','Anemia','easy',
   'Microcytic hypochromic anemia with a low ferritin in a 25-year-old woman indicates?',
   '["A. Vitamin B12 deficiency","B. Iron deficiency anemia","C. Thalassemia trait","D. Anemia of chronic disease"]'::jsonb,
   '"B"'::jsonb,
   'Iron deficiency is the most common cause of microcytic anemia in women of reproductive age; low ferritin is the most specific marker.',
   ARRAY[2018,2019,2020,2021,2022,2023]::INTEGER[], 6, 0.86, 0.71, 2023),
  ('Endocrinology','Diabetes','medium',
   'First-line oral therapy for a newly diagnosed type 2 diabetic patient with HbA1c of 8.5%?',
   '["A. Sulfonylurea","B. Metformin","C. Pioglitazone","D. DPP-4 inhibitor"]'::jsonb,
   '"B"'::jsonb,
   'Metformin is the first-line oral agent unless contraindicated; it lowers HbA1c by 1-2% and does not cause hypoglycemia.',
   ARRAY[2017,2018,2019,2020,2021,2022,2023]::INTEGER[], 7, 1.0, 0.79, 2023),
  ('Obstetrics & Gynecology','Antenatal care','medium',
   'Recommended daily dose of folic acid in pregnancy to prevent neural tube defects?',
   '["A. 200 micrograms","B. 400 micrograms","C. 1 milligram","D. 5 milligrams"]'::jsonb,
   '"B"'::jsonb,
   'WHO recommends 400 micrograms folic acid daily starting before conception and continuing through the first trimester.',
   ARRAY[2019,2020,2021,2022,2023]::INTEGER[], 5, 0.71, 0.65, 2023),
  ('Surgery','Trauma','hard',
   'A penetrating abdominal trauma patient is hemodynamically unstable. Best next step?',
   '["A. CT scan","B. FAST ultrasound","C. Diagnostic laparoscopy","D. Exploratory laparotomy"]'::jsonb,
   '"D"'::jsonb,
   'Unstable penetrating abdominal trauma requires immediate exploratory laparotomy — there is no time or stability for imaging in this setting.',
   ARRAY[2020,2021,2022,2023]::INTEGER[], 4, 0.57, 0.57, 2023)
) AS q(topic, subtopic, difficulty, question, options, correct_answer, explanation,
       exam_years, frequency, probability, importance, most_recent_year)
WHERE NOT EXISTS (
  SELECT 1 FROM practice_questions pq
  WHERE pq.user_id = u.id
    AND pq.pool_type = 'exam'
    AND pq.topic = q.topic
    AND pq.question = q.question
);