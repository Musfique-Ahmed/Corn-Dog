import test from 'node:test';
import assertStrict from 'node:assert/strict';
import { toCsv, atRiskCsv, rosterCsv, _internal } from '../server/reports/csv';

/**
 * Phase 6 — CSV contract pins (RFC 4180 §2).
 *
 * Pins:
 *  - Headers in declared column order.
 *  - Fields containing commas, quotes, or newlines are wrapped in `"`.
 *  - Inner `"` is doubled (`"` -> `""`).
 *  - Records separated by CRLF.
 *  - Empty fields render as the empty string.
 *  - Numbers and booleans render via String().
 *  - atRiskCsv column set matches the dashboard table order.
 *  - rosterCsv column set matches the dashboard table order.
 */

test('toCsv: writes headers in declared column order', () => {
  const out = toCsv([{ a: 1, b: 2 }], ['b', 'a']);
  // The first line is the header (in declared order), not the data row.
  assertStrict.equal(out.split('\r\n')[0], 'b,a');
});

test('toCsv: simple values are not quoted', () => {
  const out = toCsv([{ a: 'hello', b: 'world' }], ['a', 'b']);
  assertStrict.match(out, /hello,world/);
});

test('toCsv: fields with comma are quoted', () => {
  const out = toCsv([{ a: 'hello, world' }], ['a']);
  assertStrict.match(out, /"hello, world"/);
});

test('toCsv: fields with double-quote are escaped and wrapped', () => {
  const out = toCsv([{ a: 'she said "hi"' }], ['a']);
  assertStrict.match(out, /"she said ""hi"""/);
});

test('toCsv: fields with newline are quoted', () => {
  const out = toCsv([{ a: 'line1\nline2' }], ['a']);
  assertStrict.match(out, /"line1\nline2"/);
});

test('toCsv: empty fields render as empty string', () => {
  const out = toCsv([{ a: '', b: 'x' }], ['a', 'b']);
  // Line 0 is the header; line 1 is the data row with empty a → ",x".
  const lines = out.split('\r\n');
  assertStrict.equal(lines[0], 'a,b');
  assertStrict.equal(lines[1], ',x');
});

test('toCsv: numbers and booleans render via String()', () => {
  const out = toCsv([{ a: 42, b: true, c: false }], ['a', 'b', 'c']);
  // Line 0 is the header (column names); line 1 is the first data row.
  const lines = out.split('\r\n');
  assertStrict.equal(lines[0], 'a,b,c');
  assertStrict.equal(lines[1], '42,true,false');
});

test('toCsv: records separated by CRLF and a trailing CRLF', () => {
  const out = toCsv([{ a: 1 }, { a: 2 }], ['a']);
  assertStrict.equal(out, 'a\r\n1\r\n2\r\n');
});

test('toCsv: missing keys become empty strings (not "undefined")', () => {
  const out = toCsv([{ a: 1 }], ['a', 'b']);
  // Line 0 is the header; line 1 is the data row with the missing key.
  const lines = out.split('\r\n');
  assertStrict.equal(lines[0], 'a,b');
  assertStrict.equal(lines[1], '1,');
});

test('toCsv: rows-as-objects preserve insertion order', () => {
  const out = toCsv(
    [
      { topic: 'DKA', attempts: 3, accuracy: 0.5 },
      { topic: 'ECG', attempts: 5, accuracy: 0.8 },
    ],
    ['topic', 'attempts', 'accuracy']
  );
  const lines = out.split('\r\n');
  assertStrict.equal(lines[0], 'topic,attempts,accuracy');
  assertStrict.equal(lines[1], 'DKA,3,0.5');
  assertStrict.equal(lines[2], 'ECG,5,0.8');
});

test('atRiskCsv: includes the documented columns in order', () => {
  const csv = atRiskCsv([
    {
      id: 'x',
      cohort_id: 'C',
      student_id: 'S',
      reason: 'low_accuracy',
      metric_value: 0.4,
      threshold: 0.55,
      computed_at: '2026-01-01T00:00:00Z',
      resolved_at: null,
    },
  ]);
  const header = csv.split('\r\n')[0];
  assertStrict.equal(
    header,
    'student_id,cohort_id,reason,metric_value,threshold,computed_at,resolved_at'
  );
});

test('rosterCsv: includes the documented columns in order', () => {
  const csv = rosterCsv([
    {
      user_id: 'u1',
      email: 'a@b.com, x',
      name: 'Bob "the builder"',
      role: 'student',
      joined_at: '2026-01-01T00:00:00Z',
    },
  ]);
  const header = csv.split('\r\n')[0];
  assertStrict.equal(header, 'user_id,email,name,role,joined_at');
  // Quoting/escaping applied correctly.
  assertStrict.match(csv, /"a@b\.com, x"/);
  assertStrict.match(csv, /"Bob ""the builder"""/);
});

test('_internal.quoteField: surfaces for direct testing', () => {
  assertStrict.equal(_internal.quoteField(null), '');
  assertStrict.equal(_internal.quoteField(undefined), '');
  assertStrict.equal(_internal.quoteField(0), '0');
  assertStrict.equal(_internal.quoteField(false), 'false');
  assertStrict.equal(_internal.quoteField('plain'), 'plain');
  assertStrict.equal(_internal.quoteField('a,b'), '"a,b"');
});
