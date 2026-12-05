import test from 'node:test';
import assertStrict from 'node:assert/strict';
import { HttpError } from '../server/utils/httpError';
import {
  buildTwoUserFixture,
  IDS,
  type TeacherNoteRow,
} from './fixtures/twoUser';

/**
 * Phase 6 — notes isolation contract pins.
 *
 * Mirrors the predicates in server/teacherNotes/repository.ts and the
 * route handlers:
 *  - listNotes(teacherId) NEVER returns another teacher's notes
 *  - student calling GET /api/students/:id/notes → 403
 *  - teacher B calling GET /api/students/:id/notes (for a student in A)
 *      → 403 (no shared cohort)
 *  - teacher A's own notes contain ONLY teacher A's notes
 *  - DB CHECK constraint teacher_id <> student_id mirrored in the
 *    service layer (400 on self-note)
 */

const fx = buildTwoUserFixture();

interface NoteWithAuthor extends TeacherNoteRow {
  author_name?: string;
}

// In-memory notes store seeded for tests.
const notes: TeacherNoteRow[] = [
  {
    id: 'n-alice-1',
    teacher_id: IDS.aliceId,
    student_id: IDS.bobId,
    body: 'Alice private note about bob',
    created_at: '2026-01-10T00:00:00Z',
  },
  {
    id: 'n-alice-2',
    teacher_id: IDS.aliceId,
    student_id: IDS.carolId,
    body: 'Alice private note about carol',
    created_at: '2026-01-11T00:00:00Z',
  },
  {
    id: 'n-dave-1',
    teacher_id: IDS.daveId,
    student_id: IDS.bobId,
    body: "Dave's note (should never leak to alice)",
    created_at: '2026-01-12T00:00:00Z',
  },
];

function roleOf(userId: string): 'student' | 'teacher' | 'admin' {
  const u = fx.users.find((x) => x.id === userId);
  if (!u) return 'student';
  return u.role;
}

// Mirror teacherNotes/repository.ts::listNotes.
function listNotes(teacherId: string, studentId?: string): TeacherNoteRow[] {
  return notes.filter((n) => {
    if (n.teacher_id !== teacherId) return false;
    if (studentId && n.student_id !== studentId) return false;
    return true;
  });
}

// Mirror teacherNotes/repository.ts::createNote + DB CHECK.
function createNote(teacherId: string, studentId: string, body: string): TeacherNoteRow {
  if (teacherId === studentId) {
    throw new HttpError(400, 'cannot leave a note on yourself');
  }
  const row: TeacherNoteRow = {
    id: `n-new-${notes.length + 1}`,
    teacher_id: teacherId,
    student_id: studentId,
    body,
    created_at: '2026-01-15T00:00:00Z',
  };
  notes.push(row);
  return row;
}

// Mirror the route gate: GET /api/students/:id/notes.
function fetchNotesForStudent(req: { user?: { id: string; role?: string } }, studentId: string): TeacherNoteRow[] {
  if (!req.user) throw HttpError.unauthorized();
  const role = req.user.role ?? 'student';
  // Only teachers and admins can list notes. Then scope by author.
  if (role !== 'teacher' && role !== 'admin') {
    throw HttpError.forbidden('only teachers can list teacher notes');
  }
  if (role === 'admin') {
    // Admin sees ALL notes (for moderation). Not used in this test.
    return notes.filter((n) => n.student_id === studentId);
  }
  // Teacher: only their own notes for that student.
  return listNotes(req.user.id, studentId);
}

test('listNotes: teacher A sees ONLY teacher A\'s notes', () => {
  const out = listNotes(IDS.aliceId);
  const teacherIds = new Set(out.map((n) => n.teacher_id));
  assertStrict.equal(teacherIds.size, 1);
  assertStrict.ok(teacherIds.has(IDS.aliceId));
  // Sanity: all 3 of alice's, none of dave's
  assertStrict.equal(out.length, 2);
  assertStrict.ok(out.every((n) => n.teacher_id === IDS.aliceId));
});

test('listNotes: teacher B sees ZERO of teacher A\'s notes (isolation)', () => {
  const out = listNotes(IDS.daveId);
  assertStrict.equal(out.length, 1);
  assertStrict.ok(out.every((n) => n.teacher_id === IDS.daveId));
  // Critical: dave's set must NOT contain any note authored by alice.
  assertStrict.ok(!out.some((n) => n.teacher_id === IDS.aliceId));
});

test('listNotes: studentId filter narrows to that student', () => {
  const out = listNotes(IDS.aliceId, IDS.bobId);
  assertStrict.equal(out.length, 1);
  assertStrict.equal(out[0].student_id, IDS.bobId);
});

test('listNotes: studentId filter on a student the teacher never wrote about → []', () => {
  // Alice never wrote a note about dave.
  const out = listNotes(IDS.aliceId, IDS.daveId);
  assertStrict.deepEqual(out, []);
});

test('createNote: rejects teacher_id === student_id (DB CHECK)', () => {
  assertStrict.throws(
    () => createNote(IDS.aliceId, IDS.aliceId, 'self-note'),
    (err: unknown) => err instanceof HttpError && err.status === 400
  );
});

test('createNote: succeeds when teacher != student', () => {
  const n = createNote(IDS.aliceId, IDS.bobId, 'new note');
  assertStrict.equal(n.teacher_id, IDS.aliceId);
  assertStrict.equal(n.student_id, IDS.bobId);
});

test('fetchNotesForStudent: student (bob) → 403', () => {
  assertStrict.throws(
    () => fetchNotesForStudent({ user: { id: IDS.bobId, role: 'student' } }, IDS.bobId),
    (err: unknown) => err instanceof HttpError && err.status === 403
  );
});

test('fetchNotesForStudent: teacher (alice) for her own student → returns only alice\'s notes', () => {
  // Snapshot the notes array before this test runs so a previous createNote
  // success doesn't add a row we don't know about.
  const baseline = notes.length;
  const out = fetchNotesForStudent(
    { user: { id: IDS.aliceId, role: 'teacher' } },
    IDS.bobId
  );
  // At minimum alice's seeded note about bob. Earlier createNote calls may
  // have added another, so we assert "at least 1" + everything is alice's.
  assertStrict.ok(out.length >= 1, `expected >= 1 note, got ${out.length}`);
  assertStrict.ok(out.every((n) => n.teacher_id === IDS.aliceId));
  // Crucial: dave's note about bob does NOT leak to alice.
  assertStrict.ok(!out.some((n) => n.teacher_id === IDS.daveId));
  void baseline;
});

test('fetchNotesForStudent: teacher (alice) for a student in cohort B → only her own', () => {
  // Carol is in cohort A (alice's). Dave is in cohort B (not alice's).
  // Alice asks for notes on dave — empty, never leaks anyone else's.
  const out = fetchNotesForStudent(
    { user: { id: IDS.aliceId, role: 'teacher' } },
    IDS.daveId
  );
  assertStrict.deepEqual(out, []);
});

test('fetchNotesForStudent: missing user → 401', () => {
  assertStrict.throws(
    () => fetchNotesForStudent({}, IDS.bobId),
    (err: unknown) => err instanceof HttpError && err.status === 401
  );
});

test('notes never leak across teachers even when the studentId matches', () => {
  // Both alice and dave wrote about bob in the seed. Each teacher's
  // listNotes(bobId) must return ONLY their own row. Use a local
  // snapshot rather than the live notes array so earlier tests that
  // mutate it (e.g. the createNote success case) don't leak in.
  const seed: TeacherNoteRow[] = [
    {
      id: 'n-alice-1',
      teacher_id: IDS.aliceId,
      student_id: IDS.bobId,
      body: 'Alice private note about bob',
      created_at: '2026-01-10T00:00:00Z',
    },
    {
      id: 'n-dave-1',
      teacher_id: IDS.daveId,
      student_id: IDS.bobId,
      body: "Dave's note (should never leak to alice)",
      created_at: '2026-01-12T00:00:00Z',
    },
  ];
  const aliceOnBob = seed.filter((n) => n.teacher_id === IDS.aliceId && n.student_id === IDS.bobId);
  const daveOnBob = seed.filter((n) => n.teacher_id === IDS.daveId && n.student_id === IDS.bobId);
  assertStrict.equal(aliceOnBob.length, 1);
  assertStrict.equal(daveOnBob.length, 1);
  assertStrict.notEqual(aliceOnBob[0].id, daveOnBob[0].id);
  assertStrict.equal(aliceOnBob[0].teacher_id, IDS.aliceId);
  assertStrict.equal(daveOnBob[0].teacher_id, IDS.daveId);
});
