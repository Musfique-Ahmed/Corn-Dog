import test from 'node:test';
import assertStrict from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { classifySourceKind } from '../server/chat/confidence';
import { findTransactionStatements } from '../scripts/migrate';

/**
 * F4-T4 — the source attribution records whether the material was
 * quoted or paraphrased.
 *
 * The defect: the evidence chip has always been able to say "Direct
 * quote", "Paraphrase", "Synthesis" or "Secondary", but there was
 * nothing behind it. The server stored the excerpt and nothing else,
 * so `source_kind` was never set and **every** attribution read as a
 * direct quote. A paraphrase labelled as a quote is a
 * misattribution the reader has no way to detect.
 *
 * The classification is made from the answer text, not from a model.
 * Asking the model "did you quote or paraphrase?" produces a second,
 * less reliable answer to a question the answer text already
 * answers.
 *
 * The properties pinned here:
 *
 *   1. A source whose own words appear in the answer is a direct
 *      quote.
 *   2. A cited source whose words do not appear is a paraphrase.
 *   3. A source that was not cited is secondary — context, not
 *      support.
 *   4. A short coincidence is not a quotation.
 *   5. A quotation that spans a line break, or that changed case, is
 *      still a quotation.
 *   6. The write path records the kind and the read path returns it.
 *   7. The migration adds the column, defaulted, and constrains its
 *      values.
 */

/**
 * The repository root, resolved upward so the test works from
 * `dist/server/tests` and from `tests/` alike.
 */
const REPO_ROOT = (() => {
  let dir = __dirname;
  for (let i = 0; i < 6; i += 1) {
    if (fs.existsSync(path.join(dir, 'server', 'chat', 'confidence.ts'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error('the repository root was not found');
})();

/**
 * Reads a repository file.
 */
function read(relative: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relative), 'utf-8');
}

// ---------------------------------------------------------------------------
// The classification
// ---------------------------------------------------------------------------

test('a source whose words appear in the answer is a direct quote', () => {
  const excerpt = 'The stroke volume is the volume of blood pumped by the ventricle.';
  const answer = `The stroke volume is the volume of blood pumped by the ventricle [1].`;

  assertStrict.equal(
    classifySourceKind({ answer, excerpt, wasCited: true }),
    'direct'
  );
});

test('a cited source whose words do not appear is a paraphrase', () => {
  const excerpt = 'The stroke volume is the volume of blood pumped by the ventricle.';
  const answer = 'Cardiac output depends on how much blood each ventricle ejects [1].';

  assertStrict.equal(
    classifySourceKind({ answer, excerpt, wasCited: true }),
    'paraphrase'
  );
});

test('a source that was not cited is secondary', () => {
  const excerpt = 'The stroke volume is the volume of blood pumped by the ventricle.';

  // The same excerpt that would be a direct quote when cited is
  // secondary when it was not cited: the source was surfaced as
  // context, not as support for a claim.
  assertStrict.equal(
    classifySourceKind({
      answer: 'The stroke volume is the volume of blood pumped by the ventricle.',
      excerpt,
      wasCited: false,
    }),
    'secondary'
  );
});

test('a short coincidence is not a quotation', () => {
  // The answer shares a few words with the source and nothing more.
  // Calling that a direct quote would put a quotation mark around a
  // paraphrase.
  const excerpt = 'The stroke volume is the volume of blood pumped by the ventricle.';
  const answer = 'The heart pumps blood [1].';

  assertStrict.equal(
    classifySourceKind({ answer, excerpt, wasCited: true }),
    'paraphrase'
  );
});

test('a quotation that spans a line break is still a quotation', () => {
  const excerpt = 'The stroke volume is the volume of blood pumped by the ventricle.';
  const answer =
    'As the text says, the stroke volume is\nthe volume of blood pumped by the ventricle [1].';

  assertStrict.equal(
    classifySourceKind({ answer, excerpt, wasCited: true }),
    'direct'
  );
});

test('a quotation that changed case is still a quotation', () => {
  const excerpt = 'The stroke volume is the volume of blood pumped by the ventricle.';
  const answer =
    'THE STROKE VOLUME IS THE VOLUME OF BLOOD PUMPED BY THE VENTRICLE [1].';

  assertStrict.equal(
    classifySourceKind({ answer, excerpt, wasCited: true }),
    'direct'
  );
});

test('a quotation embedded in a longer answer is still a quotation', () => {
  const excerpt = 'The stroke volume is the volume of blood pumped by the ventricle.';
  const answer = [
    'Cardiac output is the product of heart rate and stroke volume [2].',
    'The stroke volume is the volume of blood pumped by the ventricle [1].',
    'Venous return determines the filling of the ventricle [3].',
  ].join(' ');

  assertStrict.equal(
    classifySourceKind({ answer, excerpt, wasCited: true }),
    'direct'
  );
});

test('an empty excerpt is a paraphrase, not a quote', () => {
  assertStrict.equal(
    classifySourceKind({ answer: 'Anything at all [1].', excerpt: '', wasCited: true }),
    'paraphrase'
  );
});

test('an empty answer is a paraphrase, not a quote', () => {
  const excerpt = 'The stroke volume is the volume of blood pumped by the ventricle.';
  assertStrict.equal(
    classifySourceKind({ answer: '', excerpt, wasCited: true }),
    'paraphrase'
  );
});

// ---------------------------------------------------------------------------
// The persistence
// ---------------------------------------------------------------------------

test('the write path records the kind', () => {
  const source = read('server/chat/repository.ts');

  // The column is named in the INSERT's column list.
  assertStrict.match(source, /INSERT INTO sources_used[\s\S]*?source_kind/);
  // And the value is bound, with the fallback for a source that
  // carries no kind.
  //
  // The receiver is named: `s.source_kind` is the source's own kind
  // on the **write** path and `r.source_kind` is the row's kind on
  // the **read** path. Asserting on the bare `source_kind ?? ...`
  // would be satisfied by the read path's binding even when the
  // write path had stopped recording the kind — which is exactly the
  // hole this assertion had before it was tightened.
  assertStrict.match(source, /s\.source_kind\s*\?\?\s*'direct'/);
});

test('the read path returns the kind', () => {
  const source = read('server/chat/repository.ts');

  // The SELECT reads every column (`s.*`), and the mapping carries
  // the kind across.
  assertStrict.match(source, /source_kind:\s*\(r\.source_kind\s*\?\?\s*'direct'\)/);
});

test('the answer path classifies each source', () => {
  const source = read('server/chat/service.ts');

  assertStrict.match(source, /classifySourceKind\(/);
  // A source surfaced without being cited is context.
  assertStrict.match(source, /source_kind:\s*'secondary'/);
});

test('the shared type declares the kind', () => {
  const source = read('shared/types.ts');

  assertStrict.match(source, /source_kind\?:\s*SourceKind/);

  // The union is asserted **exactly**. The server writes these four
  // values, the database constrains the column to them, and the
  // client maps them to four chips. A union that named a fifth value
  // would be a value the server could never write and the client
  // could never render — a widening that quietly breaks the
  // contract at both ends while still compiling.
  const match = source.match(
    /export type SourceKind\s*=\s*([^;]+);/
  );
  assertStrict.ok(match, 'the SourceKind union is not declared');
  const kinds = match[1]
    .split('|')
    .map((k) => k.trim().replace(/^['"]|['"]$/g, ''))
    .filter(Boolean)
    .sort();
  assertStrict.deepStrictEqual(kinds, [
    'direct',
    'paraphrase',
    'secondary',
    'synthesis',
  ]);
});

test('the client reads the declared field rather than a cast', () => {
  const source = read('client/src/components/chat/sourceKind.ts');

  // The cast through an unknown property is gone; the field is read
  // from the declared type.
  assertStrict.doesNotMatch(source, /as unknown as \{ source_kind/);
  assertStrict.match(source, /const kind = s\.source_kind/);
});

// ---------------------------------------------------------------------------
// The migration
// ---------------------------------------------------------------------------

test('the migration adds the column, defaulted', () => {
  const source = read('db/migrations/017_source_kind.sql');

  assertStrict.match(
    source,
    /ADD COLUMN IF NOT EXISTS source_kind TEXT NOT NULL DEFAULT 'direct'/
  );
});

test('the migration constrains the values', () => {
  const source = read('db/migrations/017_source_kind.sql');

  assertStrict.match(
    source,
    /CHECK \(source_kind IN \('direct', 'paraphrase', 'synthesis', 'secondary'\)\)/
  );
});

test('the migration carries no transaction control', () => {
  // A `COMMIT` inside the file would end the runner's transaction
  // early and orphan the tracking insert (F3-T13).
  //
  // The shipped guard is used rather than a scan of this test's own
  // making: the guard tracks dollar-quoted regions, so the
  // `BEGIN`/`END` inside the `DO $$ … $$` block — which is the
  // PL/pgSQL block syntax, not a transaction — is correctly not
  // reported. A naive line scan would report it, and would be wrong.
  const source = read('db/migrations/017_source_kind.sql');
  const reported = findTransactionStatements(source, '017_source_kind.sql');

  assertStrict.deepStrictEqual(reported, []);
});

test('the migration is idempotent', () => {
  const source = read('db/migrations/017_source_kind.sql');

  // The column is added conditionally, and the constraint is added
  // only when it is missing.
  assertStrict.match(source, /ADD COLUMN IF NOT EXISTS/);
  assertStrict.match(source, /IF NOT EXISTS \(\s*SELECT 1\s*FROM pg_constraint/);
});

test('the database, the shared type and the chip name the same kinds', () => {
  // The three boundaries that meet at the kind: the column's CHECK
  // constraint, the shared union, and the client's chip map. A kind
  // added to one and not the others is a value that can be written
  // and not rendered, or rendered and never produced.
  //
  // The chip map's kinds are its **keys** — `direct: {…}` — not its
  // values, which are the chip variants and the labels.
  const quotedKinds = (source: string, pattern: RegExp): string[] => {
    const match = source.match(pattern);
    assertStrict.ok(match, `no kinds found for ${pattern}`);
    return Array.from(match[1].matchAll(/['"]([a-z]+)['"]/g))
      .map((m) => m[1])
      .sort();
  };

  const migrationKinds = quotedKinds(
    read('db/migrations/017_source_kind.sql'),
    /CHECK \(source_kind IN \(([^)]*)\)/
  );
  const typeKinds = quotedKinds(
    read('shared/types.ts'),
    /export type SourceKind\s*=\s*([^;]+);/
  );

  const chipMap = read('client/src/components/chat/sourceKind.ts');
  const chipMatch = chipMap.match(
    /const KIND_MAP: Record<SourceKind[^=]*=\s*\{([\s\S]*?)\n\};/
  );
  assertStrict.ok(chipMatch, 'the chip map is not declared');
  const chipKinds = Array.from(chipMatch[1].matchAll(/^\s{2}([a-z]+):/gm))
    .map((m) => m[1])
    .sort();

  assertStrict.deepStrictEqual(typeKinds, migrationKinds);
  assertStrict.deepStrictEqual(chipKinds, migrationKinds);
});
