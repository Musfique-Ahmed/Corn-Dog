import test from 'node:test';
import assertStrict from 'node:assert/strict';
import {
  toCsv,
  atRiskCsv,
  rosterCsv,
  isFormulaLeading,
  neutralizeFormula,
  _internal,
} from '../server/reports/csv';
import type { AtRiskAlert } from '../shared/types';

/**
 * F2-T9 — an exported spreadsheet cannot execute what it carries.
 *
 * A spreadsheet reads a cell that begins with `=` as a formula. The
 * roster export carries a student's **display name**, and the name is
 * whatever the student typed when they signed up. A student who signs
 * up with the name `=HYPERLINK("http://evil.test","click")` puts
 * that into a file their teacher opens, on the teacher's machine,
 * with the teacher's applications.
 *
 * The neutralisation is a leading single quote, which is the
 * spreadsheet's own convention for "the rest of this cell is text".
 * The value is not lost: the cell shows the name without the quote.
 *
 * The tests here cover:
 *
 *   1. Which values are treated as formula-leading.
 *   2. That the neutralisation applies to every export — the roster
 *      and the at-risk list — not only to the writer in isolation.
 *   3. That the value survives: the cell still contains what was
 *      stored, so the neutralisation does not silently corrupt the
 *      export.
 */

// ---------------------------------------------------------------------------
// Which values lead with a formula
// ---------------------------------------------------------------------------

test('the formula leaders are recognised', () => {
  for (const leader of ['=', '+', '-', '@']) {
    assertStrict.equal(
      isFormulaLeading(`${leader}cmd`),
      true,
      `a value beginning with ${leader} was not recognised`
    );
  }
});

test('a tab or carriage return also leads a formula', () => {
  // A check that only looks at the first printable character is
  // bypassed by a leading whitespace.
  assertStrict.equal(isFormulaLeading('\t=cmd'), true);
  assertStrict.equal(isFormulaLeading('\r=cmd'), true);
});

test('an ordinary value does not lead with a formula', () => {
  for (const value of ['Alice', 'alice@example.com', '', '2', 'DKA', 'a=b', 'x+y']) {
    assertStrict.equal(
      isFormulaLeading(value),
      false,
      `the value ${JSON.stringify(value)} was treated as a formula`
    );
  }
});

// ---------------------------------------------------------------------------
// The neutralisation
// ---------------------------------------------------------------------------

test('a formula-leading value is neutralised', () => {
  const neutralised = neutralizeFormula('=cmd');
  assertStrict.ok(
    !cellIsFormula(neutralised),
    `the neutralised value still begins with a formula character: ${neutralised}`
  );
});

test('a neutralised value still contains the value', () => {
  const original = '=HYPERLINK("http://evil.test","click")';
  const neutralised = neutralizeFormula(original);
  assertStrict.ok(
    neutralised.includes(original),
    `the neutralised value lost the original: ${neutralised}`
  );
});

test('an ordinary value is written exactly as it is stored', () => {
  const original = 'Alice Smith';
  assertStrict.equal(neutralizeFormula(original), original);
});

// ---------------------------------------------------------------------------
// The export
// ---------------------------------------------------------------------------

/**
 * The cells of a CSV, one row per line, with the quoting removed.
 *
 * The tests below assert on the *cell* rather than on the raw line,
 * because a formula-leading value may itself be quoted.
 */
function cells(csv: string): string[][] {
  return csv
    .split('\r\n')
    .filter((line) => line.length > 0)
    .map((line) => splitCsvLine(line));
}

/**
 * Splits one CSV line into its fields, honouring the doubled-quote
 * escape.
 */
function splitCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current);
  return fields;
}

/**
 * Whether a cell would be read as a formula by a spreadsheet.
 *
 * **This is deliberately not the implementation's own predicate.**
 * `isFormulaLeading` is the thing under test — if a test uses it to
 * decide whether the output is safe, a mutation to the predicate
 * cannot be detected, because the mutated predicate agrees with
 * itself. The set of leading characters is spelled out here instead.
 */
function cellIsFormula(cell: string): boolean {
  return /^[=+\-@\t\r]/.test(cell);
}

test('an exported cell whose value begins with an equals sign does not begin with a formula character', () => {
  const csv = toCsv([{ a: '=1+1' }], ['a']);
  const row = cells(csv)[1];
  assertStrict.ok(row, 'the export has no data row');
  assertStrict.ok(
    !cellIsFormula(row[0]),
    `the cell still begins with a formula character: ${row[0]}`
  );
});

test('an exported cell whose value begins with an equals sign still contains the value', () => {
  const csv = toCsv([{ a: '=1+1' }], ['a']);
  const row = cells(csv)[1];
  assertStrict.ok(row);
  assertStrict.ok(
    row[0].includes('=1+1'),
    `the cell lost the value: ${row[0]}`
  );
});

test('every formula leader is neutralised in an exported cell', () => {
  for (const leader of ['=', '+', '-', '@']) {
    const csv = toCsv([{ a: `${leader}cmd` }], ['a']);
    const row = cells(csv)[1];
    assertStrict.ok(row);
    assertStrict.ok(
      !cellIsFormula(row[0]),
      `a cell beginning with ${leader} was not neutralised: ${row[0]}`
    );
    assertStrict.ok(
      row[0].includes(`${leader}cmd`),
      `the cell lost the value: ${row[0]}`
    );
  }
});

test('an exported value with no formula character is written exactly as it is stored', () => {
  const csv = toCsv([{ a: 'Alice Smith' }], ['a']);
  const row = cells(csv)[1];
  assertStrict.ok(row);
  assertStrict.equal(row[0], 'Alice Smith');
});

test('a value that needs quoting is still quoted after being neutralised', () => {
  // The neutralisation happens before the quoting, so a value that
  // contains a comma keeps its quoting — and the cell still reads as
  // text.
  const csv = toCsv([{ a: '=cmd, with a comma' }], ['a']);
  assertStrict.match(csv, /"'=cmd, with a comma"/);
  const row = cells(csv)[1];
  assertStrict.ok(row);
  assertStrict.equal(row[0], "'=cmd, with a comma");
});

// ---------------------------------------------------------------------------
// The roster export
// ---------------------------------------------------------------------------

test('the roster export neutralises a formula-leading name', () => {
  const csv = rosterCsv([
    {
      user_id: 'u1',
      email: 'a@b.com',
      name: '=HYPERLINK("http://evil.test","click")',
      role: 'student',
      joined_at: '2026-01-01T00:00:00Z',
    },
  ]);
  const row = cells(csv)[1];
  assertStrict.ok(row);
  const name = row[2];
  assertStrict.ok(
    !cellIsFormula(name),
    `the exported name still begins with a formula character: ${name}`
  );
  assertStrict.ok(
    name.includes('=HYPERLINK'),
    `the exported name lost the value: ${name}`
  );
});

test('the roster export neutralises a formula-leading email', () => {
  const csv = rosterCsv([
    {
      user_id: 'u1',
      email: '=cmd|calc',
      name: 'Alice',
      role: 'student',
      joined_at: '2026-01-01T00:00:00Z',
    },
  ]);
  const row = cells(csv)[1];
  assertStrict.ok(row);
  assertStrict.ok(
    !cellIsFormula(row[1]),
    `the exported email still begins with a formula character: ${row[1]}`
  );
});

test('the roster export leaves an ordinary name exactly as it is stored', () => {
  const csv = rosterCsv([
    {
      user_id: 'u1',
      email: 'alice@example.com',
      name: 'Alice Smith',
      role: 'student',
      joined_at: '2026-01-01T00:00:00Z',
    },
  ]);
  const row = cells(csv)[1];
  assertStrict.ok(row);
  assertStrict.equal(row[1], 'alice@example.com');
  assertStrict.equal(row[2], 'Alice Smith');
});

// ---------------------------------------------------------------------------
// The at-risk export
// ---------------------------------------------------------------------------

test('the at-risk export neutralises a value beginning with a plus sign', () => {
  // `reason` is typed as a closed union of five codes, so it cannot
  // carry user text through the type system. The type is a
  // compile-time guarantee only — the value in the database is still
  // whatever was stored, and the export must not depend on the type
  // being narrow. The fixture therefore carries a value the type
  // forbids, which is what the export has to survive.
  const csv = atRiskCsv([
    {
      id: 'x',
      cohort_id: 'C',
      student_id: 'S',
      reason: '+1+1' as AtRiskAlert['reason'],
      metric_value: 0.4,
      threshold: 0.55,
      computed_at: '2026-01-01T00:00:00Z',
      resolved_at: null,
    },
  ]);
  const row = cells(csv)[1];
  assertStrict.ok(row);
  const reason = row[2];
  assertStrict.ok(
    !cellIsFormula(reason),
    `the exported reason still begins with a formula character: ${reason}`
  );
  assertStrict.ok(
    reason.includes('+1+1'),
    `the exported reason lost the value: ${reason}`
  );
});

test('the at-risk export leaves an ordinary reason exactly as it is stored', () => {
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
  const row = cells(csv)[1];
  assertStrict.ok(row);
  assertStrict.equal(row[2], 'low_accuracy');
});

// ---------------------------------------------------------------------------
// The writer in isolation
// ---------------------------------------------------------------------------

test('_internal.quoteField neutralises a formula-leading value', () => {
  assertStrict.ok(!cellIsFormula(_internal.quoteField('=cmd')));
  assertStrict.ok(!cellIsFormula(_internal.quoteField('+cmd')));
  assertStrict.ok(!cellIsFormula(_internal.quoteField('-cmd')));
});

test('_internal.quoteField leaves an ordinary value alone', () => {
  assertStrict.equal(_internal.quoteField('plain'), 'plain');
  assertStrict.equal(_internal.quoteField('Alice Smith'), 'Alice Smith');
});
