/**
 * A minimal SQL evaluator for the harness.
 *
 * The authorization suite must be able to fail when the shipped statement
 * loses an ownership predicate. A stub that inspects the statement text and
 * decides what to return cannot do that: the stub would enforce the
 * predicate the test is trying to check for, so the test passes against the
 * defective query.
 *
 * This evaluator instead *runs* the shipped statement against fixture rows.
 * It understands the shape of the statements the authorization tests use:
 *
 *   - a single SELECT with an explicit projection list,
 *   - zero or more INNER JOINs, each `JOIN <table> <alias> ON <cond>`,
 *   - a WHERE clause made of conjuncts, each either
 *       `<alias>.<column> = $N`  or  `<alias>.<column> IS NOT NULL`.
 *
 * Anything outside that grammar raises, so a statement the evaluator cannot
 * model fails the test loudly instead of quietly returning the wrong rows.
 */

/** One row of a fixture table, keyed by column name. */
export type Row = Record<string, unknown>;

/** A named table of fixture rows. */
export interface Table {
  /** The alias the statement refers to this table by. */
  alias: string;
  /** The rows. */
  rows: Row[];
}

/** The outcome of evaluating a statement. */
export interface EvalResult {
  /** The rows the statement returns. */
  rows: Row[];
  /** The column names in the projection, in order. */
  columns: string[];
}

/**
 * Evaluates a SELECT against the given tables and parameters.
 *
 * `params` are the positional parameters, where `$1` is `params[0]`.
 */
export function evalSelect(text: string, params: unknown[], tables: Table[]): EvalResult {
  const normalized = normalize(text);
  const selectMatch = /SELECT\s+([\s\S]+?)\s+FROM\s+(\S+)\s+(\S+)/i.exec(normalized);
  if (!selectMatch) {
    throw new Error(`Not a SELECT the evaluator understands:\n${text}`);
  }

  const projection = selectMatch[1];
  const fromTable = selectMatch[2];
  const fromAlias = selectMatch[3];

  const base = findTable(tables, fromAlias, fromTable);
  const joins = parseJoins(normalized, tables);
  const conditions = parseConditions(whereClause(normalized));

  // Cartesian product over the base table and each join, then filter.
  let rows: Row[] = base.rows.map((r) => ({ ...r }));
  for (const join of joins) {
    const next: Row[] = [];
    for (const left of rows) {
      for (const right of join.table.rows) {
        const merged = { ...left, ...right };
        if (join.on.every((c) => evaluateCondition(c, merged, params))) {
          next.push(merged);
        }
      }
    }
    rows = next;
  }

  rows = rows.filter((r) => conditions.every((c) => evaluateCondition(c, r, params)));

  const columns = parseProjection(projection);
  const projected = rows.map((r) => {
    const out: Row = {};
    for (const col of columns) {
      // A projection may be qualified (`c.id`) or bare (`id`).
      const key = col.includes('.') ? col.split('.').pop()! : col;
      out[key] = r[key];
    }
    return out;
  });

  return { rows: projected, columns: columns.map((c) => (c.includes('.') ? c.split('.').pop()! : c)) };
}

/** One conjunct of a WHERE or ON clause. */
type Condition =
  | { kind: 'eq'; column: string; paramIndex: number }
  | { kind: 'eqColumns'; column: string; otherColumn: string }
  | { kind: 'isNotNull'; column: string };

function evaluateCondition(cond: Condition, row: Row, params: unknown[]): boolean {
  if (cond.kind === 'isNotNull') {
    return row[cond.column] !== null && row[cond.column] !== undefined;
  }
  if (cond.kind === 'eqColumns') {
    return row[cond.column] === row[cond.otherColumn];
  }
  const expected = params[cond.paramIndex];
  const actual = row[cond.column];
  if (expected === null) return actual === null || actual === undefined;
  return actual === expected;
}

function parseProjection(projection: string): string[] {
  return splitTopLevel(projection, ',').map((p) => p.trim());
}

/** Splits on a separator, ignoring separators inside parentheses. */
function splitTopLevel(input: string, separator: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of input) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === separator && depth === 0) {
      out.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim().length > 0) out.push(current);
  return out;
}

interface Join {
  table: Table;
  on: Condition[];
}

/**
 * The WHERE clause of the statement, or the empty string when there is none.
 */
function whereClause(normalized: string): string {
  const at = normalized.search(/\bWHERE\b/i);
  if (at === -1) return '';
  return normalized.slice(at + 'WHERE'.length);
}

/**
 * Parses every `JOIN <table> <alias> ON <conditions>` in the statement.
 *
 * The join condition may itself be a conjunct of several comparisons; each
 * is collected. The ON fragment stops at the next JOIN or at the WHERE
 * clause.
 */
function parseJoins(normalized: string, tables: Table[]): Join[] {
  const joins: Join[] = [];
  const re = /\bJOIN\s+(\S+)\s+(\S+)\s+ON\s+/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(normalized)) !== null) {
    const tableName = m[1];
    const alias = m[2];
    const rest = normalized.slice(m.index + m[0].length);
    const stop = rest.search(/\bJOIN\b|\bWHERE\b/i);
    const on = stop === -1 ? rest : rest.slice(0, stop);
    joins.push({
      table: findTable(tables, alias, tableName),
      on: parseConditions(on),
    });
  }
  return joins;
}

/**
 * Parses the conjuncts of a clause fragment.
 *
 * Supported forms: `<alias>.<column> = $N` and `<alias>.<column> IS NOT NULL`.
 */
function parseConditions(fragment: string): Condition[] {
  const out: Condition[] = [];
  for (const raw of splitConjuncts(fragment)) {
    const part = raw.trim();
    if (part.length === 0) continue;

    const isNotNull = /^(\S+)\s+IS\s+NOT\s+NULL$/i.exec(part);
    if (isNotNull) {
      out.push({ kind: 'isNotNull', column: columnName(isNotNull[1]) });
      continue;
    }

    const eq = /^(\S+)\s*=\s*\$(\d+)$/i.exec(part);
    if (eq) {
      out.push({ kind: 'eq', column: columnName(eq[1]), paramIndex: Number(eq[2]) - 1 });
      continue;
    }

    const eqCols = /^(\S+)\s*=\s*(\S+)$/i.exec(part);
    if (eqCols) {
      out.push({
        kind: 'eqColumns',
        column: columnName(eqCols[1]),
        otherColumn: columnName(eqCols[2]),
      });
      continue;
    }

    throw new Error(`Not a condition the evaluator understands: "${part}"`);
  }
  return out;
}

/** Splits a clause on AND, ignoring ANDs inside parentheses. */
function splitConjuncts(fragment: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = '';
  const tokens = fragment.split(/\s+/);
  for (const token of tokens) {
    if (token === '(') depth++;
    if (token === ')') depth--;
    if (/^AND$/i.test(token) && depth === 0) {
      out.push(current);
      current = '';
      continue;
    }
    current += (current.length > 0 ? ' ' : '') + token;
  }
  if (current.trim().length > 0) out.push(current);
  return out;
}

/** The column name of a qualified reference, without the alias. */
function columnName(reference: string): string {
  const withoutAlias = reference.includes('.') ? reference.split('.').pop()! : reference;
  return withoutAlias.trim();
}

function findTable(tables: Table[], alias: string, tableName: string): Table {
  const found = tables.find((t) => t.alias === alias) ?? tables.find((t) => t.alias === tableName);
  if (!found) {
    throw new Error(
      `No fixture table for alias "${alias}" (table "${tableName}"). ` +
        `Known: ${tables.map((t) => t.alias).join(', ')}`
    );
  }
  return found;
}

/** Collapses whitespace so the grammar above can rely on single spaces. */
function normalize(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}
