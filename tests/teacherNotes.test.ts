import test from 'node:test';
import assertStrict from 'node:assert/strict';

/**
 * Phase 6 — teacher notes contract pins.
 *
 * Mirrors the repository in server/teacherNotes/repository.ts:
 *  - listNotes(teacherId, studentId?) ALWAYS filters by teacher_id
 *  - cross-teacher isolation: teacher B sees zero of teacher A's notes
 *  - DB CHECK (teacher_id <> student_id) is mirrored in the service layer
 */

interface TeacherNote {
  id: string;
  teacher_id: string;
  student_id: string;
  body: string;
  created_at: string;
}

function createNote(notes: TeacherNote[], teacherId: string, studentId: string, body: string): TeacherNote {
  // Mirror the DB CHECK constraint.
  if (teacherId === studentId) throw new Error('cannot leave a note on yourself');
  const id = `n${notes.length + 1}`;
  return { id, teacher_id: teacherId, student_id: studentId, body, created_at: '2026-01-01T00:00:00Z' };
}

function listNotes(notes: TeacherNote[], teacherId: string, studentId?: string): TeacherNote[] {
  return notes.filter((n) => {
    if (n.teacher_id !== teacherId) return false;
    if (studentId && n.student_id !== studentId) return false;
    return true;
  });
}

function updateNote(notes: TeacherNote[], teacherId: string, noteId: string, body: string): TeacherNote | null {
  const n = notes.find((x) => x.id === noteId && x.teacher_id === teacherId);
  if (!n) return null;
  return { ...n, body };
}

function deleteNote(notes: TeacherNote[], teacherId: string, noteId: string): TeacherNote[] {
  return notes.filter((n) => !(n.id === noteId && n.teacher_id === teacherId));
}

test('createNote: rejects teacher_id === student_id', () => {
  assertStrict.throws(() => createNote([], 'alice', 'alice', 'note'));
});

test('createNote: succeeds when teacher != student', () => {
  const n = createNote([], 'alice', 'bob', 'good progress');
  assertStrict.equal(n.teacher_id, 'alice');
  assertStrict.equal(n.student_id, 'bob');
});

test('listNotes: returns only the author\'s notes', () => {
  const alice = createNote([], 'alice', 'bob', 'a-on-b');
  const dave = createNote([], 'dave', 'bob', 'd-on-b');
  const aliceList = listNotes([alice, dave], 'alice');
  assertStrict.equal(aliceList.length, 1);
  assertStrict.equal(aliceList[0].body, 'a-on-b');
});

test('listNotes: studentId filter further narrows the author\'s set', () => {
  const aliceOnBob = createNote([], 'alice', 'bob', 'a-on-b');
  const aliceOnCarol = createNote([], 'alice', 'carol', 'a-on-c');
  const list = listNotes([aliceOnBob, aliceOnCarol], 'alice', 'bob');
  assertStrict.equal(list.length, 1);
  assertStrict.equal(list[0].body, 'a-on-b');
});

test('listNotes: teacher B sees zero of teacher A\'s notes (isolation)', () => {
  const alice = createNote([], 'alice', 'bob', 'private');
  const list = listNotes([alice], 'dave');
  assertStrict.equal(list.length, 0);
});

test('updateNote: succeeds for author', () => {
  const n = createNote([], 'alice', 'bob', 'old');
  const updated = updateNote([n], 'alice', n.id, 'new');
  assertStrict.ok(updated);
  assertStrict.equal(updated!.body, 'new');
});

test('updateNote: another teacher cannot update', () => {
  const n = createNote([], 'alice', 'bob', 'old');
  const updated = updateNote([n], 'dave', n.id, 'new');
  assertStrict.equal(updated, null);
});

test('deleteNote: author can delete; non-author delete is a no-op', () => {
  const n = createNote([], 'alice', 'bob', 'x');
  const after1 = deleteNote([n], 'alice', n.id);
  assertStrict.equal(after1.length, 0);
  const after2 = deleteNote([n], 'dave', n.id);
  assertStrict.equal(after2.length, 1);
});
