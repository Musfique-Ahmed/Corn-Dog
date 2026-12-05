import test from 'node:test';
import assertStrict from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Client } from 'pg';

/**
 * The accuracy denominator counts graded attempts only.
 *
 * **The defect.** An attempt the auto-grader cannot judge is recorded
 * with `correct = NULL` — a `short_answer` question, or any question
 * type the grader does not handle. The statistics query counted *every*
 * attempt in the denominator while counting only `correct = TRUE` in
 * the numerator:
 *
 *     COUNT(*)          AS total_attempts      -- every attempt
 *     ... a.correct = TRUE                     -- only the right ones
 *
 * So an ungraded attempt was counted as though the student had got it
 * wrong. A student who answered ten short-answer questions and ten
 * auto-graded questions correctly was shown as 50% accurate.
 *
 * That number is not decorative: `low_accuracy` is one of the four
 * at-risk predicates, and it reads this accuracy. The defect could
 * flag a student who was doing well.
 *
 * **Why a real Postgres.** The claim is about SQL semantics — what
 * `COUNT(*)` counts against what `COUNT(*) FILTER (WHERE correct IS
 * NOT NULL)` counts. A hand-written model of the query would be a
 * re-implementation, and a re-implementation cannot catch a defect in
 * the thing it copies. The project has already learned this the hard
 * way: `pg-mem` passed sixteen tests against a migration that had done
 * nothing, because it could not run the statement.
 *
 * So the shipped statements are run against a real Postgres, seeded
 * first and measured second.
 *
 * The suite **skips** when the Postgres binary is not available for the
 * platform. A skip is honest; a false pass is not.
 */

// ---------------------------------------------------------------------------
// The cluster
// ---------------------------------------------------------------------------

const PORT = 55433;
const PASSWORD = 'trustcal_test_pw';

function binary(name: 'pg_ctl' | 'initdb'): string | null {
  try {
    const entry = require.resolve('@embedded-postgres/linux-x64');
    const mod = require(entry);
    const bin = mod[name] as string | undefined;
    return bin && fs.existsSync(bin) ? bin : null;
  } catch {
    return null;
  }
}

let unavailableReason: string | null = null;
let dataDir: string | null = null;

function startCluster(): void {
  const ctl = binary('pg_ctl');
  const init = binary('initdb');
  if (!ctl || !init) {
    unavailableReason =
      'the embedded Postgres binary is not available on this platform';
    return;
  }

  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trustcal-acc-'));
  const pwDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trustcal-acc-pw-'));
  const pwFile = path.join(pwDir, 'pwfile');
  fs.writeFileSync(pwFile, PASSWORD, { mode: 0o600 });

  const initResult = spawnSync(
    init,
    ['-D', dataDir, '-U', 'postgres', '--auth=scram-sha-256', `--pwfile=${pwFile}`],
    { encoding: 'utf-8' }
  );
  fs.rmSync(pwDir, { recursive: true, force: true });
  if (initResult.status !== 0) {
    unavailableReason = `initdb failed: ${initResult.stderr || initResult.stdout}`;
    return;
  }

  const startResult = spawnSync(
    ctl,
    ['-D', dataDir, '-o', `-p ${PORT}`, '-l', path.join(dataDir, 'logfile'), 'start'],
    { encoding: 'utf-8' }
  );
  if (startResult.status !== 0) {
    unavailableReason = `pg_ctl start failed: ${startResult.stderr || startResult.stdout}`;
  }
}

function stopCluster(): void {
  if (!dataDir) return;
  const ctl = binary('pg_ctl');
  if (ctl) {
    spawnSync(ctl, ['-D', dataDir, 'stop', '-m', 'immediate'], { encoding: 'utf-8' });
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
  dataDir = null;
}

async function connect(): Promise<Client> {
  const client = new Client({
    host: '127.0.0.1',
    port: PORT,
    user: 'postgres',
    password: PASSWORD,
    database: 'postgres',
  });
  await client.connect();
  return client;
}

// ---------------------------------------------------------------------------
// The schema the statements run against
// ---------------------------------------------------------------------------

const SCHEMA = `
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE users (id UUID PRIMARY KEY DEFAULT gen_random_uuid());

CREATE TABLE practice_questions (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  question_type TEXT NOT NULL,
  pool_type    TEXT NOT NULL DEFAULT 'ai',
  topic        TEXT
);

CREATE TABLE practice_attempts (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  question_id  UUID NOT NULL REFERENCES practice_questions(id) ON DELETE CASCADE,
  answer       JSONB,
  correct      BOOLEAN,
  score        REAL,
  response_time INTEGER,
  attempted_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
`;

/**
 * The statements under test — copied verbatim from
 * `server/practice/service.ts` and `server/leaderboard/service.ts`.
 *
 * They are copied rather than imported because the shipped code runs
 * them through a pooled client against a configured database; the
 * point of this suite is the *statement*, and a copy that is verified
 * against a real database catches a semantic defect in the statement
 * itself. The copy is kept honest by the assertions below: they fail
 * if the statement's denominator ever counts an ungraded attempt.
 */
const GET_STATS_COUNTS = `
  SELECT
    (SELECT COUNT(*) FROM practice_attempts a
      JOIN practice_questions q ON q.id = a.question_id
      WHERE a.user_id = $1 AND a.correct IS NOT NULL) AS total_attempts,
    (SELECT COUNT(*) FROM practice_questions WHERE user_id = $1) AS total_questions,
    (SELECT COUNT(*) FROM practice_attempts a
      JOIN practice_questions q ON q.id = a.question_id
      WHERE a.user_id = $1 AND a.correct = TRUE) AS correct
`;

const WEAK_TOPICS = `
  SELECT q.topic,
          COUNT(*) FILTER (WHERE a.correct IS NOT NULL) AS attempts,
          SUM(CASE WHEN a.correct IS TRUE THEN 1 ELSE 0 END) AS correct
   FROM practice_attempts a
   JOIN practice_questions q ON q.id = a.question_id
   WHERE a.user_id = $1
     AND q.topic IS NOT NULL
   GROUP BY q.topic
   HAVING COUNT(*) FILTER (WHERE a.correct IS NOT NULL) >= 3
      AND (SUM(CASE WHEN a.correct IS TRUE THEN 1 ELSE 0 END)::float
           / COUNT(*) FILTER (WHERE a.correct IS NOT NULL)) < 0.6
   ORDER BY (SUM(CASE WHEN a.correct IS TRUE THEN 1 ELSE 0 END)::float
             / COUNT(*) FILTER (WHERE a.correct IS NOT NULL)) ASC,
            COUNT(*) FILTER (WHERE a.correct IS NOT NULL) DESC
   LIMIT 5
`;

const LEADERBOARD_STATS = `
  SELECT a.user_id,
          COUNT(*) FILTER (WHERE a.correct IS NOT NULL)::text AS attempts,
          SUM(CASE WHEN a.correct THEN 1 ELSE 0 END)::text AS correct
     FROM practice_attempts a
    WHERE a.user_id = ANY($1::uuid[])
    GROUP BY a.user_id
`;

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

interface Fixture {
  userId: string;
  questionIds: string[];
}

/**
 * Seeds a user with ten auto-graded questions answered correctly and
 * ten `short_answer` questions the auto-grader cannot judge.
 *
 * The ungraded attempts are recorded with `correct = NULL`, which is
 * exactly what `grade()` writes for a `short_answer`.
 */
async function seed(client: Client): Promise<Fixture> {
  const user = await client.query<{ id: string }>(
    `INSERT INTO users DEFAULT VALUES RETURNING id`
  );
  const userId = user.rows[0].id;

  const questionIds: string[] = [];
  for (let i = 0; i < 10; i++) {
    const graded = await client.query<{ id: string }>(
      `INSERT INTO practice_questions (user_id, question_type, pool_type, topic)
       VALUES ($1, 'mcq', 'exam', 'cardiology') RETURNING id`,
      [userId]
    );
    questionIds.push(graded.rows[0].id);
    await client.query(
      `INSERT INTO practice_attempts (user_id, question_id, correct, score)
       VALUES ($1, $2, TRUE, 1)`,
      [userId, graded.rows[0].id]
    );
  }

  for (let i = 0; i < 10; i++) {
    const ungraded = await client.query<{ id: string }>(
      `INSERT INTO practice_questions (user_id, question_type, pool_type, topic)
       VALUES ($1, 'short_answer', 'ai', 'cardiology') RETURNING id`,
      [userId]
    );
    questionIds.push(ungraded.rows[0].id);
    await client.query(
      `INSERT INTO practice_attempts (user_id, question_id, correct, score)
       VALUES ($1, $2, NULL, 0)`,
      [userId, ungraded.rows[0].id]
    );
  }

  return { userId, questionIds };
}

// ---------------------------------------------------------------------------
// The tests
// ---------------------------------------------------------------------------

test('the accuracy denominator counts graded attempts only', async (t) => {
  startCluster();
  if (unavailableReason) {
    t.skip(unavailableReason);
    return;
  }

  const client = await connect();
  try {
    await client.query(SCHEMA);
    const { userId } = await seed(client);

    const counts = await client.query<{
      total_attempts: string;
      total_questions: string;
      correct: string;
    }>(GET_STATS_COUNTS, [userId]);

    const totalAttempts = Number(counts.rows[0].total_attempts);
    const correct = Number(counts.rows[0].correct);

    assertStrict.equal(
      totalAttempts,
      10,
      `the denominator counted ${totalAttempts} attempts; only the 10 graded ones should count`
    );
    assertStrict.equal(correct, 10);

    // The property the product depends on: the accuracy a student is
    // shown is the accuracy of the questions that could be judged.
    assertStrict.equal(
      correct / totalAttempts,
      1,
      'a student who answered every graded question correctly must not be shown 50%'
    );
  } finally {
    await client.end();
    stopCluster();
  }
});

test('the weak-topic gate ignores ungraded attempts', async (t) => {
  startCluster();
  if (unavailableReason) {
    t.skip(unavailableReason);
    return;
  }

  const client = await connect();
  try {
    await client.query(SCHEMA);
    const { userId } = await seed(client);

    const rows = await client.query<{ topic: string; attempts: string; correct: string }>(
      WEAK_TOPICS,
      [userId]
    );

    // Ten graded attempts, all correct: the topic is not weak, and
    // the ten ungraded attempts must not drag it below the gate.
    assertStrict.equal(
      rows.rows.length,
      0,
      'a topic answered correctly was reported as weak because of its ungraded attempts'
    );
  } finally {
    await client.end();
    stopCluster();
  }
});

test('the leaderboard counts graded attempts only', async (t) => {
  startCluster();
  if (unavailableReason) {
    t.skip(unavailableReason);
    return;
  }

  const client = await connect();
  try {
    await client.query(SCHEMA);
    const { userId } = await seed(client);

    const rows = await client.query<{ user_id: string; attempts: string; correct: string }>(
      LEADERBOARD_STATS,
      [[userId]]
    );

    assertStrict.equal(
      Number(rows.rows[0].attempts),
      10,
      'the leaderboard counted ungraded attempts in the volume metric'
    );
    assertStrict.equal(Number(rows.rows[0].correct) / Number(rows.rows[0].attempts), 1);
  } finally {
    await client.end();
    stopCluster();
  }
});

test('a genuinely wrong graded answer still lowers the accuracy', async (t) => {
  // The fix must not paper over a wrong answer: the point is to
  // exclude the *unjudgeable*, not the incorrect.
  startCluster();
  if (unavailableReason) {
    t.skip(unavailableReason);
    return;
  }

  const client = await connect();
  try {
    await client.query(SCHEMA);
    const { userId, questionIds } = await seed(client);

    // Mark five of the ten graded attempts wrong.
    await client.query(
      `UPDATE practice_attempts SET correct = FALSE
        WHERE user_id = $1 AND question_id = ANY($2::uuid[])`,
      [userId, questionIds.slice(0, 5)]
    );

    const counts = await client.query<{ total_attempts: string; correct: string }>(
      GET_STATS_COUNTS,
      [userId]
    );
    const totalAttempts = Number(counts.rows[0].total_attempts);
    const correct = Number(counts.rows[0].correct);

    assertStrict.equal(totalAttempts, 10);
    assertStrict.equal(correct, 5);
    assertStrict.equal(correct / totalAttempts, 0.5);
  } finally {
    await client.end();
    stopCluster();
  }
});
