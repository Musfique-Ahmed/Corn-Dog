import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

/**
 * A class, from sign-up to a graded assignment, over HTTP with real SQL.
 *
 * Most tests here check a copy of the SQL's logic. That is how "a student can
 * open the question they were assigned" stayed green while every student got
 * a 404. These run against a database, so they are opt-in: `npm run test:db`.
 */
const skip = process.env.TRUSTCAL_TEST_DB === '1' ? false : 'needs a database: npm run test:db';

const tag = crypto.randomBytes(5).toString('hex');
const email = (who: string) => `db-test-${who}-${tag}@example.test`;
const QUESTION = {
  options: ['A. Preload', 'B. Afterload'],
  answer: 'A. Preload',
};

let server: Server;
let base = '';
let pool: typeof import('../server/db/pool').pool;

type Client = (method: string, path: string, body?: unknown) => Promise<{ status: number; data: any }>;

function client(): Client {
  let cookie = '';
  return async (method, path, body) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', origin: base, ...(cookie ? { cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.getSetCookie().map((c) => c.split(';')[0]);
    if (set.length) cookie = set.join('; ');
    const json = (await res.json()) as { data?: unknown };
    return { status: res.status, data: json.data };
  };
}

async function signUp(who: string, code?: string): Promise<{ api: Client; id: string; role: string }> {
  const api = client();
  const res = await api('POST', '/api/auth/sign-up', {
    name: who,
    email: email(who),
    password: 'Testing-Pass-91',
    ...(code === undefined ? {} : { code }),
  });
  assert.ok(res.status < 300, `sign-up of ${who}: ${res.status}`);
  return { api, id: res.data.user.id, role: res.data.role };
}

before(async () => {
  if (skip) return;
  // Loaded here so that the ordinary suite never connects.
  ({ pool } = await import('../server/db/pool'));
  const { createApp } = await import('../server/app');
  server = createApp().listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  if (skip) return;
  await pool.query(
    `DELETE FROM cohorts WHERE id IN (
       SELECT m.cohort_id FROM cohort_members m JOIN users u ON u.id = m.user_id WHERE u.email LIKE $1)`,
    [`db-test-%-${tag}@example.test`]
  );
  await pool.query(`DELETE FROM users WHERE email LIKE $1`, [`db-test-%-${tag}@example.test`]);
  server.close();
  await pool.end();
});

test('opening blank chats at the same moment makes one', { skip }, async () => {
  const { api } = await signUp('chats');
  const made = await Promise.all(Array.from({ length: 6 }, () => api('POST', '/api/chats', {})));
  assert.equal(new Set(made.map((m) => m.data.id)).size, 1);
  assert.equal((await api('GET', '/api/chats')).data.length, 1);
});

test('a teacher account needs the teacher code', { skip }, async () => {
  assert.equal((await signUp('plain')).role, 'student');
  const wrong = await client()('POST', '/api/auth/sign-up', {
    name: 'x',
    email: email('wrong'),
    password: 'Testing-Pass-91',
    code: 'guess',
  });
  assert.equal(wrong.status, 400);
});

test('a class from its code to a graded assignment', { skip }, async () => {
  const teacher = await signUp('teacher', 'TEST-TEACHER');
  assert.equal(teacher.role, 'teacher');
  const student = await signUp('student');
  const outsider = await signUp('outsider');

  const cohort = (await teacher.api('POST', '/api/cohorts', { name: 'Test class' })).data;
  const own = (await teacher.api('GET', '/api/cohorts')).data as Array<{ id: string }>;
  assert.ok(own.some((c) => c.id === cohort.id), 'the teacher sees the class they made');

  const { code } = (await teacher.api('GET', `/api/cohorts/${cohort.id}/join-code`)).data;
  assert.equal((await student.api('GET', `/api/cohorts/${cohort.id}/join-code`)).status, 403);
  assert.equal((await student.api('POST', '/api/cohorts/join', { code: 'ZZZZZZ' })).status, 404);
  assert.equal((await student.api('POST', '/api/cohorts/join', { code: code.toLowerCase() })).status, 200);

  const question = (
    await pool.query(
      `INSERT INTO practice_questions
         (user_id, topic, difficulty, question_type, question, options, correct_answer, explanation)
       VALUES ($1, 'Preload', 'easy', 'sba', 'Which?', $2, $3, 'Because.') RETURNING id`,
      [teacher.id, JSON.stringify(QUESTION.options), JSON.stringify(QUESTION.answer)]
    )
  ).rows[0].id as string;
  await pool.query(
    `INSERT INTO assignments
       (cohort_id, teacher_id, title, topic, difficulty, question_type, target_kind, practice_question_id, status)
     VALUES ($1, $2, 'Check', 'Preload', 'easy', 'sba', 'cohort', $3, 'active')`,
    [cohort.id, teacher.id, question]
  );

  const path = `/api/practice/questions/${question}`;
  assert.equal((await outsider.api('GET', path)).status, 404);
  const submit = { question_id: question, answer: 'A' };
  assert.equal((await outsider.api('POST', '/api/practice/submit', submit)).status, 404);

  const asked = await student.api('GET', path);
  assert.equal(asked.status, 200);
  assert.equal(asked.data.correct_answer, null, 'the answer is not sent before the student answers');
  assert.equal(asked.data.explanation, null);

  const attempt = await student.api('POST', '/api/practice/submit', submit);
  assert.equal(attempt.data.correct, true, '"A" is right when the stored answer is "A. Preload"');
  assert.equal((await student.api('GET', path)).data.explanation, 'Because.');

  const stats = (await teacher.api('GET', `/api/cohorts/${cohort.id}/overview`)).data;
  assert.equal(stats.total_attempts, 1);
  const { rows } = await pool.query(
    `SELECT p.completed_at IS NOT NULL AS done, p.best_score FROM assignment_progress p
       JOIN assignments a ON a.id = p.assignment_id WHERE a.cohort_id = $1`,
    [cohort.id]
  );
  assert.deepEqual(rows, [{ done: true, best_score: 1 }]);

  // Every page counts the same answer once, and a written one has no score.
  const written = (
    await pool.query(
      `INSERT INTO practice_questions
         (user_id, topic, difficulty, question_type, question, correct_answer)
       VALUES ($1, 'Afterload', 'easy', 'short_answer', 'Why?', '"Because."') RETURNING id`,
      [teacher.id]
    )
  ).rows[0].id as string;
  await pool.query(
    `INSERT INTO assignments
       (cohort_id, teacher_id, title, topic, difficulty, question_type, target_kind, practice_question_id, status)
     VALUES ($1, $2, 'Written', 'Afterload', 'easy', 'short_answer', 'cohort', $3, 'active')`,
    [cohort.id, teacher.id, written]
  );
  await student.api('POST', '/api/practice/submit', { question_id: written, answer: 'Resistance' });

  const feed = (await student.api('GET', '/api/assignments/feed')).data;
  assert.deepEqual(
    feed.map((f: any) => [f.assignment.title, f.badge, f.progress.best_score ?? f.progress.score]).sort(),
    [['Check', 'completed', 1], ['Written', 'completed', null]]
  );
  const own2 = (await student.api('GET', '/api/practice/stats')).data;
  assert.equal(own2.answered, 2);
  assert.equal(own2.total_attempts, 1, 'accuracy still divides by graded answers only');
  assert.equal((await teacher.api('GET', `/api/cohorts/${cohort.id}/overview`)).data.total_attempts, 2);
  const balance = (await student.api('GET', '/api/analytics/learning-balance')).data;
  assert.equal(balance.practice_attempts, 2);
});

test('an announcement is unread until the student reads it', { skip }, async () => {
  const teacher = await signUp('news-teacher', 'TEST-TEACHER');
  const student = await signUp('news-student');
  const cohort = (await teacher.api('POST', '/api/cohorts', { name: 'News class' })).data;
  const { code } = (await teacher.api('GET', `/api/cohorts/${cohort.id}/join-code`)).data;
  await student.api('POST', '/api/cohorts/join', { code });
  const post = await teacher.api('POST', '/api/announcements', {
    cohort_id: cohort.id,
    title: 'Quiz',
    body: 'Read chapter 4.',
  });
  assert.ok(post.status < 300);

  const inbox = async () => (await student.api('GET', '/api/announcements/inbox')).data;
  const unread = async () => (await student.api('GET', '/api/announcements/unread-count')).data.count;
  assert.equal((await inbox())[0].read, false);
  assert.equal(await unread(), 1);
  await student.api('POST', `/api/announcements/${post.data.id}/read`);
  assert.equal((await inbox())[0].read, true);
  assert.equal(await unread(), 0);
});
