/**
 * The embedding *space*: the identity of the model that produced a vector.
 *
 * **Why this exists.** A vector is not a vector on its own — it is a point
 * in a coordinate system defined by the model that produced it. Two
 * vectors can only be compared when they live in the same space. The
 * defect this module closes: `cosineSimilarity` compared the *first*
 * `min(a.length, b.length)` components of its two inputs. A 768-dimension
 * semantic query scored against a 64-dimension lexical-hash chunk
 * therefore produced a number — and that number was reported to the
 * student as a relevance score, and fed into the confidence formula.
 * The score was meaningless, but it looked authoritative.
 *
 * A space is identified by a **model name** and a **dimension**. Both must
 * match for two vectors to be comparable.
 */

/**
 * The name recorded for the lexical fallback's space.
 *
 * The fallback is deterministic and dimension-fixed, so it is its own
 * well-defined space — it is comparable with other fallback vectors, and
 * with nothing else.
 */
export const LEXICAL_SPACE = 'lexical-hash-v1';

/** The dimension of the lexical fallback's space. */
export const LEXICAL_DIM = 64;

/**
 * An embedding space: the model that defines it and its dimension.
 */
export interface EmbeddingSpace {
  /** The model name, or the fallback's marker name. */
  model: string;
  /** The number of dimensions every vector in this space has. */
  dim: number;
}

/**
 * Builds the space identifier for a model.
 *
 * The dimension is part of the identity because a model can change its
 * output width between versions, and two vectors from the same model
 * name but different widths are still not comparable.
 */
export function spaceFor(model: string | null | undefined, dim: number): EmbeddingSpace {
  return { model: model || LEXICAL_SPACE, dim };
}

/**
 * Whether two vectors are in the same space and can be compared.
 *
 * A vector of zero length cannot be compared with anything — it carries
 * no direction.
 */
export function comparable(a: readonly number[], b: readonly number[]): boolean {
  return a.length > 0 && b.length > 0 && a.length === b.length;
}

/**
 * Cosine similarity of two vectors **in the same space**.
 *
 * Returns 0 for vectors that are not comparable — a dimension mismatch,
 * or an empty vector. It does not truncate to the shorter vector: the
 * whole point is that a partial comparison of two different spaces is
 * not a similarity score, and reporting it as one is how the old defect
 * survived so long.
 *
 * The zero is deliberate. It is the lowest possible score, so a
 * mismatched chunk sorts to the bottom rather than into the answer.
 */
export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (!comparable(a, b)) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom ? dot / denom : 0;
}
