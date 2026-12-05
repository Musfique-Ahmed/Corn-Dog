/**
 * Deterministic lexical hash embedding (64-dim, L2-normalized) used as a
 * graceful fallback when no embedding model is available. This keeps the
 * entire RAG pipeline working out-of-the-box while a real model is being
 * installed (e.g. `ollama pull nomic-embed-text`).
 *
 * Retrieval uses cosine similarity over these vectors. They are NOT a
 * semantic embedding — they are a bag-of-words baseline — but they provide
 * useful lexical matching and let the rest of the system function.
 */

export function lexicalHashVector(text: string): number[] {
  const v = new Array(64).fill(0);
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 2);
  for (const t of tokens) {
    let h = 0;
    for (let i = 0; i < t.length; i++) {
      h = (h * 31 + t.charCodeAt(i)) >>> 0;
    }
    v[h % v.length] += 1;
  }
  let norm = 0;
  for (const x of v) norm += x * x;
  norm = Math.sqrt(norm) || 1;
  return v.map((x) => x / norm);
}
