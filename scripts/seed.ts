import fs from 'fs';
import path from 'path';
import { config } from '../server/config';
import { log } from '../server/logger';
import { pool, pingDatabase } from '../server/db/pool';
import { ensureDefaultUser } from '../server/users/repository';
import { runMigrations } from './migrate';

const SEED_RESOURCES: Array<{
  name: string;
  type: 'notes' | 'pdf' | 'textbook';
  subject: string;
  content: string;
}> = [
  {
    name: 'Anatomy Basics',
    type: 'notes',
    subject: 'Anatomy',
    content: `# Anatomy Basics

## Introduction
Anatomy is the study of the structure of the human body. Understanding anatomical relationships is foundational for clinical practice.

## Skeletal System
The human skeleton consists of 206 bones in the adult. It provides structural support, protects vital organs, and enables movement through articulation with muscles.

## Muscular System
There are three types of muscle tissue: skeletal, cardiac, and smooth. Skeletal muscle is voluntary; cardiac and smooth are involuntary.

## Cardiovascular Anatomy
The heart has four chambers: right atrium, right ventricle, left atrium, and left ventricle. The left ventricle pumps oxygenated blood to the systemic circulation.

## Nervous System
The nervous system is divided into the central nervous system (brain and spinal cord) and the peripheral nervous system (cranial and spinal nerves).`,
  },
  {
    name: 'Cardiac Cycle Overview',
    type: 'notes',
    subject: 'Physiology',
    content: `# Cardiac Cycle Overview

## Definition
The cardiac cycle is the sequence of mechanical and electrical events that occur during one complete heartbeat, comprising systole and diastole.

## Phases
1. Atrial systole — atria contract, pushing blood into the ventricles.
2. Ventricular systole — ventricles contract, ejecting blood into pulmonary artery and aorta.
3. Diastole — ventricles relax and fill from the atria.

## Heart Sounds
- S1: closure of the atrioventricular (mitral, tricuspid) valves.
- S2: closure of the semilunar (aortic, pulmonary) valves.
- S3 and S4 may indicate pathology when prominent.

## Key Numbers
- Normal heart rate: 60-100 bpm
- Cardiac output: ~5 L/min at rest
- Stroke volume: ~70 mL per beat`,
  },
  {
    name: 'Vitamin Deficiencies',
    type: 'notes',
    subject: 'Biochemistry',
    content: `# Vitamin Deficiencies

## Vitamin B12 Deficiency
Vitamin B12 deficiency can cause megaloblastic anemia and neurological symptoms including peripheral neuropathy. Common causes include pernicious anemia and strict vegan diets without supplementation.

## Vitamin C Deficiency
Vitamin C deficiency causes scurvy, characterized by impaired collagen synthesis leading to bleeding gums, poor wound healing, and subcutaneous hemorrhages.

## Vitamin D Deficiency
Vitamin D deficiency in adults causes osteomalacia; in children, rickets. It results from inadequate sun exposure, dietary insufficiency, or malabsorption.

## Vitamin A Deficiency
Vitamin A deficiency causes night blindness and, in severe cases, xerophthalmia and total blindness.`,
  },
];

interface SeedPersona {
  email: string;
  name: string;
  role: 'student' | 'teacher' | 'admin';
}

const SEED_PERSONAS: SeedPersona[] = [
  { email: 'admin@trustcal.local', name: 'TrustCal Admin', role: 'admin' },
  { email: 'teacher.alice@trustcal.local', name: 'Alice (Teacher)', role: 'teacher' },
  { email: 'teacher.dave@trustcal.local', name: 'Dave (Teacher)', role: 'teacher' },
  { email: 'student.bob@trustcal.local', name: 'Bob (Student)', role: 'student' },
  { email: 'student.carol@trustcal.local', name: 'Carol (Student)', role: 'student' },
];

interface SeedCohort {
  name: string;
  institution: string | null;
  academic_year: string | null;
  description: string | null;
  members: Array<{ email: string; role: 'student' | 'teacher' | 'ta' }>;
}

const SEED_COHORTS: SeedCohort[] = [
  {
    name: 'Year 4 — Cohort A',
    institution: 'TrustCal Medical',
    academic_year: '2026',
    description: 'Primary teaching cohort — alice teaches bob + carol.',
    members: [
      { email: 'teacher.alice@trustcal.local', role: 'teacher' },
      { email: 'student.bob@trustcal.local', role: 'student' },
      { email: 'student.carol@trustcal.local', role: 'student' },
    ],
  },
  {
    name: 'Year 4 — Cohort B',
    institution: 'TrustCal Medical',
    academic_year: '2026',
    description: 'Second cohort — empty; taught by dave.',
    members: [{ email: 'teacher.dave@trustcal.local', role: 'teacher' }],
  },
];

async function seedPersonasAndCohorts(): Promise<void> {
  const { query } = await import('../server/db/pool');

  // Upsert every persona (idempotent). New users get a default prefs row.
  for (const p of SEED_PERSONAS) {
    const existing = await query<{ id: string }>(
      `SELECT id FROM users WHERE email = $1`,
      [p.email]
    );
    if (existing.length > 0) {
      // Sync role in case the migration default was 'student' from a prior seed.
      await query(`UPDATE users SET role = $1 WHERE id = $2`, [p.role, existing[0].id]);
      continue;
    }
    const inserted = await query<{ id: string }>(
      `INSERT INTO users (email, name, role) VALUES ($1, $2, $3) RETURNING id`,
      [p.email, p.name, p.role]
    );
    const uid = inserted[0].id;
    await query(
      `INSERT INTO user_preferences (user_id) VALUES ($1) ON CONFLICT DO NOTHING`,
      [uid]
    );
  }

  // Upsert cohorts + memberships.
  for (const c of SEED_COHORTS) {
    const existing = await query<{ id: string }>(
      `SELECT id FROM cohorts WHERE name = $1`,
      [c.name]
    );
    let cohortId: string;
    if (existing.length > 0) {
      cohortId = existing[0].id;
    } else {
      const inserted = await query<{ id: string }>(
        `INSERT INTO cohorts (name, institution, academic_year, description)
         VALUES ($1, $2, $3, $4) RETURNING id`,
        [c.name, c.institution, c.academic_year, c.description]
      );
      cohortId = inserted[0].id;
    }
    for (const m of c.members) {
      const userRow = await query<{ id: string }>(
        `SELECT id FROM users WHERE email = $1`,
        [m.email]
      );
      const userId = userRow[0]?.id;
      if (!userId) continue;
      await query(
        `INSERT INTO cohort_members (cohort_id, user_id, role)
         VALUES ($1, $2, $3)
         ON CONFLICT (cohort_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
        [cohortId, userId, m.role]
      );
    }
  }

  log.info('seed: personas + cohorts complete');
}

export async function seedDatabase(): Promise<void> {
  const ok = await pingDatabase();
  if (!ok) {
    log.warn('database unreachable — skipping seed');
    return;
  }

  await runMigrations();

  // Phase 6 — seed personas + cohorts first (idempotent). Always run so a
  // previously-seeded dev DB still gets the new teacher rows.
  await seedPersonasAndCohorts();

  const user = await ensureDefaultUser();
  const userId = user.id;

  const { query } = await import('../server/db/pool');
  const existing = await query<{ id: string; name: string }>(
    `SELECT id, name FROM resources WHERE user_id = $1`,
    [userId]
  );

  if (existing.length > 0) {
    log.info('seed: resources already exist, skipping seed');
    return;
  }

  log.info('seed: inserting demo resources');
  for (const r of SEED_RESOURCES) {
    const filename = `seed_${Date.now()}_${r.name.replace(/[^A-Za-z0-9]+/g, '_')}.txt`;
    const uploads = path.join(config.storage.root, 'uploads');
    if (!fs.existsSync(uploads)) fs.mkdirSync(uploads, { recursive: true });
    const filepath = path.join(uploads, filename);
    fs.writeFileSync(filepath, r.content, 'utf-8');

    const inserted = await query<{ id: string }>(
      `INSERT INTO resources (user_id, name, type, subject, file_path, mime_type, size, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'uploading') RETURNING id`,
      [userId, r.name, r.type, r.subject, path.relative(config.storage.root, filepath), 'text/plain', r.content.length]
    );
    const id = inserted[0].id;
    const { processResource } = await import('../server/resources/repository');
    try {
      await processResource(id, userId);
    } catch (err) {
      log.warn('seed processing failed for resource', {
        name: r.name,
        err: err instanceof Error ? err.message : String(err),
      });
    }
  }

  log.info('seed: complete');
}

if (require.main === module) {
  (async () => {
    try {
      await seedDatabase();
      await pool.end();
      process.exit(0);
    } catch (err) {
      log.error('seed failed', { err: err instanceof Error ? err.message : String(err) });
      await pool.end();
      process.exit(1);
    }
  })();
}
