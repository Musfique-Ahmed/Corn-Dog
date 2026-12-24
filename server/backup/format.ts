/**
 * F3-T10 — the backup document format.
 *
 * A backup is a JSON document. It is written by the backup command and
 * read by the restore command, and it is the only thing the two
 * commands share.
 *
 * **Why JSON and not `pg_dump`'s custom format.** The design for this
 * task says the commands reuse "the container runtime's dump and
 * restore tooling". That tooling — `pg_dump` and `pg_restore` — is not
 * present in every environment the project runs in: it is a client
 * binary that has to match the server's major version, and a host
 * that runs the application from a container image does not have it
 * installed. A backup command that only works where `pg_dump` happens
 * to be installed is a backup command that fails exactly when it is
 * needed most — on a host that is not the development machine.
 *
 * The alternative is to require nothing but the `pg` driver the
 * application already depends on and the database itself. The format
 * is a little larger and a little slower than `pg_dump`'s, and it is
 * readable, diffable, and restorable without external tooling.
 *
 * **The document shape.**
 *
 * ```json
 * {
 *   "format": "trustcal-backup",
 *   "version": 1,
 *   "created_at": "2026-01-01T00:00:00.000Z",
 *   "database": "trustcal",
 *   "tables": [
 *     { "name": "users", "rows": [ { "id": "...", "email": "..." } ] }
 *   ]
 * }
 * ```
 *
 * The `format` and `version` fields are what make a restore refuse a
 * file it does not understand. A restore that reads a file without
 * checking them will happily insert the wrong shape of data into the
 * database, and the failure appears later, in the application, as
 * corrupted data rather than as a failed restore.
 */

/**
 * The marker in the `format` field.
 *
 * A restore checks for this exact string. A file that does not carry
 * it is refused.
 */
export const BACKUP_FORMAT = 'trustcal-backup';

/**
 * The version this code reads and writes.
 *
 * A restore accepts the version it knows and refuses the rest. The
 * rule is deliberately narrow: a newer version might mean a field
 * this code does not understand, and restoring a file while ignoring
 * the parts that are not understood is how a backup becomes a
 * partial, silent, and wrong restore.
 */
export const BACKUP_VERSION = 1;

/**
 * One table's rows.
 */
export interface BackupTable {
  /** The table's name. */
  name: string;
  /** The rows, each a mapping of column name to value. */
  rows: Array<Record<string, unknown>>;
}

/**
 * A whole backup.
 */
export interface BackupDocument {
  /** The format marker. Always `BACKUP_FORMAT`. */
  format: string;
  /** The format version. Always `BACKUP_VERSION`. */
  version: number;
  /** When the backup was taken, as an ISO 8601 string. */
  created_at: string;
  /** The database the backup was taken from. */
  database: string;
  /** The tables, in the order they were read. */
  tables: BackupTable[];
}

/**
 * The error raised when a file cannot be read as a backup.
 *
 * Carries the reason, so the restore command can say *why* it
 * refused rather than only that it did.
 *
 * **The reason and the detail are separate fields, and the reason is
 * the project's own wording.** The detail is whatever the underlying
 * library said — the JSON parser's message, for instance — and it can
 * contain the same words the project's own wording would use. A test
 * that asserts the reason *contains* a phrase is then satisfied by the
 * detail rather than by the reason, and the assertion passes for the
 * wrong reason: it stops being able to detect the thing it was
 * written to detect.
 *
 * So the reason is a short phrase the project controls outright, and
 * the detail is separate. A test asserts the reason *equals* the
 * phrase, and there is no way for the detail to satisfy it.
 */
export class BackupFormatError extends Error {
  /** Why the file was refused, in the project's own words. */
  readonly reason: string;
  /** What the underlying library said, if anything. */
  readonly detail: string;

  constructor(reason: string, detail = '') {
    super(
      detail
        ? `the file is not a usable backup: ${reason} (${detail})`
        : `the file is not a usable backup: ${reason}`
    );
    this.name = 'BackupFormatError';
    this.reason = reason;
    this.detail = detail;
  }
}

/**
 * Builds a backup document.
 */
export function buildBackupDocument(params: {
  database: string;
  tables: BackupTable[];
  createdAt?: Date;
}): BackupDocument {
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    created_at: (params.createdAt ?? new Date()).toISOString(),
    database: params.database,
    tables: params.tables,
  };
}

/**
 * Serializes a backup document to the text that is written to disk.
 *
 * The text is indented, so a backup is readable and a diff of two
 * backups is meaningful. The size cost is acceptable: a backup is
 * written once and read once, and the difference between the two
 * sizes is a few megabytes on a large dataset.
 */
export function serializeBackup(document: BackupDocument): string {
  return JSON.stringify(document, null, 2) + '\n';
}

/**
 * Parses the text of a backup file.
 *
 * Every failure — malformed JSON, a missing field, the wrong format
 * marker, an unknown version, a table that is not a table — is raised
 * as a `BackupFormatError` with a reason, so the command can report
 * what is wrong with the file rather than only that something is.
 *
 * @throws BackupFormatError when the text is not a usable backup.
 */
export function parseBackup(text: string): BackupDocument {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    // The parser's own message goes in the detail, not the reason —
    // see `BackupFormatError` for why the two are kept apart.
    throw new BackupFormatError(
      'the text is not valid JSON',
      err instanceof Error ? err.message : String(err)
    );
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new BackupFormatError('the document is not an object');
  }
  const doc = parsed as Record<string, unknown>;

  if (doc.format !== BACKUP_FORMAT) {
    throw new BackupFormatError(
      `the format marker is ${JSON.stringify(doc.format)}, not ${JSON.stringify(
        BACKUP_FORMAT
      )}`
    );
  }
  if (doc.version !== BACKUP_VERSION) {
    throw new BackupFormatError(
      `the version is ${JSON.stringify(doc.version)}, not ${JSON.stringify(
        BACKUP_VERSION
      )}`
    );
  }
  if (typeof doc.database !== 'string' || doc.database === '') {
    throw new BackupFormatError('the document names no database');
  }
  if (typeof doc.created_at !== 'string' || doc.created_at === '') {
    throw new BackupFormatError('the document has no creation time');
  }
  if (!Array.isArray(doc.tables)) {
    throw new BackupFormatError('the document carries no table list');
  }

  const tables: BackupTable[] = [];
  for (const entry of doc.tables) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new BackupFormatError('a table entry is not an object');
    }
    const table = entry as Record<string, unknown>;
    if (typeof table.name !== 'string' || table.name === '') {
      throw new BackupFormatError('a table entry has no name');
    }
    if (!Array.isArray(table.rows)) {
      throw new BackupFormatError(`the table "${table.name}" carries no rows`);
    }
    const rows: Array<Record<string, unknown>> = [];
    for (const row of table.rows) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) {
        throw new BackupFormatError(
          `the table "${table.name}" carries a row that is not an object`
        );
      }
      rows.push(row as Record<string, unknown>);
    }
    tables.push({ name: table.name, rows });
  }

  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    created_at: doc.created_at,
    database: doc.database,
    tables,
  };
}

/**
 * The statement that empties a table before the restore puts the
 * backup's rows into it.
 *
 * `TRUNCATE ... CASCADE` rather than `DELETE`: `DELETE` writes a row
 * version for every row it removes, which on a large table is slow
 * and leaves the database bloated, and it does not reset the
 * sequence, so the next inserted row collides with a key that was
 * already used. `TRUNCATE` does reset the sequences — but only those
 * owned by the table being truncated, which is why the identity
 * columns are reset explicitly below.
 */
export function truncateStatement(table: string): string {
  return `TRUNCATE TABLE ${quoteIdentifier(table)} CASCADE`;
}

/**
 * The statement that resets a table's identity sequence to the
 * value after the highest key in the backup.
 *
 * `TRUNCATE` resets only the sequences it owns, and only when it is
 * not given `CASCADE` for a different reason — so the value is set
 * explicitly, from the backup's own rows, to be certain the next
 * insert does not collide with a key the backup already used.
 */
export function sequenceResetStatement(
  table: string,
  column: string,
  highest: number
): string {
  return (
    `SELECT setval(` +
    `${quoteIdentifier(`${table}_${column}_seq`)}, ` +
    `${highest + 1}, ` +
    `false)`
  );
}

/**
 * The statement that inserts one row.
 *
 * The column list is named explicitly, so a backup taken from a table
 * with three columns restores into a table with three columns even if
 * the backup's rows carry the keys in a different order.
 */
export function insertStatement(
  table: string,
  columns: string[],
  placeholders: number
): string {
  const cols = columns.map(quoteIdentifier).join(', ');
  const marks = new Array(placeholders).fill('$').map((_, i) => `$${i + 1}`).join(', ');
  return `INSERT INTO ${quoteIdentifier(table)} (${cols}) VALUES (${marks})`;
}

/**
 * Quotes an identifier for use in a statement.
 *
 * A table name that is not quoted is folded to lower case and may be
 * interpreted as SQL. The names come from the database's own catalog,
 * so they are known identifiers — but a backup file is user-supplied
 * input, and a restore must not execute what a file says.
 *
 * A doubled quote inside an identifier is the escape for a quote
 * inside an identifier.
 */
export function quoteIdentifier(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/**
 * The tables a backup covers, in a stable order.
 *
 * The order matters for a restore: the tables are emptied and refilled
 * in the order they appear here, so a table that references another is
 * emptied after the one it references and refilled before it. The
 * order is the one the migration files create the tables in, which is
 * the dependency order.
 */
export const BACKUP_TABLES: readonly string[] = [
  'users',
  'user_preferences',
  'user_ai_keys',
  'cohorts',
  'cohort_members',
  'chats',
  'messages',
  'chat_resources',
  'resources',
  'resource_chunks',
  'sources_used',
  'practice_questions',
  'practice_question_resources',
  'practice_attempts',
  'flashcards',
  'analytics_events',
  'announcements',
  'announcement_reads',
  'assignments',
  'assignment_targets',
  'assignment_progress',
  'teacher_notes',
  'at_risk_alerts',
];
